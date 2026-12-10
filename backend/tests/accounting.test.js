// Phase 8: double-entry books, auto-posting, period lock, manual journals, reports and reconciliation.
// Each test uses its own shop so account balances are exact. Test pricing: 10 g 22K ring = 77000 + 3% GST = 79310.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, seedPricing, stockBulk, db, client } from './helpers.js';

const RING = 79310;
before(startApp);
after(stopApp);

async function shop(label) {
  const s = await seedShop(label); await seedPricing(s);
  s.cust = await db.Customer.create({ tenant_id: s.tenant.id, name: `Cust ${label}`, phone: `9${String(Math.random()).slice(2, 11)}` });
  s.bal = async () => Object.fromEntries((await s.adminApi.get('/accounting/accounts')).body.map((a) => [a.system_key || a.code, a.balance]));
  s.line = (item, q = 1) => ({ item_id: item.id, source: 'WHOLESALE', quantity: q });
  s.sell = (extra) => s.adminApi.post('/sales', { branch_id: s.branch.id, ...extra });
  s.recon = async () => (await s.adminApi.get('/accounting/reconciliation')).body;
  return s;
}

test('chart of accounts is created on first use; every account has a type and a normal side', async () => {
  const s = await shop('C');
  const accts = (await s.adminApi.get('/accounting/accounts')).body;
  assert.ok(accts.length >= 20);
  for (const key of ['CASH', 'BANK', 'RECEIVABLE', 'PAYABLE_SUPPLIER', 'CUSTOMER_ADVANCE', 'SALES', 'OUTPUT_CGST', 'EXCHANGE_CREDIT']) assert.ok(accts.some((a) => a.system_key === key), key);
  assert.equal(accts.find((a) => a.system_key === 'SALES_RETURNS').debit_normal, true); // contra-income
  const dup = await s.adminApi.post('/accounting/accounts', { code: '1001', name: 'Dup', type: 'ASSET' });
  assert.equal(dup.status, 409);
  const custom = await s.adminApi.post('/accounting/accounts', { code: '6001', name: 'Shop Rent', type: 'EXPENSE' });
  assert.equal(custom.status, 201); assert.equal(custom.body.debit_normal, true);
  assert.equal((await s.adminApi.post('/accounting/accounts', { code: '6002', name: 'X', type: 'WRONG' })).status, 400);
  const sys = accts.find((a) => a.system_key === 'CASH');
  assert.equal((await s.adminApi.patch(`/accounting/accounts/${sys.id}`, { is_active: false })).status, 409); // posting rules depend on it
  assert.equal((await s.adminApi.patch(`/accounting/accounts/${sys.id}`, { name: 'Cash Drawer' })).body.name, 'Cash Drawer'); // renaming is safe
});

