// utils/supplierLedger.js - the only way a supplier's account changes.
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { roundMoney, sumWeights } from './decimal.js';

const today = () => new Date().toISOString().slice(0, 10);

// Derived balance: opening + every ledger row. money > 0 = we owe the supplier.
export async function supplierBalance({ supplier_id, transaction }) {
  const { Supplier, SupplierLedgerEntry } = db;
  const supplier = await Supplier.findByPk(supplier_id, { transaction });
  if (!supplier) throw new AppError('Supplier not found', 404);
  const rows = await SupplierLedgerEntry.findAll({ where: { supplier_id }, attributes: ['money_amount', 'fine_metal'], transaction, raw: true });
  const cents = rows.reduce((a, r) => a + Math.round(Number(r.money_amount) * 100), 0) + Math.round(Number(supplier.opening_balance || 0) * 100);
  return {
    money: cents / 100,
    fine_metal: sumWeights([supplier.opening_metal_balance_fine || 0, ...rows.map((r) => r.fine_metal)]),
  };
}

// Keeps the old cached SupplierLedger row (still read by existing screens) equal to the derived balance.
export async function syncSupplierCache({ supplier_id, transaction }) {
  const { SupplierLedger } = db;
  const bal = await supplierBalance({ supplier_id, transaction });
  const [row] = await SupplierLedger.findOrCreate({ where: { supplier_id }, defaults: { supplier_id }, transaction });
  row.currency_balance = bal.money;
  row.pure_metal_balance_24k_grams = bal.fine_metal;
  await row.save({ transaction });
  return bal;
}

// Posts one entry (idempotent on idempotency_key) and refreshes the cache. Needs an open transaction.
export async function postSupplierEntry({
  tenant_id, branch_id, supplier_id, entry_type, money = 0, fine_metal = 0, doc_type = null, doc_id = null,
  payment_mode = null, reference = null, reason = null, entry_date = null, idempotency_key, reverses_id = null, user_id = null, transaction,
}) {
  const { SupplierLedgerEntry, Supplier } = db;
  if (!transaction) throw new Error('postSupplierEntry needs an open transaction');
  const existing = await SupplierLedgerEntry.findOne({ where: { tenant_id, idempotency_key }, transaction });
  if (existing) {
    if (existing.supplier_id !== Number(supplier_id) || Math.abs(Number(existing.money_amount) - roundMoney(money)) > 0.004) {
      throw new AppError('This request id was already used for a different entry', 409);
    }
    return { entry: existing, replayed: true };
  }
  const supplier = await Supplier.findOne({ where: { id: supplier_id, tenant_id }, transaction, lock: transaction.LOCK.UPDATE });
  if (!supplier) throw new AppError('Supplier not found', 404);
  const entry = await SupplierLedgerEntry.create({
    tenant_id, branch_id, supplier_id, entry_type, money_amount: roundMoney(money), fine_metal: Math.round(Number(fine_metal) * 1000) / 1000,
    doc_type, doc_id, payment_mode, reference, reason, entry_date: entry_date || today(), idempotency_key, reverses_id, user_id,
  }, { transaction });
  await syncSupplierCache({ supplier_id, transaction });
  return { entry, replayed: false };
}
