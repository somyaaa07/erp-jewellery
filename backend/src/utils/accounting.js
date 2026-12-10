// utils/accounting.js - double-entry posting engine.
//
// DESIGN DECISIONS (all configurable or flagged, none silent):
//  * Periodic inventory method. Purchases are debited to a Purchases account and sales credited to Sales at the invoice's
//    taxable value. Closing stock / cost of goods sold is NOT auto-posted because finished pieces do not carry a cost; a
//    period-end stock-adjustment journal is entered manually (the stock valuation report gives the figure).
//  * Input GST on purchases is claimed only if accounting_settings.claim_input_gst is true; otherwise the tax is part of the
//    purchase cost.
//  * Every entry is balanced (to the paisa), append-only, idempotent on its key, and refused inside a locked period.
//  * Posting is automatic: model hooks (registerAccountingHooks) post a journal the moment a payment, advance, supplier /
//    karigar ledger entry, credit note or old-gold voucher is recorded - in the SAME transaction, so a failed or locked
//    posting rolls the business document back too.
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from './documentNumber.js';

const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (c) => c / 100;
export const BANK_MODES = ['BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'];

// key, code, name, type, debit-normal
export const CHART = [
  ['CASH', '1001', 'Cash in Hand', 'ASSET', true],
  ['BANK', '1002', 'Bank and Digital Receipts', 'ASSET', true],
  ['RECEIVABLE', '1100', 'Customer Receivables', 'ASSET', true],
  ['INPUT_GST', '1200', 'Input GST', 'ASSET', true],
  ['INVENTORY', '1300', 'Stock in Trade', 'ASSET', true],
  ['PAYABLE_SUPPLIER', '2001', 'Supplier Payables', 'LIABILITY', false],
  ['PAYABLE_KARIGAR', '2002', 'Karigar Payables', 'LIABILITY', false],
  ['CUSTOMER_ADVANCE', '2100', 'Customer Advances', 'LIABILITY', false],
  ['EXCHANGE_CREDIT', '2101', 'Exchange Credit Held', 'LIABILITY', false],
  ['OTHER_PAYABLE', '2300', 'Other Payables', 'LIABILITY', false],
  ['OUTPUT_GST', '2200', 'Output GST (combined)', 'LIABILITY', false],
  ['OUTPUT_CGST', '2201', 'Output CGST', 'LIABILITY', false],
  ['OUTPUT_SGST', '2202', 'Output SGST', 'LIABILITY', false],
  ['OUTPUT_IGST', '2203', 'Output IGST', 'LIABILITY', false],
  ['EQUITY_OPENING', '3001', 'Opening Balance Equity', 'EQUITY', false],
  ['SALES', '4001', 'Sales', 'INCOME', false],
  ['SALES_RETURNS', '4002', 'Sales Returns', 'INCOME', true],
  ['PURCHASES', '5001', 'Purchases', 'EXPENSE', true],
  ['OLD_GOLD_PURCHASES', '5002', 'Old Gold Purchases', 'EXPENSE', true],
  ['PURCHASE_RETURNS', '5003', 'Purchase Returns', 'EXPENSE', false],
  ['LABOUR', '5101', 'Karigar Labour', 'EXPENSE', true],
  ['REFINING', '5102', 'Refining Charges', 'EXPENSE', true],
  ['SUPPLIER_ADJ', '5201', 'Supplier Adjustments', 'EXPENSE', true],
];

export async function ensureChart(tenant_id, transaction) {
  const { Account } = db;
  const have = await Account.findAll({ where: { tenant_id }, attributes: ['system_key'], transaction, raw: true });
  const keys = new Set(have.map((a) => a.system_key));
  for (const [system_key, code, name, type, debit_normal] of CHART) {
    if (keys.has(system_key)) continue;
    // eslint-disable-next-line no-await-in-loop
    await Account.create({ tenant_id, system_key, code, name, type, debit_normal }, { transaction });
  }
}

