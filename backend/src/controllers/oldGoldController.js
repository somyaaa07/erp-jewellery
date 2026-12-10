// controllers/oldGoldController.js - direct old-gold purchase (buy-back) and old-gold exchange.
//
// Business rules implemented here:
//  * Old metal enters stock as OLD_METAL lots (weight, tested purity, fine, cost). It never becomes
//    saleable jewellery on its own.
//  * Valuation = fine weight (or assessed weight) x agreed rate, less agreed deductions.
//  * EXCHANGE keeps the value as CREDIT held for the customer. Applying it to a new sale is a settlement
//    adjustment (see consumeCredit) - it does NOT change a sale's taxable value. How GST applies to the new
//    sale is decided in the billing module, not here.
//  * KYC: set OLD_GOLD_ID_REQUIRED_ABOVE=<amount> to require an ID reference above that amount. It is not
//    enforced by default because the legal threshold must come from your accountant, not from this code.
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { fineWeight, roundMoney, sumWeights } from '../utils/decimal.js';
import { bucket, postMovement } from '../utils/metalLedger.js';
import { reverseSource } from '../utils/accounting.js';

const {
  sequelize, OldGoldPurchase, OldGoldItem, OldGoldCreditUse, MetalLot, MetalMovement, RefiningJobLine, RefiningJob, RefiningReceipt, Customer, Location,
} = db;
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const MODES = ['CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'];
const METALS = ['GOLD', 'SILVER', 'PLATINUM', 'OTHER'];

const scopeWhere = (req, extra = {}) => ({
  tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}), ...extra,
});
const branchOf = (req) => {
  const b = req.scope.branch_id || req.body?.branch_id || req.query?.branch_id;
  if (!b) throw new AppError('branch_id is required', 400);
  return Number(b);
};

