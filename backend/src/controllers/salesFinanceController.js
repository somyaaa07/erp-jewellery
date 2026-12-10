// controllers/salesFinanceController.js - settlement after a sale: payments, reversals, refunds, customer advances,
// sale returns (credit notes) and cancellation. Posted documents are never edited or deleted: every correction is a new,
// append-only record (reversal / credit note) that points back at the original.
import crypto from 'crypto';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { roundMoney } from '../utils/decimal.js';
import { restoreCreditFromSale } from '../utils/oldGoldCredit.js';
import { postSaleRestoredExchange } from '../utils/accounting.js';
import { advanceBalance } from './saleController.js';
import { PAY_MODES } from '../models/salePayment.js';

const {
  sequelize, Sale, SaleItem, Item, BulkItem, Customer, SalePayment, CustomerAdvanceEntry, SaleReturn, SaleReturnItem, StockMovement,
} = db;
const APPROVERS = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];
const r2 = roundMoney;
const today = () => new Date().toISOString().slice(0, 10);
const scopeWhere = (req, extra = {}) => ({
  tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}), ...extra,
});
const idem = (req, prefix) => {
  const given = req.body?.request_id || req.get('Idempotency-Key');
  return given ? `REQ:${String(given).slice(0, 100)}` : `${prefix}:${crypto.randomUUID()}`;
};
const mode = (m) => {
  if (!PAY_MODES.includes(m)) throw new AppError(`mode must be one of ${PAY_MODES.join(', ')}`, 400);
  return m;
};

async function loadSale(req, id, t, lock = true) {
  const sale = await Sale.findOne({ where: scopeWhere(req, { id }), transaction: t, ...(lock ? { lock: t.LOCK.UPDATE } : {}) });
  if (!sale) throw new AppError('Sale not found', 404);
  return sale;
}

// Net money still held for this sale, from the payment records only.
async function netPaid(sale_id, t) {
  const rows = await SalePayment.findAll({ where: { sale_id }, attributes: ['kind', 'amount'], transaction: t, raw: true });
  const cents = rows.reduce((a, r) => a + (r.kind === 'RECEIPT' ? 1 : -1) * Math.round(Number(r.amount) * 100), 0);
  return cents / 100;
}

// Re-derives paid_amount and payment_status from the records, and reports what is due / overpaid.
export async function recompute(sale, t) {
  sale.paid_amount = await netPaid(sale.id, t);
  const net = r2(Number(sale.total_amount) - Number(sale.returned_amount));
  const settled = r2(Number(sale.paid_amount) + Number(sale.advance_applied) + Number(sale.exchange_applied));
  sale.payment_status = settled + 0.004 >= net ? 'PAID' : (settled > 0.004 ? 'PARTIAL' : 'UNPAID');
  await sale.save({ transaction: t });
  return { net_total: net, settled, due: Math.max(0, r2(net - settled)), overpaid: Math.max(0, r2(settled - net)) };
}

export const summary = (sale, calc) => ({
  id: sale.id, sale_number: sale.sale_number, status: sale.status, total_amount: Number(sale.total_amount), returned_amount: Number(sale.returned_amount),
  paid_amount: Number(sale.paid_amount), advance_applied: Number(sale.advance_applied), exchange_applied: Number(sale.exchange_applied),
  payment_status: sale.payment_status, ...calc,
});

// ------------------------------------------------------------------ payments
export const addPayment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const sale = await loadSale(req, req.params.id, t);
    if (sale.status !== 'CONFIRMED') throw new AppError(`This sale is ${sale.status.toLowerCase()}; payments cannot be added`, 409);
    const amount = r2(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    const m = mode(req.body.mode);
    const key = idem(req, `SPAY:${sale.id}`);
    const dup = await SalePayment.findOne({ where: { tenant_id: sale.tenant_id, idempotency_key: key }, transaction: t });
    if (dup) {
      if (dup.sale_id !== sale.id || Math.abs(Number(dup.amount) - amount) > 0.004) throw new AppError('This request id was already used for a different payment', 409);
      const calc = await recompute(sale, t); await t.commit();
      return res.status(200).json({ payment: dup, replayed: true, sale: summary(sale, calc) });
    }
    const before = await recompute(sale, t);
    if (amount > before.due + 0.004) throw new AppError(`Payment of ${amount.toFixed(2)} is more than the ${before.due.toFixed(2)} still due on ${sale.sale_number}`, 409);
    const payment = await SalePayment.create({
      tenant_id: sale.tenant_id, branch_id: sale.branch_id, sale_id: sale.id, customer_id: sale.customer_id, kind: 'RECEIPT', mode: m, amount,
      reference: req.body.reference || null, paid_on: req.body.paid_on || today(), idempotency_key: key, user_id: req.user.id,
    }, { transaction: t });
    const calc = await recompute(sale, t);
    await t.commit();
    res.status(201).json({ payment, replayed: false, sale: summary(sale, calc) });
  } catch (err) { await t.rollback(); next(err); }
};