export async function getSettings(tenant_id, transaction) {
  const { AccountingSetting } = db;
  const [row] = await AccountingSetting.findOrCreate({ where: { tenant_id }, defaults: { tenant_id }, transaction });
  return row;
}

async function accountByKey(tenant_id, transaction) {
  await ensureChart(tenant_id, transaction);
  const rows = await db.Account.findAll({ where: { tenant_id }, transaction });
  return new Map(rows.map((a) => [a.system_key || `id:${a.id}`, a]));
}

export const payKey = (mode) => (mode && BANK_MODES.includes(mode) ? 'BANK' : 'CASH');

// Posts one balanced entry. lines: [{ key | account_id, debit, credit, party_type, party_id, narration }].
// Returns { entry, replayed } or { entry: null } when every line is zero.
export async function postJournal({
  tenant_id, branch_id = null, date, source_type, source_id = null, memo = null, lines, idempotency_key, reverses_id = null, user_id = null, transaction,
}) {
  const { JournalEntry, JournalLine, Account } = db;
  if (!transaction) throw new Error('postJournal needs an open transaction');
  if (!idempotency_key) throw new Error('postJournal needs an idempotency key');
  const existing = await JournalEntry.findOne({ where: { tenant_id, idempotency_key }, transaction });
  if (existing) return { entry: existing, replayed: true };

  const settings = await getSettings(tenant_id, transaction);
  const entryDate = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  if (settings.lock_date && entryDate <= String(settings.lock_date)) {
    throw new AppError(`The books are locked up to ${settings.lock_date}; nothing can be posted dated ${entryDate}. Date the transaction after the lock, or have an admin move the lock date.`, 409);
  }

  const accounts = await accountByKey(tenant_id, transaction);
  const prepared = [];
  for (const l of lines) {
    const debit = cents(l.debit); const credit = cents(l.credit);
    if (debit < 0 || credit < 0) throw new AppError('Journal amounts cannot be negative', 400);
    if (debit === 0 && credit === 0) continue;
    if (debit > 0 && credit > 0) throw new AppError('A journal line is either a debit or a credit, not both', 400);
    let account = l.key ? accounts.get(l.key) : null;
    if (!account && l.account_id) account = await Account.findOne({ where: { id: l.account_id, tenant_id }, transaction });
    if (!account) throw new AppError(`Account ${l.key || l.account_id} not found`, 404);
    if (!account.is_active) throw new AppError(`Account ${account.code} ${account.name} is inactive`, 409);
    prepared.push({ account_id: account.id, debit, credit, party_type: l.party_type || null, party_id: l.party_id || null, narration: l.narration || null });
  }
  if (prepared.length === 0) return { entry: null, replayed: false };
  const dr = prepared.reduce((a, l) => a + l.debit, 0); const cr = prepared.reduce((a, l) => a + l.credit, 0);
  if (dr !== cr) throw new AppError(`Journal does not balance: debits ${money(dr).toFixed(2)} vs credits ${money(cr).toFixed(2)}`, 400);
  if (prepared.length < 2) throw new AppError('A journal needs at least two lines', 400);

  const entry = await JournalEntry.create({
    tenant_id, branch_id, entry_date: entryDate, source_type, source_id, memo, idempotency_key, reverses_id, created_by: user_id,
    entry_number: await nextDocumentNumber({ tenant_id, doc_type: 'JOURNAL', prefix: 'JV', transaction }),
  }, { transaction });
  for (const l of prepared) {
    // eslint-disable-next-line no-await-in-loop
    await JournalLine.create({ tenant_id, entry_id: entry.id, account_id: l.account_id, debit: money(l.debit), credit: money(l.credit), party_type: l.party_type, party_id: l.party_id, narration: l.narration }, { transaction });
  }
  return { entry, replayed: false };
}