test('a cash sale posts ONE balanced entry: Dr Cash, Cr Sales (taxable less discount), Cr Output GST', async () => {
  const s = await shop('S1');
  const item = await stockBulk(s, null, 5, 50);
  const r = await s.sell({ items: [s.line(item, 2)], discount_amount: 1000 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const total = RING * 2 - 1000;
  const b = await s.bal();
  assert.equal(b.CASH, total); assert.equal(b.SALES, 154000 - 1000); assert.equal(b.OUTPUT_GST, 4620); assert.equal(b.RECEIVABLE, 0);
  const tb = (await s.adminApi.get('/accounting/trial-balance')).body;
  assert.equal(tb.balanced, true); assert.equal(tb.total_debit, total);
  const je = (await s.adminApi.get(`/accounting/journals?source_type=SALE&source_id=${r.body.id}`)).body;
  assert.equal(je.length, 1); assert.equal(je[0].amount, total);
});

test('GST split posts to CGST / SGST / IGST accounts; UPI and card go to the bank account, cash to cash', async () => {
  const s = await shop('S2');
  await db.Branch.update({ state_code: '27' }, { where: { id: s.branch.id } });
  const dl = await db.Customer.create({ tenant_id: s.tenant.id, name: 'DL', phone: '9555555551', state_code: '07' });
  const item = await stockBulk(s, null, 9, 90);
  await s.sell({ items: [s.line(item)], payments: [{ mode: 'CASH', amount: 30000 }, { mode: 'UPI', amount: RING - 30000 }] });
  let b = await s.bal();
  assert.equal(b.CASH, 30000); assert.equal(b.BANK, RING - 30000); assert.equal(b.OUTPUT_CGST, 1155); assert.equal(b.OUTPUT_SGST, 1155); assert.equal(b.OUTPUT_IGST, 0);
  await s.sell({ customer_id: dl.id, items: [s.line(item)], payments: [{ mode: 'CARD', amount: RING }] });
  b = await s.bal();
  assert.equal(b.OUTPUT_IGST, 2310); assert.equal(b.BANK, RING - 30000 + RING);
});

test('credit sale -> receivable with the customer as party; later payment clears it; customer + cash book agree', async () => {
  const s = await shop('S3');
  const item = await stockBulk(s, null, 5, 50);
  const sale = (await s.sell({ customer_id: s.cust.id, items: [s.line(item)], payments: [{ mode: 'CASH', amount: 10000 }] })).body;
  let b = await s.bal();
  assert.equal(b.RECEIVABLE, RING - 10000); assert.equal(b.CASH, 10000);
  assert.equal((await s.adminApi.get(`/accounting/outstanding`)).body.receivables[0].balance, RING - 10000);
  await s.adminApi.post(`/sales/${sale.id}/payments`, { mode: 'UPI', amount: RING - 10000 });
  b = await s.bal();
  assert.equal(b.RECEIVABLE, 0); assert.equal(b.BANK, RING - 10000);
  assert.equal((await s.adminApi.get('/accounting/outstanding')).body.receivables.length, 0);
  const led = (await s.adminApi.get(`/accounting/party-ledger?party_type=CUSTOMER&party_id=${s.cust.id}`)).body;
  assert.equal(led.closing_balance, 0); assert.equal(led.lines.at(-1).running_balance, 0);
  const cash = (await s.adminApi.get('/accounting/books/cash')).body;
  assert.equal(cash.closing_balance, 10000); assert.equal(cash.lines.length, 1);
  const bank = (await s.adminApi.get('/accounting/books/bank')).body;
  assert.equal(bank.closing_balance, RING - 10000);
  assert.equal((await s.adminApi.get('/accounting/books/bitcoin')).status, 400);
  // reversing the UPI receipt puts the receivable back
  const pays = (await s.adminApi.get(`/sales/${sale.id}/payments`)).body;
  await s.adminApi.post(`/sales/payments/${pays.find((p) => p.mode === 'UPI').id}/reverse`, { reason: 'Bounced' });
  assert.equal((await s.bal()).RECEIVABLE, RING - 10000);
  assert.equal((await s.recon()).ok, true);
});

test('advance: received into cash, applied against a bill, returned on cancellation; reconciliation stays clean', async () => {
  const s = await shop('A');
  const item = await stockBulk(s, null, 5, 50);
  await s.adminApi.post(`/customer-advances/${s.cust.id}`, { branch_id: s.branch.id, amount: 50000, mode: 'CASH' });
  let b = await s.bal();
  assert.equal(b.CASH, 50000); assert.equal(b.CUSTOMER_ADVANCE, 50000);
  const sale = (await s.sell({ customer_id: s.cust.id, items: [s.line(item)], advance_amount: 50000, payments: [{ mode: 'UPI', amount: RING - 50000 }] })).body;
  b = await s.bal();
  assert.equal(b.CUSTOMER_ADVANCE, 0); assert.equal(b.RECEIVABLE, 0); assert.equal(b.SALES, 77000);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
  await s.adminApi.post(`/sales/${sale.id}/cancel`, { reason: 'Changed mind', refund_mode: 'UPI' });
  b = await s.bal();
  assert.equal(b.CUSTOMER_ADVANCE, 50000); assert.equal(b.RECEIVABLE, 0); assert.equal(b.BANK, 0);
  assert.equal(b.SALES - b.SALES_RETURNS, 0);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
});

test('return + refund: Dr Sales Returns & Output GST, Cr Receivable; refund Dr Receivable, Cr Cash; discount shared', async () => {
  const s = await shop('R');
  const item = await stockBulk(s, null, 5, 50);
  const sale = (await s.sell({ customer_id: s.cust.id, items: [s.line(item, 2)], discount_amount: 2000, payments: [{ mode: 'CASH', amount: RING * 2 - 2000 }] })).body;
  const ret = await s.adminApi.post(`/sales/${sale.id}/returns`, { reason: 'Defect', items: [{ sale_item_id: sale.lines[0].sale_item_id, quantity: 1 }] });
  assert.equal(ret.status, 201);
  const credit = Number(ret.body.credit_note.credit_amount); // 79310 - 1000
  assert.equal(credit, RING - 1000);
  let b = await s.bal();
  assert.equal(b.SALES_RETURNS, credit - 2310); assert.equal(b.OUTPUT_GST, 4620 - 2310); assert.equal(b.RECEIVABLE, -credit);
  await s.adminApi.post(`/sales/${sale.id}/refunds`, { amount: credit, mode: 'CASH' });
  b = await s.bal();
  assert.equal(b.RECEIVABLE, 0); assert.equal(b.CASH, RING * 2 - 2000 - credit);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
  const bs = (await s.adminApi.get('/accounting/balance-sheet')).body;
  assert.equal(bs.balanced, true);
});

test('purchase books: tax is part of cost by default; with claim_input_gst it goes to Input GST; payment and return post too', async () => {
  const s = await shop('P');
  const sup = (await s.adminApi.post('/suppliers', { branch_id: s.branch.id, name: 'Bullion Co' })).body;
  const buy = () => s.adminApi.post('/purchases', { branch_id: s.branch.id, supplier_id: sup.id, purchase_date: new Date().toISOString().slice(0, 10), metal_type: 'GOLD', gross_weight: 100, tunch_percentage: 99.9, subtotal_amount: 700000, tax_amount: 21000 });
  const p1 = (await buy()).body;
  let b = await s.bal();
  assert.equal(b.PURCHASES, 721000); assert.equal(b.INPUT_GST, 0); assert.equal(b.PAYABLE_SUPPLIER, 721000);
  assert.equal((await s.adminApi.put('/accounting/settings', { claim_input_gst: true })).body.claim_input_gst, true);
  await buy();
  b = await s.bal();
  assert.equal(b.PURCHASES, 721000 + 700000); assert.equal(b.INPUT_GST, 21000); assert.equal(b.PAYABLE_SUPPLIER, 1442000);
  await s.adminApi.post(`/purchases/${p1.id}/payments`, { amount: 300000, payment_mode: 'BANK_TRANSFER' });
  await s.adminApi.post(`/suppliers/${sup.id}/payments`, { amount: 5000, payment_mode: 'CASH' }); // advance
  b = await s.bal();
  assert.equal(b.BANK, -300000); assert.equal(b.CASH, -5000); assert.equal(b.PAYABLE_SUPPLIER, 1442000 - 305000);
  await s.adminApi.post(`/suppliers/${sup.id}/adjustments`, { direction: 'DEBIT', amount: 1000, reason: 'Weight shortage' });
  assert.equal((await s.bal()).SUPPLIER_ADJ, -1000);
  assert.equal((await s.adminApi.get(`/accounting/party-ledger?party_type=SUPPLIER&party_id=${sup.id}`)).body.closing_balance, 1442000 - 306000);
  assert.equal((await s.adminApi.get('/accounting/outstanding')).body.payables_suppliers[0].balance, 1442000 - 306000);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
  const gst = (await s.adminApi.get('/accounting/gst-summary')).body;
  assert.equal(gst.input_gst, 21000);
  assert.equal((await s.adminApi.put('/accounting/settings', { claim_input_gst: false })).body.claim_input_gst, false);
});

test('purchase return reverses the purchase in the books, tax portion included when GST is claimed', async () => {
  const s = await shop('PR');
  await s.adminApi.put('/accounting/settings', { claim_input_gst: true });
  const sup = (await s.adminApi.post('/suppliers', { branch_id: s.branch.id, name: 'Sup' })).body;
  const p = (await s.adminApi.post('/purchases', { branch_id: s.branch.id, supplier_id: sup.id, purchase_date: new Date().toISOString().slice(0, 10), metal_type: 'GOLD', gross_weight: 100, tunch_percentage: 99.9, subtotal_amount: 700000, tax_amount: 21000 })).body;
  await s.adminApi.post(`/purchases/${p.id}/receive-metal`, { location_id: s.wholesale.id });
  await s.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 50, reason: 'Wrong purity' }); // half: 360500
  const b = await s.bal();
  assert.equal(b.PAYABLE_SUPPLIER, 360500); assert.equal(b.PURCHASE_RETURNS, 350000); assert.equal(b.INPUT_GST, 10500);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
});