export const listPayments = async (req, res, next) => {
  try {
    const sale = await loadSale(req, req.params.id, undefined, false);
    res.json(await SalePayment.findAll({ where: { sale_id: sale.id }, order: [['id', 'ASC']] }));
  } catch (err) { next(err); }
};

// Reverses a RECEIPT (bounced cheque, wrong entry). The receipt stays; a REVERSAL row cancels it out.
export const reversePayment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const pay = await SalePayment.findOne({ where: { id: req.params.paymentId, tenant_id: req.scope.tenant_id }, transaction: t });
    if (!pay) throw new AppError('Payment not found', 404);
    const sale = await loadSale(req, pay.sale_id, t);
    if (pay.kind !== 'RECEIPT') throw new AppError('Only a receipt can be reversed', 409);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to reverse a payment', 400);
    const key = `PAYREV:${pay.id}`;
    const done = await SalePayment.findOne({ where: { tenant_id: sale.tenant_id, idempotency_key: key }, transaction: t });
    if (done) { await t.rollback(); return res.status(200).json({ reversal: done, replayed: true }); }
    const reversal = await SalePayment.create({
      tenant_id: sale.tenant_id, branch_id: sale.branch_id, sale_id: sale.id, customer_id: sale.customer_id, kind: 'REVERSAL', mode: pay.mode, amount: pay.amount,
      reason: String(req.body.reason).trim(), paid_on: today(), reverses_id: pay.id, idempotency_key: key, user_id: req.user.id,
    }, { transaction: t });
    const calc = await recompute(sale, t);
    await t.commit();
    res.status(201).json({ reversal, replayed: false, sale: summary(sale, calc) });
  } catch (err) { await t.rollback(); next(err); }
};

// Pays back (or moves to the customer's advance) money that the sale no longer needs - after a return.
export const refundOverpayment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const sale = await loadSale(req, req.params.id, t);
    const amount = r2(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    const m = mode(req.body.mode || 'CASH');
    const calc0 = await recompute(sale, t);
    const paid = await netPaid(sale.id, t);
    if (amount > calc0.overpaid + 0.004) throw new AppError(`Only ${calc0.overpaid.toFixed(2)} has been overpaid on ${sale.sale_number}`, 409);
    if (amount > paid + 0.004) throw new AppError(`Only ${paid.toFixed(2)} was received in money; the rest of the overpayment came from advance / exchange credit`, 409);
    const key = idem(req, `SREF:${sale.id}`);
    if (await SalePayment.findOne({ where: { tenant_id: sale.tenant_id, idempotency_key: key }, transaction: t })) {
      await t.rollback(); return res.status(200).json({ replayed: true });
    }
    const toAdvance = !!req.body.to_advance;
    if (toAdvance && !sale.customer_id) throw new AppError('A customer is required to move money to an advance', 400);
    const refund = await SalePayment.create({
      tenant_id: sale.tenant_id, branch_id: sale.branch_id, sale_id: sale.id, customer_id: sale.customer_id, kind: 'REFUND', mode: m, amount,
      reason: toAdvance ? 'Transferred to customer advance' : (req.body.reason || 'Refund'), paid_on: today(), idempotency_key: key, user_id: req.user.id,
    }, { transaction: t });
    if (toAdvance) {
      await CustomerAdvanceEntry.create({
        tenant_id: sale.tenant_id, branch_id: sale.branch_id, customer_id: sale.customer_id, entry_type: 'RETURN_CREDIT', amount, mode: m, sale_id: sale.id,
        entry_date: today(), note: `From ${sale.sale_number}`, idempotency_key: `${key}:adv`, user_id: req.user.id,
      }, { transaction: t });
    }
    const calc = await recompute(sale, t);
    await t.commit();
    res.status(201).json({ refund, to_advance: toAdvance, sale: summary(sale, calc) });
  } catch (err) { await t.rollback(); next(err); }
};

