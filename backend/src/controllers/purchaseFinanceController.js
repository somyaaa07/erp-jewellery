// controllers/purchaseFinanceController.js
// Supplier payments / advances / adjustments, raw-metal receipt into a lot, and purchase returns.
// Everything posts to the append-only ledgers (supplier + metal) inside ONE transaction.
import crypto from 'crypto';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { fineWeight, roundMoney, sumWeights } from '../utils/decimal.js';
import { postSupplierEntry, supplierBalance } from '../utils/supplierLedger.js';
import { bucket, postMovement } from '../utils/metalLedger.js';
import { PAYMENT_MODES } from '../models/supplierLedgerEntry.js';

const {
  sequelize, Supplier, Purchase, PurchaseReturn, SupplierLedgerEntry, MetalLot, MetalMovement, Location,
} = db;

const scopeWhere = (req, extra = {}) => ({
  tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}), ...extra,
});
const key = (req, prefix) => (req.body.request_id || req.get('Idempotency-Key')
  ? `REQ:${String(req.body.request_id || req.get('Idempotency-Key')).slice(0, 100)}` : `${prefix}:${crypto.randomUUID()}`);

async function loadSupplier(req, id, t) {
  const s = await Supplier.findOne({ where: scopeWhere(req, { id }), transaction: t });
  if (!s) throw new AppError('Supplier not found', 404);
  return s;
}

async function returnedTotals(purchase_id, t) {
  const rows = await PurchaseReturn.findAll({ where: { purchase_id }, attributes: ['gross_weight', 'credit_amount'], transaction: t, raw: true });
  return {
    gross: sumWeights(rows.map((r) => r.gross_weight)),
    credit: roundMoney(rows.reduce((a, r) => a + Number(r.credit_amount), 0)),
  };
}

const paymentStatus = (paid, net) => {
  if (paid <= 0.004) return 'UNPAID';
  return paid + 0.004 >= net ? 'PAID' : 'PARTIAL';
};

// POST /suppliers/:id/payments  or  /purchases/:id/payments
// Linked to a purchase: cannot pay more than is still due on it. Not linked: it is an advance.
export const addPayment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    let purchase = null;
    let supplier;
    if (req.params.purchaseId) {
      purchase = await Purchase.findOne({ where: scopeWhere(req, { id: req.params.purchaseId }), transaction: t, lock: t.LOCK.UPDATE });
      if (!purchase) throw new AppError('Purchase not found', 404);
      supplier = await loadSupplier(req, purchase.supplier_id, t);
    } else {
      supplier = await loadSupplier(req, req.params.id, t);
    }
    const amount = roundMoney(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    const mode = req.body.payment_mode;
    if (!PAYMENT_MODES.includes(mode)) throw new AppError(`payment_mode must be one of ${PAYMENT_MODES.join(', ')}`, 400);

    if (purchase) {
      if (purchase.verification_status !== 'VERIFIED') throw new AppError('This purchase is not approved yet (tunch verification pending)', 409);
      const returned = await returnedTotals(purchase.id, t);
      const net = roundMoney(Number(purchase.total_amount) - returned.credit);
      const due = roundMoney(net - Number(purchase.paid_amount));
      if (amount > due + 0.004) throw new AppError(`Payment of ${amount.toFixed(2)} is more than the ${due.toFixed(2)} still due on ${purchase.purchase_number}. Record the extra as an advance instead.`, 409);
    }

    const { entry, replayed } = await postSupplierEntry({
      tenant_id: req.scope.tenant_id, branch_id: supplier.branch_id, supplier_id: supplier.id,
      entry_type: purchase ? 'PAYMENT' : 'ADVANCE', money: -amount,
      doc_type: purchase ? 'PURCHASE' : null, doc_id: purchase ? purchase.id : null, payment_mode: mode,
      reference: req.body.reference || null, reason: req.body.reason || (purchase ? `Payment for ${purchase.purchase_number}` : 'Advance to supplier'),
      entry_date: req.body.paid_on || null, idempotency_key: key(req, 'SUPPAY'), user_id: req.user.id, transaction: t,
    });

    if (purchase && !replayed) {
      purchase.paid_amount = roundMoney(Number(purchase.paid_amount) + amount);
      const returned = await returnedTotals(purchase.id, t);
      purchase.payment_status = paymentStatus(Number(purchase.paid_amount), Number(purchase.total_amount) - returned.credit);
      await purchase.save({ transaction: t, userId: req.user.id });
    }
    const balance = await supplierBalance({ supplier_id: supplier.id, transaction: t });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ entry, replayed, balance, purchase });
  } catch (err) { await t.rollback(); next(err); }
};