// Reverses one entry (swaps debits and credits) once. The original is never touched.
export async function reverseEntry({ tenant_id, entry_id, reason, date = null, user_id = null, transaction }) {
  const { JournalEntry, JournalLine } = db;
  const orig = await JournalEntry.findOne({ where: { id: entry_id, tenant_id }, transaction });
  if (!orig) throw new AppError('Journal entry not found', 404);
  if (orig.reverses_id) throw new AppError('A reversing entry cannot itself be reversed; post a new entry instead', 409);
  const lines = await JournalLine.findAll({ where: { entry_id: orig.id }, transaction });
  return postJournal({
    tenant_id, branch_id: orig.branch_id, date, source_type: orig.source_type, source_id: orig.source_id, memo: `Reversal of ${orig.entry_number}: ${reason}`,
    idempotency_key: `REV:${orig.id}`, reverses_id: orig.id, user_id, transaction,
    lines: lines.map((l) => ({ account_id: l.account_id, debit: l.credit, credit: l.debit, party_type: l.party_type, party_id: l.party_id, narration: l.narration })),
  });
}

// Reverses every not-yet-reversed entry of a source document (e.g. a cancelled old-gold voucher).
export async function reverseSource({ tenant_id, source_type, source_id, reason, user_id, transaction }) {
  const { JournalEntry } = db;
  const entries = await JournalEntry.findAll({ where: { tenant_id, source_type, source_id, reverses_id: null }, order: [['id', 'ASC']], transaction });
  for (const e of entries) {
    // eslint-disable-next-line no-await-in-loop
    await reverseEntry({ tenant_id, entry_id: e.id, reason, user_id, transaction });
  }
}

const gstLines = (rec, side) => {
  // side: 'credit' for a sale, 'debit' for a credit note. Uses the CGST/SGST/IGST split when the sale has one.
  const total = Number(rec.gst_amount || 0);
  if (rec.cgst_amount !== null && rec.cgst_amount !== undefined && (Number(rec.cgst_amount) || Number(rec.sgst_amount) || Number(rec.igst_amount))) {
    return [['OUTPUT_CGST', rec.cgst_amount], ['OUTPUT_SGST', rec.sgst_amount], ['OUTPUT_IGST', rec.igst_amount]].map(([key, v]) => ({ key, [side]: Number(v || 0) }));
  }
  return [{ key: 'OUTPUT_GST', [side]: total }];
};

// ---- a confirmed sale: ONE entry covering receipts, advance, exchange credit, receivable, sales and output GST ----
export async function postSaleConfirmed(sale, transaction) {
  const { SalePayment } = db;
  const receipts = await SalePayment.findAll({ where: { sale_id: sale.id, kind: 'RECEIPT' }, transaction });
  const total = cents(sale.total_amount);
  const party = sale.customer_id ? { party_type: 'CUSTOMER', party_id: sale.customer_id } : {};
  const lines = receipts.map((r) => ({ key: payKey(r.mode), debit: r.amount, narration: `${r.mode} receipt` }));
  lines.push({ key: 'CUSTOMER_ADVANCE', debit: sale.advance_applied, ...party });
  lines.push({ key: 'EXCHANGE_CREDIT', debit: sale.exchange_applied, ...party });
  const settled = receipts.reduce((a, r) => a + cents(r.amount), 0) + cents(sale.advance_applied) + cents(sale.exchange_applied);
  lines.push({ key: 'RECEIVABLE', debit: money(Math.max(0, total - settled)), ...party, narration: 'Balance due' });
  lines.push({ key: 'SALES', credit: money(cents(sale.subtotal_amount) - cents(sale.discount_amount)) });
  gstLines({ ...sale.toJSON(), gst_amount: sale.gst_amount }, 'credit').forEach((l) => lines.push(l));
  return postJournal({
    tenant_id: sale.tenant_id, branch_id: sale.branch_id, date: sale.sale_date, source_type: 'SALE', source_id: sale.id,
    memo: `Sale ${sale.sale_number}`, idempotency_key: `SALE:${sale.id}`, lines, transaction,
  });
}