// ------------------------------------------------------------------ customer advance account
export const receiveAdvance = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const customer = await Customer.findOne({ where: { id: req.params.customerId, tenant_id: req.scope.tenant_id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!customer) throw new AppError('Customer not found', 404);
    const branch_id = req.scope.branch_id || req.body.branch_id;
    if (!branch_id) throw new AppError('branch_id is required', 400);
    const amount = r2(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    const key = idem(req, `ADV:${customer.id}`);
    const dup = await CustomerAdvanceEntry.findOne({ where: { tenant_id: customer.tenant_id, idempotency_key: key }, transaction: t });
    if (dup) {
      if (dup.customer_id !== customer.id || Math.abs(Number(dup.amount) - amount) > 0.004) throw new AppError('This request id was already used for a different advance', 409);
      await t.rollback(); return res.status(200).json({ entry: dup, replayed: true });
    }
    const entry = await CustomerAdvanceEntry.create({
      tenant_id: customer.tenant_id, branch_id, customer_id: customer.id, entry_type: 'RECEIVED', amount, mode: mode(req.body.mode), reference: req.body.reference || null,
      note: req.body.note || null, entry_date: today(), idempotency_key: key, user_id: req.user.id,
    }, { transaction: t });
    const balance = await advanceBalance({ tenant_id: customer.tenant_id, customer_id: customer.id, transaction: t });
    await t.commit();
    res.status(201).json({ entry, replayed: false, balance });
  } catch (err) { await t.rollback(); next(err); }
};

export const advanceStatement = async (req, res, next) => {
  try {
    const customer = await Customer.findOne({ where: { id: req.params.customerId, tenant_id: req.scope.tenant_id } });
    if (!customer) throw new AppError('Customer not found', 404);
    const entries = await CustomerAdvanceEntry.findAll({ where: { tenant_id: customer.tenant_id, customer_id: customer.id }, order: [['id', 'ASC']] });
    let run = 0;
    const lines = entries.map((e) => { run = r2(run + Number(e.amount)); return { ...e.toJSON(), running_balance: run }; });
    res.json({ customer: { id: customer.id, name: customer.name }, balance: run, entries: lines });
  } catch (err) { next(err); }
};

export const refundAdvance = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const customer = await Customer.findOne({ where: { id: req.params.customerId, tenant_id: req.scope.tenant_id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!customer) throw new AppError('Customer not found', 404);
    const branch_id = req.scope.branch_id || req.body.branch_id;
    if (!branch_id) throw new AppError('branch_id is required', 400);
    const amount = r2(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    const bal = await advanceBalance({ tenant_id: customer.tenant_id, customer_id: customer.id, transaction: t });
    if (amount > bal + 0.004) throw new AppError(`Only ${bal.toFixed(2)} of advance is available`, 409);
    const key = idem(req, `ADVREF:${customer.id}`);
    if (await CustomerAdvanceEntry.findOne({ where: { tenant_id: customer.tenant_id, idempotency_key: key }, transaction: t })) { await t.rollback(); return res.status(200).json({ replayed: true }); }
    const entry = await CustomerAdvanceEntry.create({
      tenant_id: customer.tenant_id, branch_id, customer_id: customer.id, entry_type: 'REFUNDED', amount: -amount, mode: mode(req.body.mode || 'CASH'),
      note: req.body.reason || 'Advance refunded', entry_date: today(), idempotency_key: key, user_id: req.user.id,
    }, { transaction: t });
    const balance = await advanceBalance({ tenant_id: customer.tenant_id, customer_id: customer.id, transaction: t });
    await t.commit();
    res.status(201).json({ entry, replayed: false, balance });
  } catch (err) { await t.rollback(); next(err); }
};

// ------------------------------------------------------------------ returns + cancellation
async function soldGross(si, sale_id, t) {
  if (si.gross_weight_removed !== null && si.gross_weight_removed !== undefined) return Number(si.gross_weight_removed);
  // legacy sale line: read what the sale took out of stock
  const mv = await StockMovement.findAll({ where: { item_id: si.item_id, reference_type: 'SALE', reference_id: sale_id }, transaction: t, raw: true });
  return Math.abs(mv.reduce((a, m) => a + Number(m.weight_change), 0));
}

// Core: returns the given lines (stock back, credit note, books). Runs inside the caller's transaction.
async function processReturn({ sale, lines, kind, reason, user, request_key, t }) {
  const { tenant_id, branch_id } = sale;
  // discount share per sale line, proportional to the line price; the last line absorbs the rounding remainder
  const allLines = await SaleItem.findAll({ where: { sale_id: sale.id }, order: [['id', 'ASC']], transaction: t });
  const grossSum = r2(allLines.reduce((a, x) => a + Number(x.final_price), 0));
  const discountShare = new Map();
  let given = 0;
  allLines.forEach((x, i) => {
    const share = i === allLines.length - 1 ? r2(Number(sale.discount_amount) - given) : r2((Number(sale.discount_amount) * Number(x.final_price)) / (grossSum || 1));
    given = r2(given + share); discountShare.set(x.id, share);
  });
  const prepared = [];
  for (const l of lines) {
    const si = await SaleItem.findOne({ where: { id: l.sale_item_id, sale_id: sale.id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!si) throw new AppError(`Sale line ${l.sale_item_id} does not belong to ${sale.sale_number}`, 404);
    const remaining = si.quantity - si.returned_quantity;
    const qty = Number(l.quantity ?? remaining);
    if (!Number.isInteger(qty) || qty < 1) throw new AppError(`Line ${si.id}: quantity must be a whole number of at least 1`, 400);
    if (qty > remaining) throw new AppError(`Line ${si.id}: only ${remaining} unit(s) can still be returned (${qty} requested)`, 409);
    if (si.manual_weight_removed !== null && qty !== remaining) throw new AppError(`Line ${si.id} was sold by weight; return it whole`, 400);
    const item = await Item.findOne({ where: { id: si.item_id, tenant_id }, include: [BulkItem], transaction: t, lock: t.LOCK.UPDATE });
    const done = await SaleReturnItem.findAll({ where: { sale_item_id: si.id }, transaction: t, raw: true });
    const creditedSoFar = r2(done.reduce((a, d) => a + Number(d.credit_amount), 0));
    const gstSoFar = r2(done.reduce((a, d) => a + Number(d.gst_amount), 0));
    const last = qty === remaining;
    // A bill-level discount reduced what the customer actually paid, so each line is credited its price LESS its
    // share of that discount (otherwise a full return would refund more than the bill total).
    const lineNet = r2(Number(si.final_price) - (discountShare.get(si.id) || 0));
    const credit = last ? r2(lineNet - creditedSoFar) : r2((lineNet * qty) / si.quantity);
    const gst = last ? r2(Number(si.gst_amount) - gstSoFar) : r2((Number(si.gst_amount) * qty) / si.quantity);
    const grossTotal = item.mode === 'BULK' ? await soldGross(si, sale.id, t) : null;
    prepared.push({ si, item, qty, last, credit, gst, gross: grossTotal === null ? null : (last ? null : Math.round(((grossTotal * qty) / si.quantity) * 1000) / 1000), grossTotal });
  }
  if (prepared.length === 0) throw new AppError('Nothing to return', 400);

  const creditTotal = r2(prepared.reduce((a, p) => a + p.credit, 0));
  const gstTotal = r2(prepared.reduce((a, p) => a + p.gst, 0));
  const cn = await SaleReturn.create({
    tenant_id, branch_id, sale_id: sale.id, kind, credit_amount: creditTotal, gst_amount: gstTotal, reason, request_key: request_key || null, created_by: user.id,
    credit_note_number: await nextDocumentNumber({ tenant_id, doc_type: 'CREDIT_NOTE', prefix: 'CN', transaction: t }),
    ...(sale.tax_type === 'INTRA_STATE' ? { cgst_amount: r2(gstTotal / 2), sgst_amount: r2(gstTotal - r2(gstTotal / 2)), igst_amount: 0 }
      : sale.tax_type === 'INTER_STATE' ? { cgst_amount: 0, sgst_amount: 0, igst_amount: gstTotal } : {}),
  }, { transaction: t });

  for (const p of prepared) {
    const { si, item } = p;
    let grossBack = 0;
    let netBack = 0;
    if (item.mode === 'PIECE') {
      item.status = 'IN_STOCK';
      await item.save({ transaction: t, userId: user.id });
      grossBack = Number(si.net_weight_used);
      netBack = Number(si.net_weight_used);
    } else {
      const bulk = item.BulkItem;
      // The final unit takes back exactly what has not come back yet, so rounding never leaves weight behind.
      const prevGross = Number((await SaleReturnItem.sum('gross_weight', { where: { sale_item_id: si.id }, transaction: t })) || 0);
      const prevNet = Number((await SaleReturnItem.sum('net_weight', { where: { sale_item_id: si.id }, transaction: t })) || 0);
      grossBack = p.last ? Math.round((p.grossTotal - prevGross) * 1000) / 1000 : p.gross;
      netBack = p.last ? Math.round((Number(si.net_weight_used) - prevNet) * 1000) / 1000 : Math.round(((Number(si.net_weight_used) * p.qty) / si.quantity) * 1000) / 1000;
      const piecesBack = si.manual_weight_removed !== null ? 0 : p.qty;
      const bucketKey = si.sale_source === 'TRAY' ? ['tray_pieces', 'tray_gross_weight', 'tray_net_weight'] : ['total_pieces', 'total_gross_weight', 'total_net_weight'];
      bulk[bucketKey[0]] = Number(bulk[bucketKey[0]]) + piecesBack;
      bulk[bucketKey[1]] = Math.round((Number(bulk[bucketKey[1]]) + grossBack) * 1000) / 1000;
      bulk[bucketKey[2]] = Math.round((Number(bulk[bucketKey[2]]) + netBack) * 1000) / 1000;
      await bulk.save({ transaction: t });
      if (item.status === 'SOLD') { item.status = 'IN_STOCK'; await item.save({ transaction: t, userId: user.id }); }
    }
    await StockMovement.create({
      tenant_id, branch_id, item_id: item.id, movement_type: 'RETURN', bucket: item.mode === 'BULK' ? si.sale_source : (item.is_tray_display ? 'TRAY' : 'WHOLESALE'),
      quantity_change: si.manual_weight_removed !== null ? 0 : p.qty, weight_change: grossBack, reference_type: 'SALE_RETURN', reference_id: cn.id, created_by: user.id,
    }, { transaction: t });
    await SaleReturnItem.create({
      tenant_id, return_id: cn.id, sale_item_id: si.id, item_id: item.id, quantity: p.qty, gross_weight: item.mode === 'BULK' ? grossBack : null, net_weight: netBack, credit_amount: p.credit, gst_amount: p.gst,
    }, { transaction: t });
    si.returned_quantity += p.qty;
    await si.save({ transaction: t });
  }
  sale.returned_amount = r2(Number(sale.returned_amount) + creditTotal);
  return cn;
}

export const createReturn = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const sale = await loadSale(req, req.params.id, t);
    if (sale.status !== 'CONFIRMED') throw new AppError(`This sale is ${sale.status.toLowerCase()}; nothing can be returned`, 409);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required for a return', 400);
    if (!Array.isArray(req.body.items) || req.body.items.length === 0) throw new AppError('Choose at least one line to return', 400);
    const request_key = req.body.request_id ? `REQ:${String(req.body.request_id).slice(0, 100)}` : null;
    if (request_key) {
      const dup = await SaleReturn.findOne({ where: { tenant_id: sale.tenant_id, request_key }, transaction: t });
      if (dup) { const calc = await recompute(sale, t); await t.commit(); return res.status(200).json({ credit_note: dup, replayed: true, sale: summary(sale, calc) }); }
    }
    const cn = await processReturn({ sale, lines: req.body.items, kind: 'RETURN', reason: String(req.body.reason).trim(), user: req.user, request_key, t });

    // If the customer used advance on this bill, put the advance back first (it is their money, not the shop's).
    let calc = await recompute(sale, t);
    if (calc.overpaid > 0 && Number(sale.advance_applied) > 0) {
      const back = Math.min(calc.overpaid, Number(sale.advance_applied));
      await CustomerAdvanceEntry.create({
        tenant_id: sale.tenant_id, branch_id: sale.branch_id, customer_id: sale.customer_id, entry_type: 'APPLIED_REVERSAL', amount: back, sale_id: sale.id,
        entry_date: today(), note: `Return ${cn.credit_note_number}`, idempotency_key: `SRET:${cn.id}:ADV`, user_id: req.user.id,
      }, { transaction: t });
      sale.advance_applied = r2(Number(sale.advance_applied) - back);
      calc = await recompute(sale, t);
    }
    await t.commit();
    res.status(201).json({ credit_note: cn, replayed: false, sale: summary(sale, calc), refund_due: calc.overpaid });
  } catch (err) { await t.rollback(); next(err); }
};

export const listReturns = async (req, res, next) => {
  try {
    const sale = await loadSale(req, req.params.id, undefined, false);
    const notes = await SaleReturn.findAll({ where: { sale_id: sale.id }, order: [['id', 'ASC']] });
    const items = await SaleReturnItem.findAll({ where: { return_id: notes.map((n) => n.id) } });
    res.json(notes.map((n) => ({ ...n.toJSON(), items: items.filter((i) => i.return_id === n.id) })));
  } catch (err) { next(err); }
};

// Cancels the whole bill: every remaining line is returned (credit note), advance and exchange credit are restored,
// and any money held is refunded or moved to the customer's advance. The invoice itself is kept for audit.
export const cancelSale = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const sale = await loadSale(req, req.params.id, t);
    if (sale.status === 'CANCELLED') throw new AppError('This sale is already cancelled', 409);
    if (sale.status !== 'CONFIRMED') throw new AppError('Only a confirmed sale can be cancelled', 409);
    if (!APPROVERS.includes(req.user.role)) throw new AppError('Only a manager or admin can cancel a bill', 403);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to cancel a bill', 400);
    const paid = await netPaid(sale.id, t);
    const refundMode = req.body.refund_mode;
    if (paid > 0.004 && !refundMode && !req.body.to_advance) throw new AppError(`${paid.toFixed(2)} was received on this bill. Say how it is returned: refund_mode (CASH, UPI...) or to_advance.`, 400);
    if (req.body.to_advance && !sale.customer_id) throw new AppError('A customer is required to move money to an advance', 400);

    const items = await SaleItem.findAll({ where: { sale_id: sale.id }, transaction: t });
    const remainingLines = items.filter((i) => i.quantity - i.returned_quantity > 0).map((i) => ({ sale_item_id: i.id }));
    let cn = null;
    if (remainingLines.length) cn = await processReturn({ sale, lines: remainingLines, kind: 'CANCELLATION', reason: String(req.body.reason).trim(), user: req.user, request_key: null, t });

    if (Number(sale.advance_applied) > 0) {
      await CustomerAdvanceEntry.create({
        tenant_id: sale.tenant_id, branch_id: sale.branch_id, customer_id: sale.customer_id, entry_type: 'APPLIED_REVERSAL', amount: Number(sale.advance_applied), sale_id: sale.id,
        entry_date: today(), note: `Cancelled ${sale.sale_number}`, idempotency_key: `SCAN:${sale.id}:ADV`, user_id: req.user.id,
      }, { transaction: t });
    }
    const exchangeRestored = await restoreCreditFromSale({ tenant_id: sale.tenant_id, sale_id: sale.id, userId: req.user.id, transaction: t });
    await postSaleRestoredExchange({ sale, amount: exchangeRestored, user_id: req.user.id, transaction: t });
    if (paid > 0.004) {
      const m = mode(refundMode || 'CASH');
      await SalePayment.create({
        tenant_id: sale.tenant_id, branch_id: sale.branch_id, sale_id: sale.id, customer_id: sale.customer_id, kind: 'REFUND', mode: m, amount: paid,
        reason: req.body.to_advance ? 'Cancelled: transferred to customer advance' : 'Cancelled: refunded', paid_on: today(), idempotency_key: `SCAN:${sale.id}:REFUND`, user_id: req.user.id,
      }, { transaction: t });
      if (req.body.to_advance) {
        await CustomerAdvanceEntry.create({
          tenant_id: sale.tenant_id, branch_id: sale.branch_id, customer_id: sale.customer_id, entry_type: 'RETURN_CREDIT', amount: paid, mode: m, sale_id: sale.id,
          entry_date: today(), note: `Cancelled ${sale.sale_number}`, idempotency_key: `SCAN:${sale.id}:ADVIN`, user_id: req.user.id,
        }, { transaction: t });
      }
    }
    sale.status = 'CANCELLED';
    sale.cancel_reason = String(req.body.reason).trim();
    sale.cancelled_at = new Date();
    await sale.save({ transaction: t, userId: req.user.id });
    sale.paid_amount = await netPaid(sale.id, t);
    await sale.save({ transaction: t });
    await t.commit();
    res.json({ sale: { id: sale.id, sale_number: sale.sale_number, status: sale.status }, credit_note: cn, advance_restored: Number(sale.advance_applied), exchange_credit_restored: exchangeRestored, refunded: paid });
  } catch (err) { await t.rollback(); next(err); }
};
