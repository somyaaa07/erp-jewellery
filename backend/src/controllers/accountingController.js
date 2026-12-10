// controllers/accountingController.js - chart of accounts, journals, books and financial / stock reports.
// Every figure here is DERIVED from posted journal lines or ledger rows; nothing is a stored editable total.
import crypto from 'crypto';
import { Op } from 'sequelize';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import {
  ensureChart, getSettings, postJournal, reverseEntry, balancesByAccount,
} from '../utils/accounting.js';
import { ACCOUNT_TYPES } from '../models/account.js';
import { bucketRows } from '../utils/metalLedger.js';
import { sumWeights } from '../utils/decimal.js';

const {
  sequelize, Account, JournalEntry, JournalLine, Customer, Supplier, Karigar, AuditLog, Item, BulkItem, ProductMaster, Category, Location,
  SupplierLedgerEntry, KarigarLedgerEntry, Sale, CustomerAdvanceEntry, OldGoldPurchase, OldGoldCreditUse, StockMovement,
} = db;
const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (c) => c / 100;
const date = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new AppError(`${label} must be YYYY-MM-DD`, 400);
  return String(v);
};
const tenantOf = (req) => req.scope.tenant_id;

// ------------------------------------------------------------------ chart + settings
export const listAccounts = async (req, res, next) => {
  try {
    await ensureChart(tenantOf(req));
    const rows = await balancesByAccount({ tenant_id: tenantOf(req), to: date(req.query.as_of, 'as_of') });
    res.json(rows.map((r) => ({ ...r.account.toJSON(), debit: r.debit, credit: r.credit, balance: r.balance })));
  } catch (err) { next(err); }
};

export const createAccount = async (req, res, next) => {
  try {
    const { code, name, type } = req.body;
    if (!code || !String(code).trim() || !name || !String(name).trim()) throw new AppError('code and name are required', 400);
    if (!ACCOUNT_TYPES.includes(type)) throw new AppError(`type must be one of ${ACCOUNT_TYPES.join(', ')}`, 400);
    await ensureChart(tenantOf(req));
    if (await Account.findOne({ where: { tenant_id: tenantOf(req), code: String(code).trim() } })) throw new AppError(`Account code ${code} is already used`, 409);
    const debit_normal = req.body.debit_normal !== undefined ? !!req.body.debit_normal : ['ASSET', 'EXPENSE'].includes(type);
    res.status(201).json(await Account.create({ tenant_id: tenantOf(req), code: String(code).trim(), name: String(name).trim(), type, debit_normal }, { userId: req.user.id }));
  } catch (err) { next(err); }
};

// Only the name and active flag can change; type and the system key are what the posting rules rely on.
export const updateAccount = async (req, res, next) => {
  try {
    const a = await Account.findOne({ where: { id: req.params.id, tenant_id: tenantOf(req) } });
    if (!a) throw new AppError('Account not found', 404);
    if (req.body.name !== undefined) { if (!String(req.body.name).trim()) throw new AppError('name cannot be empty', 400); a.name = String(req.body.name).trim(); }
    if (req.body.is_active !== undefined) {
      if (req.body.is_active === false && a.system_key) throw new AppError('A system account that posting rules use cannot be deactivated', 409);
      a.is_active = !!req.body.is_active;
    }
    await a.save({ userId: req.user.id });
    res.json(a);
  } catch (err) { next(err); }
};

export const getSettingsRoute = async (req, res, next) => {
  try { res.json(await getSettings(tenantOf(req))); } catch (err) { next(err); }
};

export const updateSettings = async (req, res, next) => {
  try {
    const s = await getSettings(tenantOf(req));
    if (req.body.claim_input_gst !== undefined) s.claim_input_gst = !!req.body.claim_input_gst;
    if (req.body.lock_date !== undefined) s.lock_date = date(req.body.lock_date, 'lock_date');
    await s.save({ userId: req.user.id });
    res.json(s);
  } catch (err) { next(err); }
};