export async function postSaleRestoredExchange({ sale, amount, user_id, transaction }) {
  if (!(Number(amount) > 0)) return null;
  return postJournal({
    tenant_id: sale.tenant_id, branch_id: sale.branch_id, source_type: 'SALE', source_id: sale.id, memo: `Exchange credit restored: ${sale.sale_number}`,
    idempotency_key: `SALE:${sale.id}:EXC-RESTORE`, user_id, transaction,
    lines: [{ key: 'RECEIVABLE', debit: amount, ...(sale.customer_id ? { party_type: 'CUSTOMER', party_id: sale.customer_id } : {}) }, { key: 'EXCHANGE_CREDIT', credit: amount, ...(sale.customer_id ? { party_type: 'CUSTOMER', party_id: sale.customer_id } : {}) }],
  });
}

// ---------------------------------------------------------------- hooks: post as the record is created
const dateOf = (d) => (d ? String(d).slice(0, 10) : undefined);

async function onSalePayment(p, transaction) {
  if (String(p.idempotency_key).startsWith('SALE:')) return; // part of the sale entry itself
  const party = p.customer_id ? { party_type: 'CUSTOMER', party_id: p.customer_id } : {};
  const pay = payKey(p.mode);
  const into = p.kind === 'RECEIPT';
  await postJournal({
    tenant_id: p.tenant_id, branch_id: p.branch_id, date: dateOf(p.paid_on), source_type: 'SALE_PAYMENT', source_id: p.id, memo: `${p.kind} ${p.mode} on sale ${p.sale_id}`,
    idempotency_key: `SPAY:${p.id}`, user_id: p.user_id, transaction,
    lines: into ? [{ key: pay, debit: p.amount }, { key: 'RECEIVABLE', credit: p.amount, ...party }] : [{ key: 'RECEIVABLE', debit: p.amount, ...party }, { key: pay, credit: p.amount }],
  });
}

async function onAdvance(e, transaction) {
  if (String(e.idempotency_key).startsWith('SALE:')) return; // the APPLIED line of a sale entry
  const party = { party_type: 'CUSTOMER', party_id: e.customer_id };
  const pay = payKey(e.mode);
  const amt = Math.abs(Number(e.amount));
  let lines = null;
  if (e.entry_type === 'RECEIVED' || e.entry_type === 'RETURN_CREDIT') lines = [{ key: pay, debit: amt }, { key: 'CUSTOMER_ADVANCE', credit: amt, ...party }];
  else if (e.entry_type === 'REFUNDED') lines = [{ key: 'CUSTOMER_ADVANCE', debit: amt, ...party }, { key: pay, credit: amt }];
  else if (e.entry_type === 'APPLIED_REVERSAL') lines = [{ key: 'RECEIVABLE', debit: amt, ...party }, { key: 'CUSTOMER_ADVANCE', credit: amt, ...party }];
  if (!lines) return;
  await postJournal({
    tenant_id: e.tenant_id, branch_id: e.branch_id, date: dateOf(e.entry_date), source_type: 'CUSTOMER_ADVANCE', source_id: e.id, memo: `Advance ${e.entry_type}`,
    idempotency_key: `ADV:${e.id}`, user_id: e.user_id, transaction, lines,
  });
}