test('karigar labour is an expense and a payable; payment reduces it; metal-only entries post nothing', async () => {
  const s = await shop('K');
  await db.PurityMaster.create({ tenant_id: s.tenant.id, metal_type: 'GOLD', purity_code: '24K', fineness_percent: 99.9 });
  await db.PurityMaster.create({ tenant_id: s.tenant.id, metal_type: 'GOLD', purity_code: '22K', fineness_percent: 91.6 });
  const k = (await s.adminApi.post('/karigars', { branch_id: s.branch.id, name: 'Ramesh', labour_rate: 100, labour_rate_type: 'PER_GRAM' })).body;
  const lot = (await s.adminApi.post('/metal-lots', { branch_id: s.branch.id, metal_type: 'GOLD', purity_code: '24K', gross_weight: 50, location_id: s.wholesale.id })).body.lot;
  const iss = (await s.adminApi.post('/karigars/issues', { branch_id: s.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: 20, from_location_id: s.wholesale.id })).body;
  assert.equal((await s.bal()).LABOUR, 0); // issuing metal is not an expense
  await s.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [{ product_master_id: s.ringDesign.id, gross_weight: 10, purity: '22K', location_id: s.wholesale.id }] });
  let b = await s.bal();
  assert.equal(b.LABOUR, 1000); assert.equal(b.PAYABLE_KARIGAR, 1000);
  await s.adminApi.post(`/karigars/${k.id}/payments`, { amount: 400, payment_mode: 'CASH' });
  b = await s.bal();
  assert.equal(b.PAYABLE_KARIGAR, 600); assert.equal(b.CASH, -400);
  assert.equal((await s.adminApi.get('/accounting/outstanding')).body.payables_karigars[0].balance, 600);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
});