// ------------------------------------------------------------------ journals
async function present(entry) {
  const lines = await JournalLine.findAll({ where: { entry_id: entry.id }, order: [['id', 'ASC']] });
  const accts = await Account.findAll({ where: { id: [...new Set(lines.map((l) => l.account_id))] } });
  const byId = new Map(accts.map((a) => [a.id, a]));
  const reversedBy = await JournalEntry.findOne({ where: { tenant_id: entry.tenant_id, reverses_id: entry.id } });
  return {
    ...entry.toJSON(), reversed_by: reversedBy ? reversedBy.entry_number : null,
    lines: lines.map((l) => ({ ...l.toJSON(), account_code: byId.get(l.account_id)?.code, account_name: byId.get(l.account_id)?.name })),
  };
}

export const listJournals = async (req, res, next) => {
  try {
    const where = { tenant_id: tenantOf(req) };
    const from = date(req.query.from, 'from'); const to = date(req.query.to, 'to');
    if (from || to) where.entry_date = { ...(from ? { [Op.gte]: from } : {}), ...(to ? { [Op.lte]: to } : {}) };
    if (req.query.source_type) where.source_type = req.query.source_type;
    if (req.query.source_id) where.source_id = req.query.source_id;
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const rows = await JournalEntry.findAll({ where, order: [['entry_date', 'DESC'], ['id', 'DESC']], limit });
    const totals = await JournalLine.findAll({ where: { entry_id: rows.map((r) => r.id) }, raw: true });
    res.json(rows.map((r) => ({ ...r.toJSON(), amount: money(totals.filter((l) => l.entry_id === r.id).reduce((a, l) => a + cents(l.debit), 0)) })));
  } catch (err) { next(err); }
};

export const getJournal = async (req, res, next) => {
  try {
    const e = await JournalEntry.findOne({ where: { id: req.params.id, tenant_id: tenantOf(req) } });
    if (!e) throw new AppError('Journal entry not found', 404);
    res.json(await present(e));
  } catch (err) { next(err); }
};

// Manual journal (opening balances, period-end stock adjustment, corrections). Admin only (ACCOUNTING_EDIT).
export const postManual = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const d = date(req.body.date, 'date');
    if (!d) throw new AppError('date is required', 400);
    if (!Array.isArray(req.body.lines) || req.body.lines.length < 2) throw new AppError('A journal needs at least two lines', 400);
    if (!req.body.memo || !String(req.body.memo).trim()) throw new AppError('A memo explaining the entry is required', 400);
    const { entry, replayed } = await postJournal({
      tenant_id: tenantOf(req), branch_id: req.scope.branch_id || req.body.branch_id || null, date: d, source_type: 'MANUAL', memo: String(req.body.memo).trim(),
      idempotency_key: req.body.request_id ? `REQ:${String(req.body.request_id).slice(0, 100)}` : `MAN:${crypto.randomUUID()}`, user_id: req.user.id, transaction: t,
      lines: req.body.lines.map((l) => ({ account_id: l.account_id, debit: l.debit, credit: l.credit, party_type: l.party_type, party_id: l.party_id, narration: l.narration })),
    });
    if (!entry) throw new AppError('Every line is zero', 400);
    await t.commit();
    res.status(replayed ? 200 : 201).json({ ...(await present(entry)), replayed });
  } catch (err) { await t.rollback(); next(err); }
};

export const reverseJournal = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to reverse an entry', 400);
    const { entry, replayed } = await reverseEntry({
      tenant_id: tenantOf(req), entry_id: req.params.id, reason: String(req.body.reason).trim(), date: date(req.body.date, 'date'), user_id: req.user.id, transaction: t,
    });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ ...(await present(entry)), replayed });
  } catch (err) { await t.rollback(); next(err); }
};