export const createOldGold = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const b = req.body;
    const requestKey = b.request_id ? `REQ:${String(b.request_id).slice(0, 100)}` : null;
    if (requestKey) {
      const dup = await OldGoldPurchase.findOne({ where: { tenant_id: req.scope.tenant_id, request_key: requestKey }, transaction: t });
      if (dup) { await t.rollback(); return res.status(200).json({ purchase: dup, replayed: true }); }
    }
    if (!['BUYBACK', 'EXCHANGE'].includes(b.kind)) throw new AppError('kind must be BUYBACK or EXCHANGE', 400);
    if (!Array.isArray(b.items) || b.items.length === 0) throw new AppError('Add at least one old-gold item', 400);

    let customer = null;
    if (b.customer_id) {
      customer = await Customer.findOne({ where: { id: b.customer_id, tenant_id: req.scope.tenant_id }, transaction: t });
      if (!customer) throw new AppError('Customer not found', 404);
    }
    const customer_name = customer ? customer.name : String(b.customer_name || '').trim();
    if (!customer_name) throw new AppError('Customer name is required', 400);
    if (b.kind === 'EXCHANGE' && !customer && !b.customer_phone) throw new AppError('An exchange needs an identifiable customer (customer_id or phone)', 400);

    let location_id = null;
    if (b.location_id) {
      const loc = await Location.findOne({ where: { id: b.location_id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t });
      if (!loc) throw new AppError('Location not found in this branch', 404);
      location_id = loc.id;
    }

    const lines = b.items.map((it, i) => {
      const n = i + 1;
      if (!it.description || !String(it.description).trim()) throw new AppError(`Item ${n}: description is required`, 400);
      if (!METALS.includes(it.metal_type)) throw new AppError(`Item ${n}: metal_type must be one of ${METALS.join(', ')}`, 400);
      const gross = r3(it.gross_weight); const ded = r3(it.deduction_weight || 0);
      if (!(gross > 0)) throw new AppError(`Item ${n}: gross_weight must be greater than 0`, 400);
      if (ded < 0 || ded >= gross) throw new AppError(`Item ${n}: stone/other deduction must be at least 0 and less than the gross weight`, 400);
      const purity = Number(it.tested_purity_percent);
      if (!(purity > 0 && purity <= 100)) throw new AppError(`Item ${n}: tested_purity_percent is required and must be between 0 and 100`, 400);
      const rate = Number(it.rate_per_gram);
      if (!(rate > 0)) throw new AppError(`Item ${n}: rate_per_gram must be greater than 0`, 400);
      if (!['FINE_GRAM', 'ASSESSED_GRAM'].includes(it.rate_basis)) throw new AppError(`Item ${n}: rate_basis must be FINE_GRAM or ASSESSED_GRAM`, 400);
      const assessed = r3(gross - ded);
      const fine = fineWeight(assessed, purity);
      const valuation = roundMoney(rate * (it.rate_basis === 'FINE_GRAM' ? fine : assessed));
      return { it, gross, ded, assessed, purity, fine, rate, valuation };
    });

    const gross_valuation = roundMoney(lines.reduce((a, l) => a + l.valuation, 0));
    const deductions = roundMoney(b.agreed_deductions || 0);
    if (deductions < 0 || deductions > gross_valuation) throw new AppError('Agreed deductions cannot be negative or more than the valuation', 400);
    const final_amount = roundMoney(gross_valuation - deductions);

    let paid = b.kind === 'BUYBACK' ? roundMoney(b.paid_amount ?? final_amount) : 0;
    if (b.kind === 'EXCHANGE' && Number(b.paid_amount || 0) !== 0) throw new AppError('An exchange keeps its value as credit; do not record a cash payment on it', 400);
    if (paid < 0 || paid > final_amount + 0.004) throw new AppError('paid_amount cannot be negative or more than the final amount', 400);
    if (paid > 0 && !MODES.includes(b.payment_mode)) throw new AppError(`payment_mode must be one of ${MODES.join(', ')}`, 400);

    const idAbove = Number(process.env.OLD_GOLD_ID_REQUIRED_ABOVE);
    if (Number.isFinite(idAbove) && idAbove > 0 && final_amount > idAbove && !(b.id_document_ref && String(b.id_document_ref).trim())) {
      throw new AppError(`An ID document reference is required for old-gold purchases above ${idAbove}`, 400);
    }

    const purchase = await OldGoldPurchase.create({
      tenant_id: req.scope.tenant_id, branch_id, request_key: requestKey, kind: b.kind,
      voucher_number: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'OLD_GOLD', prefix: 'OG', transaction: t }),
      purchase_date: b.purchase_date || new Date().toISOString().slice(0, 10),
      customer_id: customer ? customer.id : null, customer_name, customer_phone: customer ? customer.phone : (b.customer_phone || null),
      total_gross_weight: sumWeights(lines.map((l) => l.gross)), total_assessed_weight: sumWeights(lines.map((l) => l.assessed)), total_fine_weight: sumWeights(lines.map((l) => l.fine)),
      gross_valuation, agreed_deductions: deductions, final_amount, payment_mode: paid > 0 ? b.payment_mode : null, paid_amount: paid,
      testing_remarks: b.testing_remarks || null, id_document_type: b.id_document_type || null, id_document_ref: b.id_document_ref || null, created_by: req.user.id,
    }, { transaction: t, userId: req.user.id });

    const items = [];
    for (const [i, l] of lines.entries()) {
      const costPerGram = Math.round((l.valuation / l.assessed) * 10000) / 10000;
      const lot = await MetalLot.create({
        tenant_id: req.scope.tenant_id, branch_id, metal_type: l.it.metal_type, material_class: 'OLD_METAL',
        lot_no: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'METAL_LOT', prefix: 'LOT', transaction: t }),
        purity_code: `${l.purity}%`, purity_percent: l.purity, cost_per_gram: costPerGram, source_type: 'OLD_GOLD', source_id: purchase.id,
        remarks: `${purchase.voucher_number}: ${String(l.it.description).trim()}`,
      }, { transaction: t });
      const item = await OldGoldItem.create({
        tenant_id: req.scope.tenant_id, purchase_id: purchase.id, description: String(l.it.description).trim(), metal_type: l.it.metal_type,
        gross_weight: l.gross, deduction_weight: l.ded, assessed_weight: l.assessed, tested_purity_percent: l.purity, fine_weight: l.fine,
        rate_basis: l.it.rate_basis, rate_per_gram: l.rate, valuation: l.valuation, metal_lot_id: lot.id,
      }, { transaction: t });
      await postMovement({
        tenant_id: req.scope.tenant_id, branch_id, lot_id: lot.id, movement_type: 'RECEIPT', to: bucket('AVAILABLE', location_id), gross_weight: l.assessed,
        doc_type: 'OLD_GOLD', doc_id: purchase.id, idempotency_key: `OG:${purchase.id}:${i}:receipt`, reason: `Old gold ${purchase.voucher_number}`, user_id: req.user.id, transaction: t,
      });
      items.push(item);
    }
    await t.commit();
    res.status(201).json({ purchase, items, available_credit: purchase.kind === 'EXCHANGE' ? final_amount : 0, replayed: false });
  } catch (err) { await t.rollback(); next(err); }
};