test('old gold: buy-back pays cash; exchange creates credit that the sale consumes; cancelling the voucher reverses its journal', async () => {
  const s = await shop('O');
  const og = (kind, extra = {}) => s.adminApi.post('/old-gold', { branch_id: s.branch.id, kind, customer_id: s.cust.id, location_id: s.wholesale.id, ...extra,
    items: [{ description: 'Old chain', metal_type: 'GOLD', gross_weight: 10, tested_purity_percent: 91.6, rate_basis: 'FINE_GRAM', rate_per_gram: 7000 }] });
  const bb = (await og('BUYBACK', { payment_mode: 'CASH' })).body; // 64120
  let b = await s.bal();
  assert.equal(b.OLD_GOLD_PURCHASES, 64120); assert.equal(b.CASH, -64120);
  const ex = (await og('EXCHANGE')).body;
  b = await s.bal();
  assert.equal(b.EXCHANGE_CREDIT, 64120);
  const item = await stockBulk(s, null, 5, 50);
  await s.sell({ customer_id: s.cust.id, items: [s.line(item)], exchange_credits: [{ old_gold_id: ex.purchase.id, amount: 64120 }], payments: [{ mode: 'CASH', amount: RING - 64120 }] });
  b = await s.bal();
  assert.equal(b.EXCHANGE_CREDIT, 0); assert.equal(b.SALES, 77000); // exchange does not reduce the sale or its GST
  assert.equal(b.OUTPUT_GST, 2310);
  assert.equal((await s.recon()).ok, true, JSON.stringify(await s.recon()));
  const cancel = await s.adminApi.post(`/old-gold/${bb.purchase.id}/cancel`, { reason: 'Wrong weight' });
  assert.equal(cancel.status, 200);
  b = await s.bal();
  assert.equal(b.OLD_GOLD_PURCHASES, 64120); assert.equal(b.CASH, RING - 64120); // the buy-back's 64120 came back out of the expense and the cash
  const je = (await s.adminApi.get(`/accounting/journals?source_type=OLD_GOLD&source_id=${bb.purchase.id}`)).body;
  assert.equal(je.length, 2); assert.ok(je.some((j) => j.reverses_id)); // original kept + reversal
});