// ------------------------------------------------------------------ trial balance, ledgers, books
export const trialBalance = async (req, res, next) => {
  try {
    await ensureChart(tenantOf(req));
    const from = date(req.query.from, 'from'); const to = date(req.query.as_of || req.query.to, 'as_of');
    const rows = await balancesByAccount({ tenant_id: tenantOf(req), from, to });
    const shown = rows.filter((r) => r.debit !== 0 || r.credit !== 0);
    const debit = money(shown.reduce((a, r) => a + cents(r.debit), 0)); const credit = money(shown.reduce((a, r) => a + cents(r.credit), 0));
    res.json({
      from, as_of: to, balanced: cents(debit) === cents(credit), total_debit: debit, total_credit: credit,
      rows: shown.map((r) => ({ account_id: r.account.id, code: r.account.code, name: r.account.name, type: r.account.type, debit: r.debit, credit: r.credit, balance: r.balance })),
    });
  } catch (err) { next(err); }
};

async function ledgerFor(account, from, to) {
  const lines = await JournalLine.findAll({ where: { tenant_id: account.tenant_id, account_id: account.id }, raw: true });
  const entries = await JournalEntry.findAll({ where: { id: [...new Set(lines.map((l) => l.entry_id))] }, raw: true });
  const eById = new Map(entries.map((e) => [e.id, e]));
  const sorted = lines.map((l) => ({ ...l, e: eById.get(l.entry_id) })).sort((x, y) => (String(x.e.entry_date) + String(x.entry_id).padStart(9, '0')).localeCompare(String(y.e.entry_date) + String(y.entry_id).padStart(9, '0')) || x.id - y.id);
  const sign = account.debit_normal ? 1 : -1;
  let run = 0; let opening = 0; const out = [];
  sorted.forEach((l) => {
    const d = String(l.e.entry_date).slice(0, 10);
    const delta = sign * (cents(l.debit) - cents(l.credit));
    run += delta;
    if (from && d < from) { opening = run; return; }
    if (to && d > to) return;
    out.push({ date: d, entry_number: l.e.entry_number, source_type: l.e.source_type, source_id: l.e.source_id, memo: l.e.memo, debit: Number(l.debit), credit: Number(l.credit), party_type: l.party_type, party_id: l.party_id, running_balance: money(run) });
  });
  return { account: { id: account.id, code: account.code, name: account.name, type: account.type }, opening_balance: money(opening), closing_balance: money(run), lines: out };
}

export const accountLedger = async (req, res, next) => {
  try {
    const a = await Account.findOne({ where: { id: req.params.id, tenant_id: tenantOf(req) } });
    if (!a) throw new AppError('Account not found', 404);
    res.json(await ledgerFor(a, date(req.query.from, 'from'), date(req.query.to, 'to')));
  } catch (err) { next(err); }
};

// Cash book / bank book: the ledger of the CASH or BANK system account.
export const book = async (req, res, next) => {
  try {
    const key = req.params.kind === 'cash' ? 'CASH' : req.params.kind === 'bank' ? 'BANK' : null;
    if (!key) throw new AppError('book must be cash or bank', 400);
    await ensureChart(tenantOf(req));
    const a = await Account.findOne({ where: { tenant_id: tenantOf(req), system_key: key } });
    res.json(await ledgerFor(a, date(req.query.from, 'from'), date(req.query.to, 'to')));
  } catch (err) { next(err); }
};

const PARTY = {
  CUSTOMER: { model: () => Customer, sign: 1 }, // net receivable: debit - credit
  SUPPLIER: { model: () => Supplier, sign: -1 }, // net payable: credit - debit
  KARIGAR: { model: () => Karigar, sign: -1 },
};