// POST /suppliers/:id/adjustments  { direction: 'DEBIT'|'CREDIT', amount, reason }
// DEBIT  = we debit the supplier (they owe us / we owe less).  CREDIT = we credit them (we owe more).
export const addAdjustment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const supplier = await loadSupplier(req, req.params.id, t);
    const amount = roundMoney(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    if (!['DEBIT', 'CREDIT'].includes(req.body.direction)) throw new AppError('direction must be DEBIT or CREDIT', 400);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required for an adjustment', 400);
    const { entry, replayed } = await postSupplierEntry({
      tenant_id: req.scope.tenant_id, branch_id: supplier.branch_id, supplier_id: supplier.id,
      entry_type: req.body.direction === 'DEBIT' ? 'DEBIT_NOTE' : 'CREDIT_NOTE',
      money: req.body.direction === 'DEBIT' ? -amount : amount, reason: String(req.body.reason).trim(),
      reference: req.body.reference || null, idempotency_key: key(req, 'SUPADJ'), user_id: req.user.id, transaction: t,
    });
    const balance = await supplierBalance({ supplier_id: supplier.id, transaction: t });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ entry, replayed, balance });
  } catch (err) { await t.rollback(); next(err); }
};

// GET /suppliers/:id/ledger - statement with running balance, derived only from posted entries.
export const supplierLedger = async (req, res, next) => {
  try {
    const supplier = await loadSupplier(req, req.params.id);
    const entries = await SupplierLedgerEntry.findAll({ where: { supplier_id: supplier.id }, order: [['id', 'ASC']] });
    let money = Math.round(Number(supplier.opening_balance || 0) * 100);
    let fine = Math.round(Number(supplier.opening_metal_balance_fine || 0) * 1000);
    const lines = entries.map((e) => {
      money += Math.round(Number(e.money_amount) * 100);
      fine += Math.round(Number(e.fine_metal) * 1000);
      return { ...e.toJSON(), running_money: money / 100, running_fine_metal: fine / 1000 };
    });
    res.json({
      supplier: { id: supplier.id, code: supplier.code, name: supplier.name },
      opening: { money: Number(supplier.opening_balance || 0), fine_metal: Number(supplier.opening_metal_balance_fine || 0) },
      balance: { money: money / 100, fine_metal: fine / 1000 },
      entries: lines,
    });
  } catch (err) { next(err); }
};

// POST /purchases/:id/receive-metal  { location_id?, material_class?, purity_code? }
// Receives a RAW_METAL purchase into a metal lot (weight, purity, fine, cost). Once only.
export const receiveMetal = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const purchase = await Purchase.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!purchase) throw new AppError('Purchase not found', 404);
    if (purchase.purchase_kind !== 'RAW_METAL') throw new AppError('Only raw-metal purchases are received as a metal lot; ready-made jewellery is received as tagged items', 409);
    if (purchase.verification_status !== 'VERIFIED' || purchase.tunch_percentage === null) throw new AppError('Verify the tunch before receiving the metal', 409);
    if (purchase.metal_lot_id) throw new AppError('This purchase has already been received into a metal lot', 409);
    if (purchase.received_into_inventory) throw new AppError('This purchase was already received into design inventory; receiving it again would count the stock twice', 409);

    let location_id = null;
    if (req.body.location_id) {
      const loc = await Location.findOne({ where: { id: req.body.location_id, tenant_id: req.scope.tenant_id, branch_id: purchase.branch_id }, transaction: t });
      if (!loc) throw new AppError('Location not found in this branch', 404);
      location_id = loc.id;
    }
    const klass = req.body.material_class || 'BULLION';
    if (!['BULLION', 'RAW', 'SCRAP', 'REFINED', 'OLD_METAL'].includes(klass)) throw new AppError('Invalid material_class', 400);

    const gross = Number(purchase.gross_weight);
    const lot = await MetalLot.create({
      tenant_id: purchase.tenant_id, branch_id: purchase.branch_id, metal_type: purchase.metal_type, material_class: klass,
      lot_no: await nextDocumentNumber({ tenant_id: purchase.tenant_id, doc_type: 'METAL_LOT', prefix: 'LOT', transaction: t }),
      purity_code: req.body.purity_code || `${Number(purchase.tunch_percentage)}%`, purity_percent: purchase.tunch_percentage,
      cost_per_gram: Math.round((Number(purchase.subtotal_amount) / gross) * 10000) / 10000,
      source_type: 'PURCHASE', source_id: purchase.id, remarks: `Purchase ${purchase.purchase_number}`,
    }, { transaction: t });
    const { movement } = await postMovement({
      tenant_id: purchase.tenant_id, branch_id: purchase.branch_id, lot_id: lot.id, movement_type: 'RECEIPT',
      to: bucket('AVAILABLE', location_id), gross_weight: gross, doc_type: 'PURCHASE', doc_id: purchase.id,
      idempotency_key: `PUR:${purchase.id}:receipt`, reason: `Received ${purchase.purchase_number}`, user_id: req.user.id, transaction: t,
    });
    purchase.metal_lot_id = lot.id;
    await purchase.save({ transaction: t, userId: req.user.id });
    await t.commit();
    res.status(201).json({ purchase, lot, movement });
  } catch (err) { await t.rollback(); next(err); }
};