async function onSupplierEntry(e, transaction) {
  const party = { party_type: 'SUPPLIER', party_id: e.supplier_id };
  const amt = Math.abs(Number(e.money_amount));
  const base = { tenant_id: e.tenant_id, branch_id: e.branch_id, date: dateOf(e.entry_date), source_type: 'SUPPLIER_ENTRY', source_id: e.id, memo: e.reason || e.entry_type, idempotency_key: `SLE:${e.id}`, user_id: e.user_id, transaction };
  const settings = await getSettings(e.tenant_id, transaction);
  if (e.entry_type === 'PURCHASE') {
    const p = await db.Purchase.findByPk(e.doc_id, { transaction });
    const tax = p ? Math.max(0, cents(p.total_amount) - cents(p.subtotal_amount)) : 0;
    const claim = settings.claim_input_gst && tax > 0;
    return postJournal({ ...base, lines: [{ key: 'PURCHASES', debit: claim ? money(cents(amt) - tax) : amt }, { key: 'INPUT_GST', debit: claim ? money(tax) : 0 }, { key: 'PAYABLE_SUPPLIER', credit: amt, ...party }] });
  }
  if (e.entry_type === 'PURCHASE_RETURN') {
    const pr = await db.PurchaseReturn.findByPk(e.doc_id, { transaction });
    const p = pr ? await db.Purchase.findByPk(pr.purchase_id, { transaction }) : null;
    const taxRatio = p && cents(p.total_amount) > 0 ? (cents(p.total_amount) - cents(p.subtotal_amount)) / cents(p.total_amount) : 0;
    const tax = settings.claim_input_gst ? Math.round(cents(amt) * taxRatio) : 0;
    return postJournal({ ...base, lines: [{ key: 'PAYABLE_SUPPLIER', debit: amt, ...party }, { key: 'PURCHASE_RETURNS', credit: money(cents(amt) - tax) }, { key: 'INPUT_GST', credit: money(tax) }] });
  }
  if (e.entry_type === 'PAYMENT' || e.entry_type === 'ADVANCE') {
    return postJournal({ ...base, lines: [{ key: 'PAYABLE_SUPPLIER', debit: amt, ...party }, { key: payKey(e.payment_mode), credit: amt }] });
  }
  if (e.entry_type === 'CREDIT_NOTE' || e.entry_type === 'DEBIT_NOTE') {
    const expense = e.doc_type === 'REFINING_RECEIPT' ? 'REFINING' : 'SUPPLIER_ADJ';
    return e.entry_type === 'CREDIT_NOTE'
      ? postJournal({ ...base, lines: [{ key: expense, debit: amt }, { key: 'PAYABLE_SUPPLIER', credit: amt, ...party }] })
      : postJournal({ ...base, lines: [{ key: 'PAYABLE_SUPPLIER', debit: amt, ...party }, { key: expense, credit: amt }] });
  }
  return null;
}

async function onKarigarEntry(e, transaction) {
  const amt = Math.abs(Number(e.money_amount));
  if (!(amt > 0)) return null; // metal-only entry: no money moves
  const party = { party_type: 'KARIGAR', party_id: e.karigar_id };
  const base = { tenant_id: e.tenant_id, branch_id: e.branch_id, date: dateOf(e.entry_date), source_type: 'KARIGAR_ENTRY', source_id: e.id, memo: e.reason || e.entry_type, idempotency_key: `KLE:${e.id}`, user_id: e.user_id, transaction };
  if (e.entry_type === 'LABOUR') return postJournal({ ...base, lines: [{ key: 'LABOUR', debit: amt }, { key: 'PAYABLE_KARIGAR', credit: amt, ...party }] });
  if (e.entry_type === 'PAYMENT' || e.entry_type === 'ADVANCE') return postJournal({ ...base, lines: [{ key: 'PAYABLE_KARIGAR', debit: amt, ...party }, { key: payKey(e.payment_mode), credit: amt }] });
  if (e.entry_type === 'RECOVERY') return postJournal({ ...base, lines: [{ key: 'PAYABLE_KARIGAR', debit: amt, ...party }, { key: 'LABOUR', credit: amt }] });
  if (e.entry_type === 'ADJUSTMENT') {
    return Number(e.money_amount) > 0
      ? postJournal({ ...base, lines: [{ key: 'LABOUR', debit: amt }, { key: 'PAYABLE_KARIGAR', credit: amt, ...party }] })
      : postJournal({ ...base, lines: [{ key: 'PAYABLE_KARIGAR', debit: amt, ...party }, { key: 'LABOUR', credit: amt }] });
  }
  return null;
}