export const partyLedger = async (req, res, next) => {
  try {
    const cfg = PARTY[req.query.party_type];
    if (!cfg) throw new AppError('party_type must be CUSTOMER, SUPPLIER or KARIGAR', 400);
    const party = await cfg.model().findOne({ where: { id: req.query.party_id, tenant_id: tenantOf(req) } });
    if (!party) throw new AppError('Party not found', 404);
    const from = date(req.query.from, 'from'); const to = date(req.query.to, 'to');
    const lines = await JournalLine.findAll({ where: { tenant_id: tenantOf(req), party_type: req.query.party_type, party_id: party.id }, raw: true });
    const entries = await JournalEntry.findAll({ where: { id: [...new Set(lines.map((l) => l.entry_id))] }, raw: true });
    const eById = new Map(entries.map((e) => [e.id, e]));
    const accts = new Map((await Account.findAll({ where: { tenant_id: tenantOf(req) } })).map((a) => [a.id, a]));
    const sorted = lines.map((l) => ({ ...l, e: eById.get(l.entry_id) })).sort((x, y) => (String(x.e.entry_date) + String(x.entry_id).padStart(9, '0')).localeCompare(String(y.e.entry_date) + String(y.entry_id).padStart(9, '0')) || x.id - y.id);
    let run = 0; let opening = 0; const out = [];
    sorted.forEach((l) => {
      const d = String(l.e.entry_date).slice(0, 10);
      run += cfg.sign * (cents(l.debit) - cents(l.credit));
      if (from && d < from) { opening = run; return; }
      if (to && d > to) return;
      out.push({ date: d, entry_number: l.e.entry_number, memo: l.e.memo, account: accts.get(l.account_id)?.name, debit: Number(l.debit), credit: Number(l.credit), running_balance: money(run) });
    });
    res.json({
      party: { type: req.query.party_type, id: party.id, name: party.name }, meaning: cfg.sign === 1 ? 'positive = the party owes the shop (net of advances)' : 'positive = the shop owes the party',
      opening_balance: money(opening), closing_balance: money(run), lines: out,
    });
  } catch (err) { next(err); }
};

// Who owes us / whom we owe, from the journal (party-tagged lines).
export const outstanding = async (req, res, next) => {
  try {
    const lines = await JournalLine.findAll({ where: { tenant_id: tenantOf(req), party_type: { [Op.ne]: null } }, raw: true });
    const result = { receivables: [], payables_suppliers: [], payables_karigars: [] };
    for (const [type, cfg] of Object.entries(PARTY)) {
      const sums = new Map();
      lines.filter((l) => l.party_type === type).forEach((l) => sums.set(l.party_id, (sums.get(l.party_id) || 0) + cfg.sign * (cents(l.debit) - cents(l.credit))));
      const ids = [...sums.keys()].filter((id) => sums.get(id) !== 0);
      const names = new Map((await cfg.model().findAll({ where: { id: ids, tenant_id: tenantOf(req) }, attributes: ['id', 'name'] })).map((p) => [p.id, p.name]));
      const rows = ids.map((id) => ({ party_id: id, name: names.get(id) || `#${id}`, balance: money(sums.get(id)) })).sort((x, y) => Math.abs(y.balance) - Math.abs(x.balance));
      if (type === 'CUSTOMER') result.receivables = rows; else if (type === 'SUPPLIER') result.payables_suppliers = rows; else result.payables_karigars = rows;
    }
    const sum = (rows) => money(rows.reduce((a, r) => a + cents(r.balance), 0));
    res.json({ ...result, totals: { receivable: sum(result.receivables), payable_suppliers: sum(result.payables_suppliers), payable_karigars: sum(result.payables_karigars) } });
  } catch (err) { next(err); }
};