const availableCredit = (p) => (p.kind === 'EXCHANGE' && p.status === 'POSTED'
  ? roundMoney(Number(p.final_amount) - Number(p.paid_amount) - Number(p.credit_used)) : 0);

export const listOldGold = async (req, res, next) => {
  try {
    const where = scopeWhere(req);
    if (!req.scope.branch_id && req.query.branch_id) where.branch_id = req.query.branch_id;
    ['kind', 'status', 'customer_id'].forEach((f) => { if (req.query[f]) where[f] = req.query[f]; });
    const rows = await OldGoldPurchase.findAll({ where, order: [['id', 'DESC']] });
    res.json(rows.map((p) => ({ ...p.toJSON(), available_credit: availableCredit(p) })));
  } catch (err) { next(err); }
};

export const getOldGold = async (req, res, next) => {
  try {
    const p = await OldGoldPurchase.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!p) throw new AppError('Old gold voucher not found', 404);
    const items = await OldGoldItem.findAll({ where: { purchase_id: p.id }, order: [['id', 'ASC']] });
    const uses = await OldGoldCreditUse.findAll({ where: { purchase_id: p.id }, order: [['id', 'ASC']] });
    res.json({ purchase: p, items, credit_uses: uses, available_credit: availableCredit(p) });
  } catch (err) { next(err); }
};