test('manual journal: must balance, needs a memo and a reason to reverse, reverses once, is append-only', async () => {
  const s = await shop('M');
  const accts = (await s.adminApi.get('/accounting/accounts')).body;
  const id = (k) => accts.find((a) => a.system_key === k).id;
  const today = new Date().toISOString().slice(0, 10);
  const post = (lines, extra = {}) => s.adminApi.post('/accounting/journals', { date: today, memo: 'Opening cash', lines, ...extra });
  assert.equal((await post([{ account_id: id('CASH'), debit: 100 }, { account_id: id('EQUITY_OPENING'), credit: 99 }])).status, 400); // unbalanced
  assert.equal((await post([{ account_id: id('CASH'), debit: 100 }])).status, 400); // one line
  assert.equal((await post([{ account_id: id('CASH'), debit: 100, credit: 100 }, { account_id: id('EQUITY_OPENING'), credit: 0 }])).status, 400); // both sides on one line
  assert.equal((await post([{ account_id: id('CASH'), debit: 100 }, { account_id: id('EQUITY_OPENING'), credit: 100 }], { memo: '  ' })).status, 400);
  assert.equal((await post([{ account_id: 999999, debit: 100 }, { account_id: id('EQUITY_OPENING'), credit: 100 }])).status, 404);
  const ok = await post([{ account_id: id('CASH'), debit: 5000 }, { account_id: id('EQUITY_OPENING'), credit: 5000 }], { request_id: 'open-1' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await post([{ account_id: id('CASH'), debit: 5000 }, { account_id: id('EQUITY_OPENING'), credit: 5000 }], { request_id: 'open-1' })).status, 200); // replay
  assert.equal((await s.bal()).CASH, 5000);
  assert.equal((await s.adminApi.post(`/accounting/journals/${ok.body.id}/reverse`, {})).status, 400); // reason
  const rev = await s.adminApi.post(`/accounting/journals/${ok.body.id}/reverse`, { reason: 'Entered twice' });
  assert.equal(rev.status, 201); assert.equal((await s.bal()).CASH, 0);
  assert.equal((await s.adminApi.post(`/accounting/journals/${ok.body.id}/reverse`, { reason: 'again' })).status, 200); // replay, not a second reversal
  assert.equal((await s.bal()).CASH, 0);
  assert.equal((await s.adminApi.post(`/accounting/journals/${rev.body.id}/reverse`, { reason: 'x' })).status, 409);
  assert.equal((await s.adminApi.get(`/accounting/journals/${ok.body.id}`)).body.reversed_by, rev.body.entry_number);
  const e = await db.JournalEntry.findByPk(ok.body.id); e.memo = 'tamper';
  await assert.rejects(e.save(), /append-only/);
  await assert.rejects(db.JournalLine.destroy({ where: { entry_id: ok.body.id } }), /append-only/);
  await assert.rejects(db.JournalEntry.update({ memo: 'x' }, { where: { id: ok.body.id } }), /append-only/);
  // a manager can look but not post
  assert.equal((await s.managerApi.get('/accounting/trial-balance')).status, 200);
  assert.equal((await s.managerApi.post('/accounting/journals', { date: today, memo: 'x', lines: [] })).status, 403);
});

test('period lock: nothing can be posted on or before the lock date, and a refused posting rolls the business document back', async () => {
  const s = await shop('L');
  const item = await stockBulk(s, null, 5, 50);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await s.adminApi.put('/accounting/settings', { lock_date: tomorrow });
  const stock = Number((await db.BulkItem.findOne({ where: { item_id: item.id } })).total_pieces);
  const salesBefore = await db.Sale.count({ where: { tenant_id: s.tenant.id } });
  const blocked = await s.sell({ items: [s.line(item)] });
  assert.equal(blocked.status, 409); assert.match(blocked.body.error, /books are locked up to/);
  assert.equal(Number((await db.BulkItem.findOne({ where: { item_id: item.id } })).total_pieces), stock); // stock untouched
  assert.equal(await db.Sale.count({ where: { tenant_id: s.tenant.id } }), salesBefore);
  const accts = (await s.adminApi.get('/accounting/accounts')).body;
  const man = await s.adminApi.post('/accounting/journals', { date: new Date().toISOString().slice(0, 10), memo: 'x', lines: [{ account_id: accts.find((a) => a.system_key === 'CASH').id, debit: 1 }, { account_id: accts.find((a) => a.system_key === 'EQUITY_OPENING').id, credit: 1 }] });
  assert.equal(man.status, 409);
  assert.equal((await s.adminApi.put('/accounting/settings', { lock_date: 'yesterday' })).status, 400);
  await s.adminApi.put('/accounting/settings', { lock_date: null });
  assert.equal((await s.sell({ items: [s.line(item)] })).status, 201); // unlocked again
});