// ------------------------------------------------------------------ GST, P&L, balance sheet
export const gstSummary = async (req, res, next) => {
  try {
    await ensureChart(tenantOf(req));
    const rows = await balancesByAccount({ tenant_id: tenantOf(req), from: date(req.query.from, 'from'), to: date(req.query.to, 'to') });
    const by = (key) => rows.find((r) => r.account.system_key === key);
    const out = (k) => by(k).balance; // credit-normal: collected less returned
    const outputTotal = money(['OUTPUT_GST', 'OUTPUT_CGST', 'OUTPUT_SGST', 'OUTPUT_IGST'].reduce((a, k) => a + cents(out(k)), 0));
    const input = by('INPUT_GST').balance;
    res.json({
      from: req.query.from || null, to: req.query.to || null,
      taxable_sales: money(cents(by('SALES').balance) - cents(by('SALES_RETURNS').balance)),
      output_gst: { cgst: out('OUTPUT_CGST'), sgst: out('OUTPUT_SGST'), igst: out('OUTPUT_IGST'), combined_unsplit: out('OUTPUT_GST'), total: outputTotal },
      input_gst: input, net_payable: money(cents(outputTotal) - cents(input)),
      note: 'Output GST is net of credit notes. Input GST only appears if the shop chose to claim it in accounting settings. This is a book summary, not a GST return.',
    });
  } catch (err) { next(err); }
};

export const profitAndLoss = async (req, res, next) => {
  try {
    await ensureChart(tenantOf(req));
    const rows = await balancesByAccount({ tenant_id: tenantOf(req), from: date(req.query.from, 'from'), to: date(req.query.to, 'to') });
    const pick = (type) => rows.filter((r) => r.account.type === type && (r.debit !== 0 || r.credit !== 0)).map((r) => ({ code: r.account.code, name: r.account.name, amount: r.balance }));
    const sumOf = (type, sign) => money(rows.filter((r) => r.account.type === type).reduce((a, r) => a + sign * (cents(r.credit) - cents(r.debit)), 0));
    const income = sumOf('INCOME', 1); const expense = sumOf('EXPENSE', -1);
    res.json({
      from: req.query.from || null, to: req.query.to || null, income: pick('INCOME'), expenses: pick('EXPENSE'), total_income: income, total_expenses: expense, net_profit: money(cents(income) - cents(expense)),
      note: 'Periodic inventory method: purchases are expensed when bought and there is no opening/closing stock adjustment in this figure. Post a stock-adjustment journal (see stock valuation report) to reach gross profit.',
    });
  } catch (err) { next(err); }
};

export const balanceSheet = async (req, res, next) => {
  try {
    await ensureChart(tenantOf(req));
    const rows = await balancesByAccount({ tenant_id: tenantOf(req), to: date(req.query.as_of, 'as_of') });
    const group = (type) => rows.filter((r) => r.account.type === type && (r.debit !== 0 || r.credit !== 0)).map((r) => ({ code: r.account.code, name: r.account.name, amount: r.balance }));
    const sum = (type) => money(rows.filter((r) => r.account.type === type).reduce((a, r) => a + cents(r.balance), 0));
    // INCOME / EXPENSE: recompute from raw debits and credits, because contra accounts (sales returns) carry a debit-normal balance.
    const rawIncome = money(rows.filter((r) => r.account.type === 'INCOME').reduce((a, r) => a + cents(r.credit) - cents(r.debit), 0));
    const rawExpense = money(rows.filter((r) => r.account.type === 'EXPENSE').reduce((a, r) => a + cents(r.debit) - cents(r.credit), 0));
    const current = money(cents(rawIncome) - cents(rawExpense));
    const assets = sum('ASSET'); const liabilities = sum('LIABILITY'); const equity = sum('EQUITY');
    res.json({
      as_of: req.query.as_of || null, assets: group('ASSET'), liabilities: group('LIABILITY'), equity: group('EQUITY'),
      total_assets: assets, total_liabilities: liabilities, total_equity: equity, current_period_earnings: current,
      balanced: cents(assets) === cents(liabilities) + cents(equity) + cents(current),
    });
  } catch (err) { next(err); }
};