// Applies exchange credit to a sale (or other settlement). A SETTLEMENT adjustment only: it never alters a sale's
// taxable value. Idempotent on request_id; cannot exceed the credit still available.
export const consumeCredit = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const p = await OldGoldPurchase.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!p) throw new AppError('Old gold voucher not found', 404);
    if (p.kind !== 'EXCHANGE') throw new AppError('Only an exchange voucher carries credit', 409);
    if (p.status !== 'POSTED') throw new AppError('This voucher is cancelled', 409);
    const amount = roundMoney(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    const key = req.body.request_id ? `REQ:${String(req.body.request_id).slice(0, 100)}` : `OGC:${p.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    const dup = await OldGoldCreditUse.findOne({ where: { tenant_id: p.tenant_id, idempotency_key: key }, transaction: t });
    if (dup) {
      if (dup.purchase_id !== p.id || Math.abs(Number(dup.amount) - amount) > 0.004) throw new AppError('This request id was already used for a different credit use', 409);
      await t.rollback();
      return res.status(200).json({ credit_use: dup, replayed: true, available_credit: availableCredit(p) });
    }
    const avail = availableCredit(p);
    if (amount > avail + 0.004) throw new AppError(`Only ${avail.toFixed(2)} of exchange credit is left on ${p.voucher_number}`, 409);
    const use = await OldGoldCreditUse.create({
      tenant_id: p.tenant_id, purchase_id: p.id, amount, reference_type: req.body.reference_type || null, reference_id: req.body.reference_id || null,
      note: req.body.note || null, idempotency_key: key, created_by: req.user.id,
    }, { transaction: t });
    p.credit_used = roundMoney(Number(p.credit_used) + amount);
    await p.save({ transaction: t, userId: req.user.id });
    await t.commit();
    res.status(201).json({ credit_use: use, replayed: false, available_credit: availableCredit(p) });
  } catch (err) { await t.rollback(); next(err); }
};

// Cancels a voucher by reversing its stock receipts. Refused if credit was used or the metal is no longer on hand.
export const cancelOldGold = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const p = await OldGoldPurchase.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!p) throw new AppError('Old gold voucher not found', 404);
    if (p.status === 'CANCELLED') throw new AppError('This voucher is already cancelled', 409);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to cancel a voucher', 400);
    if (Number(p.credit_used) > 0) throw new AppError('Exchange credit from this voucher has already been used; it cannot be cancelled', 409);

    const items = await OldGoldItem.findAll({ where: { purchase_id: p.id }, transaction: t });
    for (const [i, item] of items.entries()) {
      const receipt = await MetalMovement.findOne({ where: { tenant_id: p.tenant_id, idempotency_key: `OG:${p.id}:${i}:receipt` }, transaction: t });
      if (!receipt) throw new AppError('Original stock receipt not found; cannot reverse', 409);
      await postMovement({
        tenant_id: p.tenant_id, branch_id: p.branch_id, lot_id: item.metal_lot_id, movement_type: 'REVERSAL',
        from: bucket('AVAILABLE', receipt.to_location_id), gross_weight: item.assessed_weight, doc_type: 'OLD_GOLD', doc_id: p.id,
        idempotency_key: `OG:${p.id}:${i}:cancel`, reverses_id: receipt.id, reason: `Cancelled: ${String(req.body.reason).trim()}`, user_id: req.user.id, transaction: t,
      });
    }
    // the voucher's journal is reversed (never deleted)
    await reverseSource({ tenant_id: p.tenant_id, source_type: 'OLD_GOLD', source_id: p.id, reason: String(req.body.reason).trim(), user_id: req.user.id, transaction: t });
    p.status = 'CANCELLED';
    p.cancel_reason = String(req.body.reason).trim();
    await p.save({ transaction: t, userId: req.user.id });
    await t.commit();
    res.json({ purchase: p, refund_due_from_customer: Number(p.paid_amount) });
  } catch (err) { await t.rollback(); next(err); }
};

// Old gold purchase -> lot -> refining job(s) -> refined / scrap lot(s): the full chain.
export const traceOldGold = async (req, res, next) => {
  try {
    const p = await OldGoldPurchase.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!p) throw new AppError('Old gold voucher not found', 404);
    const items = await OldGoldItem.findAll({ where: { purchase_id: p.id } });
    const chain = [];
    for (const item of items) {
      const lines = await RefiningJobLine.findAll({ where: { lot_id: item.metal_lot_id } });
      const jobs = [];
      for (const line of lines) {
        const job = await RefiningJob.findByPk(line.job_id);
        const receipts = await RefiningReceipt.findAll({ where: { job_id: line.job_id } });
        jobs.push({
          job_number: job.job_number, status: job.status, issued_gross: Number(line.gross_weight), issued_fine: Number(line.fine_weight),
          outputs: receipts.map((r) => ({ receipt_number: r.receipt_number, refined_lot_id: r.refined_lot_id, refined_gross: Number(r.refined_gross), scrap_lot_id: r.scrap_lot_id, process_loss_fine: Number(r.process_loss_fine) })),
        });
      }
      chain.push({ item_id: item.id, description: item.description, lot_id: item.metal_lot_id, fine_weight: Number(item.fine_weight), refining: jobs });
    }
    res.json({ voucher_number: p.voucher_number, chain });
  } catch (err) { next(err); }
};