async function onSaleReturn(cn, transaction) {
  const sale = await db.Sale.findByPk(cn.sale_id, { transaction });
  const party = sale?.customer_id ? { party_type: 'CUSTOMER', party_id: sale.customer_id } : {};
  const credit = cents(cn.credit_amount); const gst = cents(cn.gst_amount);
  await postJournal({
    tenant_id: cn.tenant_id, branch_id: cn.branch_id, source_type: 'SALE_RETURN', source_id: cn.id, memo: `Credit note ${cn.credit_note_number}`,
    idempotency_key: `SRET:${cn.id}`, user_id: cn.created_by, transaction,
    lines: [
      { key: 'SALES_RETURNS', debit: money(credit - gst) },
      ...gstLines(cn.toJSON(), 'debit'),
      { key: 'RECEIVABLE', credit: money(credit), ...party },
    ],
  });
}

async function onOldGold(p, transaction) {
  const party = p.customer_id ? { party_type: 'CUSTOMER', party_id: p.customer_id } : {};
  const final = Number(p.final_amount); const paid = Number(p.paid_amount);
  const lines = [{ key: 'OLD_GOLD_PURCHASES', debit: final }];
  if (p.kind === 'EXCHANGE') lines.push({ key: 'EXCHANGE_CREDIT', credit: final, ...party });
  else { lines.push({ key: payKey(p.payment_mode), credit: paid }); lines.push({ key: 'OTHER_PAYABLE', credit: money(cents(final) - cents(paid)), ...party }); }
  await postJournal({
    tenant_id: p.tenant_id, branch_id: p.branch_id, date: dateOf(p.purchase_date), source_type: 'OLD_GOLD', source_id: p.id, memo: `Old gold ${p.voucher_number} (${p.kind})`,
    idempotency_key: `OG:${p.id}`, user_id: p.created_by, transaction, lines,
  });
}

// Called once at startup (app.js). Hooks run inside the creating transaction (options.transaction).
export function registerAccountingHooks() {
  const wrap = (fn) => async (record, options) => { await fn(record, options?.transaction); };
  db.SalePayment.afterCreate(wrap(onSalePayment));
  db.CustomerAdvanceEntry.afterCreate(wrap(onAdvance));
  db.SupplierLedgerEntry.afterCreate(wrap(onSupplierEntry));
  db.KarigarLedgerEntry.afterCreate(wrap(onKarigarEntry));
  db.SaleReturn.afterCreate(wrap(onSaleReturn));
  db.OldGoldPurchase.afterCreate(wrap(onOldGold));
}

// ---------------------------------------------------------------- balances (used by reports)
export async function balancesByAccount({ tenant_id, from = null, to = null, transaction }) {
  const { JournalLine, JournalEntry, Account } = db;
  const entries = await JournalEntry.findAll({ where: { tenant_id }, attributes: ['id', 'entry_date'], transaction, raw: true });
  const inRange = (d) => (!from || d >= from) && (!to || d <= to);
  const ids = new Set(entries.filter((e) => inRange(String(e.entry_date).slice(0, 10))).map((e) => e.id));
  const lines = await JournalLine.findAll({ where: { tenant_id }, transaction, raw: true });
  const sums = new Map();
  lines.forEach((l) => {
    if (!ids.has(l.entry_id)) return;
    const s = sums.get(l.account_id) || { debit: 0, credit: 0 };
    s.debit += cents(l.debit); s.credit += cents(l.credit); sums.set(l.account_id, s);
  });
  const accounts = await Account.findAll({ where: { tenant_id }, order: [['code', 'ASC']], transaction });
  return accounts.map((a) => {
    const s = sums.get(a.id) || { debit: 0, credit: 0 };
    return { account: a, debit: money(s.debit), credit: money(s.credit), balance: money(a.debit_normal ? s.debit - s.credit : s.credit - s.debit) };
  });
}
