// utils/oldGoldCredit.js - apply exchange credit from an old-gold voucher to a sale, inside the sale's transaction.
// A SETTLEMENT adjustment only: it never changes the sale's taxable value.
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { roundMoney } from './decimal.js';

export const creditAvailable = (p) => (p.kind === 'EXCHANGE' && p.status === 'POSTED'
  ? roundMoney(Number(p.final_amount) - Number(p.paid_amount) - Number(p.credit_used)) : 0);

export async function applyCreditToSale({ tenant_id, voucher_id, amount, sale, customer, userId, idempotency_key, transaction }) {
  const { OldGoldPurchase, OldGoldCreditUse } = db;
  const p = await OldGoldPurchase.findOne({ where: { id: voucher_id, tenant_id }, transaction, lock: transaction.LOCK.UPDATE });
  if (!p) throw new AppError(`Old gold voucher ${voucher_id} not found`, 404);
  if (p.kind !== 'EXCHANGE') throw new AppError(`${p.voucher_number} is a buy-back; only an exchange voucher carries credit`, 409);
  if (p.status !== 'POSTED') throw new AppError(`${p.voucher_number} is cancelled`, 409);
  if (p.customer_id) {
    if (!sale.customer_id || Number(sale.customer_id) !== Number(p.customer_id)) throw new AppError(`${p.voucher_number} belongs to a different customer`, 409);
  } else if (!(customer && customer.phone && p.customer_phone && customer.phone === p.customer_phone)) {
    throw new AppError(`${p.voucher_number} is not linked to this customer`, 409);
  }
  const amt = roundMoney(amount);
  if (!(amt > 0)) throw new AppError('Exchange credit amount must be greater than 0', 400);
  const avail = creditAvailable(p);
  if (amt > avail + 0.004) throw new AppError(`Only ${avail.toFixed(2)} of exchange credit is left on ${p.voucher_number}`, 409);
  await OldGoldCreditUse.create({
    tenant_id, purchase_id: p.id, amount: amt, reference_type: 'SALE', reference_id: sale.id, note: `Applied to ${sale.sale_number}`,
    idempotency_key, created_by: userId,
  }, { transaction });
  p.credit_used = roundMoney(Number(p.credit_used) + amt);
  await p.save({ transaction, userId });
  return amt;
}

// Puts credit back when a sale is cancelled: an append-only NEGATIVE use, never an edit.
export async function restoreCreditFromSale({ tenant_id, sale_id, userId, transaction }) {
  const { OldGoldPurchase, OldGoldCreditUse } = db;
  const uses = await OldGoldCreditUse.findAll({ where: { tenant_id, reference_type: 'SALE', reference_id: sale_id }, transaction });
  const byVoucher = new Map();
  uses.forEach((u) => byVoucher.set(u.purchase_id, roundMoney((byVoucher.get(u.purchase_id) || 0) + Number(u.amount))));
  let restored = 0;
  for (const [purchase_id, net] of byVoucher) {
    if (net <= 0.004) continue;
    const p = await OldGoldPurchase.findOne({ where: { id: purchase_id, tenant_id }, transaction, lock: transaction.LOCK.UPDATE });
    await OldGoldCreditUse.create({
      tenant_id, purchase_id, amount: -net, reference_type: 'SALE', reference_id: sale_id, note: 'Sale cancelled: credit restored',
      idempotency_key: `SALE:${sale_id}:OGC-RESTORE:${purchase_id}`, created_by: userId,
    }, { transaction });
    p.credit_used = roundMoney(Number(p.credit_used) - net);
    await p.save({ transaction, userId });
    restored = roundMoney(restored + net);
  }
  return restored;
}