// ------------------------------------------------------------------ reconciliation (books vs sub-ledgers)
export const reconciliation = async (req, res, next) => {
  try {
    const tenant_id = tenantOf(req);
    await ensureChart(tenant_id);
    const rows = await balancesByAccount({ tenant_id });
    const gl = (key) => rows.find((r) => r.account.system_key === key).balance;
    const journaled = new Set((await JournalEntry.findAll({ where: { tenant_id }, attributes: ['idempotency_key'], raw: true })).map((e) => e.idempotency_key));
    const tb = rows.reduce((a, r) => [a[0] + cents(r.debit), a[1] + cents(r.credit)], [0, 0]);

    const check = (name, glValue, sub, unposted) => ({
      name, gl: glValue, subledger: money(sub), difference: money(cents(glValue) - sub), ok: cents(glValue) === sub, unposted_records: unposted.count, unposted_amount: money(unposted.cents),
    });

    // suppliers: ledger entries that post money
    const supTypes = ['PURCHASE', 'PAYMENT', 'ADVANCE', 'PURCHASE_RETURN', 'CREDIT_NOTE', 'DEBIT_NOTE'];
    const se = await SupplierLedgerEntry.findAll({ where: { tenant_id, entry_type: supTypes }, raw: true });
    const sePosted = se.filter((e) => journaled.has(`SLE:${e.id}`)); const seLegacy = se.filter((e) => !journaled.has(`SLE:${e.id}`));
    const ke = (await KarigarLedgerEntry.findAll({ where: { tenant_id }, raw: true })).filter((e) => cents(e.money_amount) !== 0);
    const kePosted = ke.filter((e) => journaled.has(`KLE:${e.id}`)); const keLegacy = ke.filter((e) => !journaled.has(`KLE:${e.id}`));
    const sales = await Sale.findAll({ where: { tenant_id, status: { [Op.in]: ['CONFIRMED', 'CANCELLED'] } } });
    const salesPosted = sales.filter((s) => journaled.has(`SALE:${s.id}`) && s.status === 'CONFIRMED');
    const salesLegacy = sales.filter((s) => !journaled.has(`SALE:${s.id}`));
    const recv = salesPosted.reduce((a, s) => a + cents(s.total_amount) - cents(s.returned_amount) - cents(s.paid_amount) - cents(s.advance_applied) - cents(s.exchange_applied), 0);
    const adv = (await CustomerAdvanceEntry.findAll({ where: { tenant_id }, raw: true })).reduce((a, e) => a + cents(e.amount), 0);
    const og = (await OldGoldPurchase.findAll({ where: { tenant_id, kind: 'EXCHANGE', status: 'POSTED' } }));
    const uses = await OldGoldCreditUse.findAll({ where: { tenant_id, reference_type: 'SALE', purchase_id: og.map((p) => p.id) }, raw: true });
    const exch = og.reduce((a, p) => a + cents(p.final_amount), 0) - uses.reduce((a, u) => a + cents(u.amount), 0);

    const checks = [
      check('Supplier payables', gl('PAYABLE_SUPPLIER'), sePosted.reduce((a, e) => a + cents(e.money_amount), 0), { count: seLegacy.length, cents: seLegacy.reduce((a, e) => a + cents(e.money_amount), 0) }),
      check('Karigar payables', gl('PAYABLE_KARIGAR'), kePosted.reduce((a, e) => a + cents(e.money_amount), 0), { count: keLegacy.length, cents: keLegacy.reduce((a, e) => a + cents(e.money_amount), 0) }),
      check('Customer receivables', gl('RECEIVABLE'), recv, { count: salesLegacy.length, cents: salesLegacy.reduce((a, s) => a + cents(s.total_amount), 0) }),
      check('Customer advances', gl('CUSTOMER_ADVANCE'), adv, { count: 0, cents: 0 }),
      check('Exchange credit held', gl('EXCHANGE_CREDIT'), exch, { count: 0, cents: 0 }),
    ];
    res.json({
      trial_balance_balanced: tb[0] === tb[1], total_debit: money(tb[0]), total_credit: money(tb[1]), checks, ok: tb[0] === tb[1] && checks.every((c) => c.ok),
      note: 'Records created before the books were switched on are not in the journal ("unposted"). Enter their opening balances with a manual journal; after that the figures agree.',
    });
  } catch (err) { next(err); }
};