test('reports: P&L, balance sheet, GST summary, trial balance by date; everything derived from the journal', async () => {
  const s = await shop('RP');
  const sup = (await s.adminApi.post('/suppliers', { branch_id: s.branch.id, name: 'Sup' })).body;
  const today = new Date().toISOString().slice(0, 10);
  await s.adminApi.post('/purchases', { branch_id: s.branch.id, supplier_id: sup.id, purchase_date: today, metal_type: 'GOLD', gross_weight: 10, tunch_percentage: 99.9, subtotal_amount: 50000, tax_amount: 1500 });
  const item = await stockBulk(s, null, 5, 50);
  await s.sell({ items: [s.line(item, 2)], payments: [{ mode: 'CASH', amount: RING * 2 }] });
  const pnl = (await s.adminApi.get('/accounting/profit-and-loss')).body;
  assert.equal(pnl.total_income, 154000); assert.equal(pnl.total_expenses, 51500); assert.equal(pnl.net_profit, 102500);
  assert.match(pnl.note, /Periodic inventory/);
  const gst = (await s.adminApi.get('/accounting/gst-summary')).body;
  assert.equal(gst.taxable_sales, 154000); assert.equal(gst.output_gst.total, 4620); assert.equal(gst.net_payable, 4620);
  const bs = (await s.adminApi.get('/accounting/balance-sheet')).body;
  assert.equal(bs.balanced, true); assert.equal(bs.total_assets, RING * 2); assert.equal(bs.current_period_earnings, 102500);
  const past = (await s.adminApi.get('/accounting/trial-balance?as_of=2000-01-01')).body;
  assert.equal(past.rows.length, 0); assert.equal(past.balanced, true);
  assert.equal((await s.adminApi.get('/accounting/trial-balance?as_of=bad')).status, 400);
  const led = (await s.adminApi.get(`/accounting/accounts/${(await s.adminApi.get('/accounting/accounts')).body.find((a) => a.system_key === 'SALES').id}/ledger`)).body;
  assert.equal(led.closing_balance, 154000); assert.equal(led.lines.length, 1);
});

test('reconciliation flags books that disagree with a sub-ledger (never hides it)', async () => {
  const s = await shop('RC');
  const sup = (await s.adminApi.post('/suppliers', { branch_id: s.branch.id, name: 'Sup' })).body;
  await s.adminApi.post('/purchases', { branch_id: s.branch.id, supplier_id: sup.id, purchase_date: new Date().toISOString().slice(0, 10), metal_type: 'GOLD', gross_weight: 10, tunch_percentage: 99.9, subtotal_amount: 1000, tax_amount: 0 });
  assert.equal((await s.recon()).ok, true);
  const accts = (await s.adminApi.get('/accounting/accounts')).body;
  const id = (k) => accts.find((a) => a.system_key === k).id;
  await s.adminApi.post('/accounting/journals', { date: new Date().toISOString().slice(0, 10), memo: 'Mis-posted straight to payables', lines: [{ account_id: id('CASH'), debit: 50 }, { account_id: id('PAYABLE_SUPPLIER'), credit: 50 }] });
  const r = await s.recon();
  assert.equal(r.ok, false);
  const c = r.checks.find((x) => x.name === 'Supplier payables');
  assert.equal(c.difference, 50); assert.equal(c.ok, false);
});

test('legacy records created before the books are reported as unposted, not silently ignored', async () => {
  const s = await shop('LG');
  const sup = await db.Supplier.create({ tenant_id: s.tenant.id, branch_id: s.branch.id, name: 'Old', code: 'OLD-1' });
  await db.SupplierLedgerEntry.bulkCreate([{ tenant_id: s.tenant.id, branch_id: s.branch.id, supplier_id: sup.id, entry_type: 'PURCHASE', money_amount: 777, entry_date: '2025-01-01', idempotency_key: 'LEGACY:1' }], { hooks: false });
  const c = (await s.recon()).checks.find((x) => x.name === 'Supplier payables');
  assert.equal(c.unposted_records, 1); assert.equal(c.unposted_amount, 777); assert.equal(c.ok, true); // books agree on what IS posted
});