// POST /purchases/:id/returns  { gross_weight, reason, request_id? }
// Weight-wise (partial or full) return of received metal. Reverses stock AND the supplier account.
export const createReturn = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const purchase = await Purchase.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!purchase) throw new AppError('Purchase not found', 404);
    if (!purchase.metal_lot_id) throw new AppError('Only metal received into a lot can be returned by weight', 409);
    const weight = Math.round(Number(req.body.gross_weight) * 1000) / 1000;
    if (!(weight > 0)) throw new AppError('gross_weight must be greater than 0', 400);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required for a purchase return', 400);

    const already = await returnedTotals(purchase.id, t);
    const eligible = sumWeights([purchase.gross_weight, -already.gross]);
    if (weight > eligible + 0.0005) throw new AppError(`Only ${eligible.toFixed(3)} g of ${purchase.purchase_number} can still be returned (${weight.toFixed(3)} g requested)`, 409);

    // Where the metal was received (the lot's original receipt bucket).
    const receipt = await MetalMovement.findOne({ where: { tenant_id: purchase.tenant_id, idempotency_key: `PUR:${purchase.id}:receipt` }, transaction: t });
    const idem = key(req, `PURRET:${purchase.id}`);
    const replay = await MetalMovement.findOne({ where: { tenant_id: purchase.tenant_id, idempotency_key: `${idem}:stock` }, transaction: t });
    if (replay) {
      const existing = await PurchaseReturn.findOne({ where: { metal_movement_id: replay.id }, transaction: t });
      await t.rollback();
      return res.status(200).json({ purchase_return: existing, replayed: true });
    }

    const fine = purchase.tunch_percentage === null ? 0 : fineWeight(weight, purchase.tunch_percentage);
    const fullReturn = Math.abs(weight - eligible) < 0.0005;
    const credit = fullReturn
      ? roundMoney(Number(purchase.total_amount) - already.credit) // remainder, so rounding never leaves a paisa behind
      : roundMoney((Number(purchase.total_amount) * weight) / Number(purchase.gross_weight));

    // 1) stock out of the lot (refused with 409 if it is no longer on hand)
    const { movement } = await postMovement({
      tenant_id: purchase.tenant_id, branch_id: purchase.branch_id, lot_id: purchase.metal_lot_id, movement_type: 'ADJUSTMENT',
      from: bucket('AVAILABLE', receipt ? receipt.to_location_id : null), gross_weight: weight,
      doc_type: 'PURCHASE_RETURN', doc_id: purchase.id, idempotency_key: `${idem}:stock`,
      reason: String(req.body.reason).trim(), user_id: req.user.id, transaction: t,
    });
    // 2) the return document
    const ret = await PurchaseReturn.create({
      tenant_id: purchase.tenant_id, branch_id: purchase.branch_id, purchase_id: purchase.id, supplier_id: purchase.supplier_id,
      return_number: await nextDocumentNumber({ tenant_id: purchase.tenant_id, doc_type: 'PURCHASE_RETURN', prefix: 'PR', transaction: t }),
      gross_weight: weight, fine_weight: fine, credit_amount: credit, reason: String(req.body.reason).trim(),
      metal_movement_id: movement.id, created_by: req.user.id,
    }, { transaction: t });
    // 3) the supplier account
    await postSupplierEntry({
      tenant_id: purchase.tenant_id, branch_id: purchase.branch_id, supplier_id: purchase.supplier_id, entry_type: 'PURCHASE_RETURN',
      money: -credit, fine_metal: -fine, doc_type: 'PURCHASE_RETURN', doc_id: ret.id, reason: `Return ${ret.return_number} of ${purchase.purchase_number}`,
      idempotency_key: `${idem}:ledger`, user_id: req.user.id, transaction: t,
    });
    // 4) payment status against the reduced amount
    const after = await returnedTotals(purchase.id, t);
    purchase.payment_status = paymentStatus(Number(purchase.paid_amount), Number(purchase.total_amount) - after.credit);
    await purchase.save({ transaction: t, userId: req.user.id });

    await t.commit();
    res.status(201).json({ purchase_return: ret, replayed: false });
  } catch (err) { await t.rollback(); next(err); }
};

export const listReturns = async (req, res, next) => {
  try {
    const purchase = await Purchase.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!purchase) throw new AppError('Purchase not found', 404);
    const rows = await PurchaseReturn.findAll({ where: { purchase_id: purchase.id }, order: [['id', 'ASC']] });
    const totals = await returnedTotals(purchase.id);
    res.json({ returns: rows, returned_gross: totals.gross, credited: totals.credit, still_returnable: sumWeights([purchase.gross_weight, -totals.gross]) });
  } catch (err) { next(err); }
};