// ------------------------------------------------------------------ audit trail
export const auditLog = async (req, res, next) => {
  try {
    const where = { tenant_id: tenantOf(req) };
    if (req.query.table_name) where.table_name = req.query.table_name;
    if (req.query.record_id) where.record_id = req.query.record_id;
    if (req.query.operator_id) where.operator_id = req.query.operator_id;
    const from = date(req.query.from, 'from'); const to = date(req.query.to, 'to');
    if (from || to) where.created_at = { ...(from ? { [Op.gte]: new Date(`${from}T00:00:00`) } : {}), ...(to ? { [Op.lte]: new Date(`${to}T23:59:59`) } : {}) };
    res.json(await AuditLog.findAll({ where, order: [['id', 'DESC']], limit: Math.min(Number(req.query.limit) || 100, 500) }));
  } catch (err) { next(err); }
};

// ------------------------------------------------------------------ stock reports
// Finished jewellery: pieces / gross / net by design, category and location (bulk lots and tagged pieces together).
export const stockItems = async (req, res, next) => {
  try {
    const where = { tenant_id: tenantOf(req), status: 'IN_STOCK' };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id; else if (req.query.branch_id) where.branch_id = req.query.branch_id;
    const items = await Item.findAll({ where, include: [{ model: ProductMaster, include: [Category] }, BulkItem] });
    const locs = new Map((await Location.findAll({ where: { tenant_id: tenantOf(req) }, attributes: ['id', 'name'] })).map((l) => [l.id, l.name]));
    const rows = items.map((i) => {
      const b = i.BulkItem;
      const pieces = i.mode === 'BULK' ? Number(b?.total_pieces || 0) + Number(b?.tray_pieces || 0) : 1;
      const gross = i.mode === 'BULK' ? sumWeights([b?.total_gross_weight || 0, b?.tray_gross_weight || 0]) : null;
      return {
        item_id: i.id, mode: i.mode, design_code: i.ProductMaster?.design_code, design: i.ProductMaster?.product_name, category: i.ProductMaster?.Category?.name || null,
        metal_type: i.ProductMaster?.metal_type, location: locs.get(i.location_id) || null, pieces, gross_weight: gross,
        net_weight: i.mode === 'BULK' ? sumWeights([b?.total_net_weight || 0, b?.tray_net_weight || 0]) : null, huid_code: i.huid_code || null,
      };
    }).filter((r) => r.pieces > 0);
    const byKey = (k) => Object.values(rows.reduce((acc, r) => {
      const key = r[k] || '(none)'; acc[key] = acc[key] || { key, pieces: 0, gross: [], net: [] };
      acc[key].pieces += r.pieces; acc[key].gross.push(r.gross_weight || 0); acc[key].net.push(r.net_weight || 0); return acc;
    }, {})).map((g) => ({ key: g.key, pieces: g.pieces, gross_weight: sumWeights(g.gross), net_weight: sumWeights(g.net) }));
    res.json({ rows, by_category: byKey('category'), by_location: byKey('location'), by_metal: byKey('metal_type'), total_pieces: rows.reduce((a, r) => a + r.pieces, 0) });
  } catch (err) { next(err); }
};

