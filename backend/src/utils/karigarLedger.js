// utils/karigarLedger.js - the only way a karigar's account changes (money + fine metal).
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { roundMoney, sumWeights } from './decimal.js';

const today = () => new Date().toISOString().slice(0, 10);
export const holderRef = (karigar_id) => `K${karigar_id}`;

// money > 0: we owe the karigar. fine_metal > 0: the karigar owes us metal. Opening balances included.
export async function karigarBalance({ karigar_id, transaction }) {
  const { Karigar, KarigarLedgerEntry } = db;
  const k = await Karigar.findByPk(karigar_id, { transaction });
  if (!k) throw new AppError('Karigar not found', 404);
  const rows = await KarigarLedgerEntry.findAll({ where: { karigar_id }, attributes: ['money_amount', 'fine_metal'], transaction, raw: true });
  const cents = rows.reduce((a, r) => a + Math.round(Number(r.money_amount) * 100), 0) + Math.round(Number(k.opening_balance || 0) * 100);
  return { money: cents / 100, fine_metal: sumWeights([k.opening_metal_balance_fine || 0, ...rows.map((r) => r.fine_metal)]) };
}

export async function postKarigarEntry({
  tenant_id, branch_id, karigar_id, entry_type, money = 0, fine_metal = 0, doc_type = null, doc_id = null,
  payment_mode = null, reason = null, entry_date = null, idempotency_key, user_id = null, transaction,
}) {
  const { KarigarLedgerEntry, Karigar } = db;
  if (!transaction) throw new Error('postKarigarEntry needs an open transaction');
  const existing = await KarigarLedgerEntry.findOne({ where: { tenant_id, idempotency_key }, transaction });
  if (existing) {
    if (existing.karigar_id !== Number(karigar_id) || Math.abs(Number(existing.money_amount) - roundMoney(money)) > 0.004
      || Math.abs(Number(existing.fine_metal) - Math.round(Number(fine_metal) * 1000) / 1000) > 0.0005) {
      throw new AppError('This request id was already used for a different entry', 409);
    }
    return { entry: existing, replayed: true };
  }
  const k = await Karigar.findOne({ where: { id: karigar_id, tenant_id }, transaction, lock: transaction.LOCK.UPDATE });
  if (!k) throw new AppError('Karigar not found', 404);
  const entry = await KarigarLedgerEntry.create({
    tenant_id, branch_id, karigar_id, entry_type, money_amount: roundMoney(money), fine_metal: Math.round(Number(fine_metal) * 1000) / 1000,
    doc_type, doc_id, payment_mode, reason, entry_date: entry_date || today(), idempotency_key, user_id,
  }, { transaction });
  return { entry, replayed: false };
}