test('POS idempotency: the same request_id returns the first bill and never sells (or posts) twice', async () => {
  const s = await shop('ID');
  const item = await stockBulk(s, null, 5, 50);
  const one = await s.sell({ items: [s.line(item)], request_id: 'pos-1' });
  const two = await s.sell({ items: [s.line(item)], request_id: 'pos-1' });
  assert.equal(one.status, 201); assert.equal(two.status, 200); assert.equal(two.body.replayed, true);
  assert.equal(two.body.sale_number, one.body.sale_number);
  assert.equal(Number((await db.BulkItem.findOne({ where: { item_id: item.id } })).total_pieces), 4); // one piece sold, not two
  assert.equal(await db.Sale.count({ where: { tenant_id: s.tenant.id } }), 1);
  assert.equal((await s.bal()).CASH, RING);
  const other = await s.sell({ items: [s.line(item)], request_id: 'pos-2' });
  assert.equal(other.status, 201); assert.notEqual(other.body.sale_number, one.body.sale_number);
});

test('shop isolation: books, journals, ledgers and reports never show another shop\'s figures', async () => {
  const a = await shop('IA'); const b = await shop('IB');
  const item = await stockBulk(a, null, 5, 50);
  const sale = (await a.sell({ customer_id: a.cust.id, items: [a.line(item)] })).body;
  assert.equal((await b.bal()).CASH, 0); assert.equal((await b.bal()).SALES, 0);
  const aJ = (await a.adminApi.get('/accounting/journals')).body[0];
  assert.equal((await b.adminApi.get(`/accounting/journals/${aJ.id}`)).status, 404);
  assert.equal((await b.adminApi.post(`/accounting/journals/${aJ.id}/reverse`, { reason: 'x' })).status, 404);
  assert.equal((await b.adminApi.get(`/accounting/party-ledger?party_type=CUSTOMER&party_id=${a.cust.id}`)).status, 404);
  assert.equal((await b.adminApi.get('/accounting/outstanding')).body.receivables.length, 0);
  assert.equal((await b.adminApi.get('/accounting/stock/items')).body.total_pieces, 0);
  assert.ok(sale.id);
  const accA = (await a.adminApi.get('/accounting/accounts')).body[0];
  assert.equal((await b.adminApi.get(`/accounting/accounts/${accA.id}/ledger`)).status, 404);
  const manual = await b.adminApi.post('/accounting/journals', { date: new Date().toISOString().slice(0, 10), memo: 'x', lines: [{ account_id: accA.id, debit: 1 }, { account_id: accA.id, credit: 1 }] });
  assert.equal(manual.status, 404); // cannot post to another shop's account
});

test('stock reports: finished stock by category/location/metal, raw metal at cost, audit trail of who changed what', async () => {
  const s = await shop('ST');
  await stockBulk(s, null, 5, 50);
  const lot = (await s.adminApi.post('/metal-lots', { branch_id: s.branch.id, metal_type: 'GOLD', purity_code: '24K', purity_percent: 99.9, gross_weight: 100, cost_per_gram: 7000, location_id: s.wholesale.id })).body.lot;
  const items = (await s.adminApi.get(`/accounting/stock/items?branch_id=${s.branch.id}`)).body;
  assert.equal(items.total_pieces, 5); assert.equal(items.by_category[0].key, 'Rings'); assert.equal(items.by_category[0].gross_weight, 50);
  const val = (await s.adminApi.get(`/accounting/stock/valuation?branch_id=${s.branch.id}`)).body;
  assert.equal(val.metal_at_cost, 700000); assert.equal(val.by_metal[0].fine_weight, 99.9);
  assert.ok(lot.id);
  const audit = (await s.adminApi.get('/accounting/audit-log?table_name=accounting_settings')).body;
  await s.adminApi.put('/accounting/settings', { claim_input_gst: true });
  const after = (await s.adminApi.get('/accounting/audit-log?table_name=accounting_settings')).body;
  assert.ok(after.length > audit.length);
  assert.equal(after[0].operator_id, s.admin.id);
});