// Raw-metal valuation at COST from the metal ledger (weight, fine, cost per state / location). Finished pieces carry no cost, so
// they are reported in weight only; a period-end stock figure for the books is entered by the accountant (manual journal).
export const stockValuation = async (req, res, next) => {
  try {
    const branch_id = req.scope.branch_id || req.query.branch_id || null;
    const rows = await bucketRows({ tenant_id: tenantOf(req), branch_id });
    const group = (keyFn) => Object.values(rows.reduce((acc, r) => {
      const k = keyFn(r); acc[k] = acc[k] || { key: k, gross: [], fine: [], cost: 0 };
      acc[k].gross.push(r.gross); acc[k].fine.push(r.fine); acc[k].cost += Math.round(r.cost * 100); return acc;
    }, {})).map((g) => ({ key: g.key, gross_weight: sumWeights(g.gross), fine_weight: sumWeights(g.fine), cost_value: g.cost / 100 }));
    const total = rows.reduce((a, r) => a + Math.round(r.cost * 100), 0) / 100;
    res.json({ metal_at_cost: total, by_metal: group((r) => r.metal_type), by_purity: group((r) => `${r.metal_type} ${r.purity_code || 'unspecified'}`), by_state: group((r) => r.state), by_holder: group((r) => (r.holder_ref ? `${r.holder_type}:${r.holder_ref}` : r.holder_type)),
      note: 'Raw metal is valued at lot cost. Finished jewellery has no recorded cost, so it is not valued here.' });
  } catch (err) { next(err); }
};

// Finished-jewellery stock integrity: for every item, the balance stored on the item (wholesale + tray) must equal the sum of its
// StockMovement rows. A difference means some code path changed stock without writing the ledger. Reported, never auto-corrected.
export const stockIntegrity = async (req, res, next) => {
  try {
    const where = { tenant_id: tenantOf(req) };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id; else if (req.query.branch_id) where.branch_id = req.query.branch_id;
    const items = await Item.findAll({ where, include: [BulkItem, ProductMaster] });
    const moves = await StockMovement.findAll({ where: { tenant_id: tenantOf(req), item_id: items.map((i) => i.id) }, raw: true });
    const byItem = new Map();
    const itemBranch = new Map(items.map((i) => [i.id, i.branch_id]));
    moves.forEach((m) => {
      // Only the rows at the branch that holds the item now count: stock that moved between branches carries its history there.
      if (Number(m.branch_id) !== Number(itemBranch.get(m.item_id))) return;
      const cur = byItem.get(m.item_id) || { pieces: 0, gross: 0, n: 0 };
      cur.pieces += Number(m.quantity_change); cur.gross += Math.round(Number(m.weight_change) * 1000); cur.n += 1; byItem.set(m.item_id, cur);
    });
    const rows = items.map((i) => {
      const b = i.BulkItem;
      const inTransit = i.status === 'IN_TRANSIT'; // belongs to no branch while travelling
      const piecesNow = inTransit ? 0 : i.mode === 'BULK' ? Number(b?.total_pieces || 0) + Number(b?.tray_pieces || 0) : (i.status === 'IN_STOCK' || i.status === 'IN_REPAIR' || i.status === 'RESERVED' ? 1 : 0);
      const grossNow = i.mode === 'BULK' ? inTransit ? 0 : Math.round((Number(b?.total_gross_weight || 0) + Number(b?.tray_gross_weight || 0)) * 1000) : null;
      const led = byItem.get(i.id) || { pieces: 0, gross: 0, n: 0 };
      return {
        item_id: i.id, design_code: i.ProductMaster?.design_code, mode: i.mode, movements: led.n,
        pieces_on_item: piecesNow, pieces_in_ledger: led.pieces, gross_on_item: grossNow === null ? null : grossNow / 1000, gross_in_ledger: i.mode === 'BULK' ? led.gross / 1000 : null,
        ok: piecesNow === led.pieces && (grossNow === null || Math.abs(grossNow - led.gross) <= 1),
      };
    });
    const bad = rows.filter((r) => !r.ok);
    res.json({
      checked: rows.length, mismatches: bad, ok: bad.length === 0,
      note: 'Each mismatch is a stock change that has no ledger row (or an item created before ledger rows were written). Nothing is changed automatically.',
    });
  } catch (err) { next(err); }
};
