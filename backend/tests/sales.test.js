// Phase 6: estimates, GST invoice, conversion, payments, advances, exchange credit, returns, cancellation.
// Test data: 22K gold 7000/g, 10% making, 3% GST from the pricing profile. A 10 g ring therefore costs 77000 + 3% = 79310.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, seedPricing, stockBulk, db } from './helpers.js';

let a; let b; let cust;
const RING = 79310; // one 10 g ring, GST included
const sale = (extra = {}) => a.adminApi.post('/sales', { branch_id: a.branch.id, ...extra });
const bulkOf = async (item) => { const r = (await db.BulkItem.findOne({ where: { item_id: item.id } })).toJSON(); return { pieces: Number(r.total_pieces), gross: Number(r.total_gross_weight), net: Number(r.total_net_weight) }; };
const line = (item, quantity = 1, extra = {}) => ({ item_id: item.id, source: 'WHOLESALE', quantity, ...extra });
const num = (x) => Number(x);

before(async () => {
  await startApp();
  a = await seedShop('A'); b = await seedShop('B');
  await seedPricing(a); await seedPricing(b);
  cust = await db.Customer.create({ tenant_id: a.tenant.id, name: 'Sunita', phone: '9222222222' });
});
after(stopApp);

test('legacy POS call still works: stock deducted, one CASH receipt for the bill, status PAID, existing invoice fields intact', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const r = await sale({ items: [line(item, 2)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.totals.subtotal + r.body.totals.gst, r.body.totals.grand_total);
  assert.equal(r.body.totals.grand_total, RING * 2);
  assert.equal(r.body.payment_status, 'PAID');
  assert.equal(r.body.lines[0].hsn_code, '7113');
  assert.deepEqual(await bulkOf(item), { pieces: 3, gross: 30, net: 30 });
  assert.equal(r.body.settlement.payments.length, 1);
  assert.equal(r.body.settlement.payments[0].kind, 'RECEIPT'); assert.equal(r.body.settlement.payments[0].amount, RING * 2);
  assert.equal(r.body.settlement.due, 0);
  assert.equal(r.body.document_type, 'TAX_INVOICE');
  assert.equal(r.body.tax.type, null); // shop has no state configured: only the total GST is shown, as before
});

test('legacy statuses: UNPAID records nothing, PARTIAL needs an amount, bad status refused', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const un = await sale({ items: [line(item)], payment_status: 'UNPAID' });
  assert.equal(un.body.payment_status, 'UNPAID'); assert.equal(un.body.settlement.payments.length, 0); assert.equal(un.body.settlement.due, RING);
  const part = await sale({ items: [line(item)], payment_status: 'PARTIAL', paid_amount: 30000, payment_mode: 'UPI' });
  assert.equal(part.body.payment_status, 'PARTIAL'); assert.equal(part.body.settlement.paid, 30000); assert.equal(part.body.settlement.due, RING - 30000);
  const before = await bulkOf(item);
  assert.equal((await sale({ items: [line(item)], payment_status: 'PARTIAL' })).status, 400);
  assert.equal((await sale({ items: [line(item)], payment_status: 'MAYBE' })).status, 400);
  assert.deepEqual(await bulkOf(item), before); // refused sales deduct nothing
});

test('split payment (cash + UPI + card): PAID; paying more than the bill is refused and deducts no stock', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const ok = await sale({ items: [line(item)], payments: [{ mode: 'CASH', amount: 30000 }, { mode: 'UPI', amount: 40000, reference: 'UPI123' }, { mode: 'CARD', amount: RING - 70000 }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.payment_status, 'PAID'); assert.equal(ok.body.settlement.payments.length, 3);
  const stock = await bulkOf(item);
  const over = await sale({ items: [line(item)], payments: [{ mode: 'CASH', amount: RING + 1 }] });
  assert.equal(over.status, 409); assert.match(over.body.error, /more than the bill total/);
  assert.deepEqual(await bulkOf(item), stock);
  assert.equal((await sale({ items: [line(item)], payments: [{ mode: 'BITCOIN', amount: 1 }] })).status, 400);
  assert.equal((await sale({ items: [line(item)], payments: [{ mode: 'CASH', amount: 0 }] })).status, 400);
});

test('later payments are bounded by what is due, idempotent, and reversible without deleting history', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const s = (await sale({ items: [line(item)], payments: [{ mode: 'CASH', amount: 10000 }] })).body;
  assert.equal(s.payment_status, 'PARTIAL');
  const p1 = await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'UPI', amount: 20000, request_id: 'p-1' });
  const p1b = await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'UPI', amount: 20000, request_id: 'p-1' });
  assert.equal(p1.status, 201); assert.equal(p1b.status, 200); assert.equal(p1b.body.replayed, true);
  assert.equal(p1.body.sale.paid_amount, 30000); // not 50000
  assert.equal((await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'UPI', amount: 5000, request_id: 'p-1' })).status, 409);
  const over = await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'CASH', amount: RING - 30000 + 0.01 });
  assert.equal(over.status, 409); assert.match(over.body.error, /still due/);
  const rest = await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'CASH', amount: RING - 30000 });
  assert.equal(rest.body.sale.payment_status, 'PAID');

  const rev = await a.adminApi.post(`/sales/payments/${p1.body.payment.id}/reverse`, { reason: 'UPI failed' });
  assert.equal(rev.status, 201); assert.equal(rev.body.sale.payment_status, 'PARTIAL'); assert.equal(rev.body.sale.due, 20000);
  assert.equal((await a.adminApi.post(`/sales/payments/${p1.body.payment.id}/reverse`, { reason: 'again' })).status, 200); // replay, not a second reversal
  assert.equal((await a.adminApi.post(`/sales/payments/${rev.body.reversal.id}/reverse`, { reason: 'x' })).status, 409);
  const all = (await a.adminApi.get(`/sales/${s.id}/payments`)).body;
  assert.deepEqual(all.map((x) => x.kind), ['RECEIPT', 'RECEIPT', 'RECEIPT', 'REVERSAL']); // nothing deleted
  await assert.rejects(db.SalePayment.destroy({ where: { sale_id: s.id } }), /append-only/);
  await assert.rejects(db.SalePayment.update({ amount: 1 }, { where: { sale_id: s.id } }), /append-only/);
});

test('customer advance: receive, apply to a bill, never apply more than the balance, restored on cancellation', async () => {
  const item = await stockBulk(a, null, 5, 50);
  assert.equal((await a.adminApi.post(`/customer-advances/${cust.id}`, { branch_id: a.branch.id, amount: 50000, mode: 'CASH', request_id: 'adv-1' })).status, 201);
  assert.equal((await a.adminApi.post(`/customer-advances/${cust.id}`, { branch_id: a.branch.id, amount: 50000, mode: 'CASH', request_id: 'adv-1' })).status, 200); // replay
  assert.equal((await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance, 50000);
  const tooMuch = await sale({ customer_id: cust.id, items: [line(item)], advance_amount: 50000.01, payments: [] });
  assert.equal(tooMuch.status, 409); assert.match(tooMuch.body.error, /Only 50000.00 of advance/);
  assert.equal((await sale({ items: [line(item)], advance_amount: 100, payments: [] })).status, 400); // needs a customer
  const s = await sale({ customer_id: cust.id, items: [line(item)], advance_amount: 50000, payments: [{ mode: 'CASH', amount: RING - 50000 }] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.payment_status, 'PAID'); assert.equal(s.body.settlement.advance_applied, 50000);
  assert.equal((await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance, 0);
  const c = await a.adminApi.post(`/sales/${s.body.id}/cancel`, { reason: 'Customer changed mind', refund_mode: 'CASH' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal((await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance, 50000); // advance is back
  assert.equal((await a.adminApi.post(`/customer-advances/${cust.id}/refund`, { branch_id: a.branch.id, amount: 50001, mode: 'CASH' })).status, 409);
  assert.equal((await a.adminApi.post(`/customer-advances/${cust.id}/refund`, { branch_id: a.branch.id, amount: 50000, mode: 'CASH' })).body.balance, 0);
});

test('GST split: intra-state = CGST+SGST, inter-state = IGST, walk-in defaults to the shop state; totals never change', async () => {
  await db.Branch.update({ state_code: '27', gstin: '27AAPFU0939F1ZV' }, { where: { id: a.branch.id } });
  const mh = await db.Customer.create({ tenant_id: a.tenant.id, name: 'MH', phone: '9444444441', state_code: '27', gstin: '27BBBBB1111B1Z5' });
  const dl = await db.Customer.create({ tenant_id: a.tenant.id, name: 'DL', phone: '9444444442', state_code: '07' });
  const item = await stockBulk(a, null, 9, 90);
  const walk = (await sale({ items: [line(item)] })).body;
  assert.equal(walk.tax.type, 'INTRA_STATE'); assert.equal(walk.tax.cgst + walk.tax.sgst, walk.totals.gst); assert.equal(walk.tax.igst, 0);
  assert.equal(walk.shop_gstin, '27AAPFU0939F1ZV');
  const intra = (await sale({ customer_id: mh.id, items: [line(item)] })).body;
  assert.equal(intra.tax.type, 'INTRA_STATE'); assert.equal(intra.tax.cgst, 1155); assert.equal(intra.tax.sgst, 1155); assert.equal(intra.customer_gstin, '27BBBBB1111B1Z5');
  const inter = (await sale({ customer_id: dl.id, items: [line(item)] })).body;
  assert.equal(inter.tax.type, 'INTER_STATE'); assert.equal(inter.tax.igst, 2310); assert.equal(inter.tax.cgst, 0); assert.equal(inter.tax.place_of_supply, '07');
  assert.equal(inter.totals.grand_total, intra.totals.grand_total); // the split does not change the amount
  const override = (await sale({ customer_id: mh.id, place_of_supply: '29', items: [line(item)] })).body;
  assert.equal(override.tax.type, 'INTER_STATE');
});

test('tax rules: effective-dated override of the profile GST; none = profile GST; overlap refused; future/expired rules ignored', async () => {
  const shop = await seedShop('T'); await seedPricing(shop);
  const item = await stockBulk(shop, null, 5, 50);
  const mk = (extra) => shop.adminApi.post('/tax-rules', { name: 'Gold GST', rate_percent: 5, effective_from: '2026-01-01', metal_type: 'GOLD', ...extra });
  const none = (await shop.adminApi.post('/sales', { branch_id: shop.branch.id, items: [line(item)] })).body;
  assert.equal(none.totals.gst, 2310); // 3% from the profile, unchanged behaviour
  assert.equal((await mk({ rate_percent: 120 })).status, 400);
  assert.equal((await mk({ name: '' })).status, 400);
  assert.equal((await mk({ effective_from: undefined })).status, 400);
  const future = await mk({ name: 'Future', rate_percent: 9, effective_from: '2099-01-01' });
  assert.equal(future.status, 201);
  const old = await mk({ name: 'Old', rate_percent: 7, effective_from: '2000-01-01', effective_to: '2025-12-31' });
  assert.equal(old.status, 201);
  const same = (await shop.adminApi.post('/sales', { branch_id: shop.branch.id, items: [line(item)] })).body;
  assert.equal(same.totals.gst, 2310); // neither the future nor the expired rule applies today
  const live = await mk({ name: 'Current', rate_percent: 5, effective_to: '2098-12-31' });
  assert.equal(live.status, 201);
  assert.equal((await mk({ name: 'Clash', rate_percent: 6 })).status, 409); // same metal, overlapping dates
  const withRule = (await shop.adminApi.post('/sales', { branch_id: shop.branch.id, items: [line(item)] })).body;
  assert.equal(withRule.totals.gst, 3850); // 5% of 77000
  assert.equal(withRule.totals.grand_total, 80850);
  await shop.adminApi.patch(`/tax-rules/${live.body.id}`, { is_active: false });
  assert.equal((await shop.adminApi.post('/sales', { branch_id: shop.branch.id, items: [line(item)] })).body.totals.gst, 2310); // switched off -> profile again
  assert.equal((await b.adminApi.patch(`/tax-rules/${live.body.id}`, { is_active: true })).status, 404); // another shop's rule
});

test('bill of supply: no GST, its own number series, manager/admin only; documents stay distinct from tax invoices', async () => {
  const item = await stockBulk(a, null, 9, 90);
  const salesman = await db.User.create({ name: 'S', tenant_id: a.tenant.id, branch_id: a.branch.id, email: 'sm@a.local', password_hash: 'x', role: 'SALESMAN' });
  const { client } = await import('./helpers.js');
  assert.equal((await client(salesman).post('/sales', { branch_id: a.branch.id, document_type: 'BILL_OF_SUPPLY', items: [line(item)] })).status, 403);
  const bos = await sale({ document_type: 'BILL_OF_SUPPLY', items: [line(item)] });
  assert.equal(bos.status, 201, JSON.stringify(bos.body));
  assert.match(bos.body.invoice_number, /^BOS-\d{6}$/); assert.equal(bos.body.totals.gst, 0); assert.equal(bos.body.totals.grand_total, 77000);
  assert.equal(bos.body.document_type, 'BILL_OF_SUPPLY');
  const inv = await sale({ items: [line(item)] });
  assert.match(inv.body.invoice_number, /^BILL-\d{6}$/);
  assert.equal((await sale({ document_type: 'RECEIPT', items: [line(item)] })).status, 400);
});

test('HSN and HUID reach the invoice; HSN can be set per design and falls back to 7113', async () => {
  await db.ProductMaster.update({ hsn_code: '7108' }, { where: { id: a.chainDesign.id } });
  const item = await stockBulk(a, a.chainDesign, 3, 30);
  const s = (await sale({ items: [line(item)] })).body;
  assert.equal(s.lines[0].hsn_code, '7108');
  assert.ok('huid_code' in s.lines[0]);
});

test('estimate: draft/edit/send do not touch stock, books or payments; own number series; history is recorded', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const salesBefore = await db.Sale.count(); const stock = await bulkOf(item);
  const e = await a.adminApi.post('/estimates', { branch_id: a.branch.id, customer_id: cust.id, valid_until: '2099-12-31', notes: 'Wedding set', items: [line(item, 2)] });
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.match(e.body.estimate.estimate_number, /^EST-\d{6}$/); assert.equal(e.body.estimate.status, 'DRAFT');
  assert.equal(num(e.body.estimate.total_amount), RING * 2); assert.equal(e.body.lines.length, 1); assert.equal(num(e.body.lines[0].quoted_total), RING * 2);
  const id = e.body.estimate.id;
  const ed = await a.adminApi.patch(`/estimates/${id}`, { items: [line(item, 3)], discount_amount: 1000, notes: 'Updated' });
  assert.equal(num(ed.body.estimate.total_amount), RING * 3 - 1000);
  assert.equal((await a.adminApi.post(`/estimates/${id}/send`, {})).body.status, 'SENT');
  assert.equal(await db.Sale.count(), salesBefore); assert.deepEqual(await bulkOf(item), stock); assert.equal(await db.SalePayment.count({ where: { sale_id: 0 } }), 0);
  const got = (await a.adminApi.get(`/estimates/${id}`)).body;
  assert.deepEqual(got.history.map((h) => h.event), ['CREATED', 'EDITED', 'SENT']);
  assert.equal((await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [] })).status, 400);
  assert.equal((await a.adminApi.post('/estimates', { branch_id: a.branch.id, valid_until: '2001-01-01', items: [line(item)] })).status, 400);
  assert.equal((await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [line(item, 99)] })).status, 400); // more than in stock
  await assert.rejects(db.EstimateEvent.update({ event: 'X' }, { where: { estimate_id: id } }), /append-only/);
});

test('Scenario D: estimate -> invoice. Stock deducted exactly once, estimate linked, GST applied, payment collected', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const e = (await a.adminApi.post('/estimates', { branch_id: a.branch.id, customer_id: cust.id, items: [line(item, 2)] })).body;
  const stock = await bulkOf(item);
  const conv = await a.adminApi.post(`/estimates/${e.estimate.id}/convert`, { payments: [{ mode: 'UPI', amount: 100000 }] });
  assert.equal(conv.status, 201, JSON.stringify(conv.body));
  assert.equal(conv.body.estimate.status, 'CONVERTED'); assert.equal(conv.body.price_difference, 0);
  assert.equal(conv.body.sale.payment_status, 'PARTIAL');
  assert.deepEqual(await bulkOf(item), { pieces: stock.pieces - 2, gross: stock.gross - 20, net: stock.net - 20 });
  const inv = (await a.adminApi.get(`/sales/${conv.body.sale.id}/invoice`)).body;
  assert.equal(inv.estimate_id, e.estimate.id); assert.equal(inv.totals.gst, 4620); assert.equal(inv.settlement.due, RING * 2 - 100000);
  // a second conversion (double click, retry) must not deduct again
  const again = await a.adminApi.post(`/estimates/${e.estimate.id}/convert`, {});
  assert.equal(again.status, 409); assert.match(again.body.error, /already converted/);
  assert.deepEqual(await bulkOf(item), { pieces: stock.pieces - 2, gross: stock.gross - 20, net: stock.net - 20 });
  assert.equal(await db.Sale.count({ where: { estimate_id: e.estimate.id } }), 1);
  assert.equal((await a.adminApi.patch(`/estimates/${e.estimate.id}`, { notes: 'x' })).status, 409); // converted estimates are frozen
  const hist = (await a.adminApi.get(`/estimates/${e.estimate.id}`)).body.history;
  assert.equal(hist.at(-1).event, 'CONVERTED'); assert.equal(hist.at(-1).data.sale_number, conv.body.sale.sale_number);
});

test('conversion re-validates: sold out meanwhile, price moved, expired, cancelled - each refused with nothing sold', async () => {
  const item = await stockBulk(a, null, 2, 20);
  const e1 = (await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [line(item, 2)] })).body;
  await sale({ items: [line(item, 1)] }); // someone buys one ring first
  const gone = await a.adminApi.post(`/estimates/${e1.estimate.id}/convert`, {});
  assert.equal(gone.status, 400); assert.match(gone.body.error, /exceeds the 1 piece/);
  assert.equal((await db.Estimate.findByPk(e1.estimate.id)).status, 'DRAFT');
  assert.deepEqual(await bulkOf(item), { pieces: 1, gross: 10, net: 10 });

  const item2 = await stockBulk(a, null, 5, 50);
  const e2 = (await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [line(item2, 1)] })).body;
  await db.GoldRate.create({ tenant_id: a.tenant.id, rate_date: '2026-06-01', metal_type: 'GOLD', purity: '22K', rate_per_gram: 7500 });
  const rq = (await a.adminApi.post(`/estimates/${e2.estimate.id}/requote`, {})).body;
  assert.equal(rq.changed, true); assert.equal(rq.lines[0].gold_rate_then, 7000); assert.equal(rq.lines[0].gold_rate_now, 7500);
  const stock = await bulkOf(item2);
  const moved = await a.adminApi.post(`/estimates/${e2.estimate.id}/convert`, {});
  assert.equal(moved.status, 409); assert.match(moved.body.error, /Prices changed/);
  assert.deepEqual(await bulkOf(item2), stock); assert.equal((await db.Estimate.findByPk(e2.estimate.id)).status, 'DRAFT');
  const ok = await a.adminApi.post(`/estimates/${e2.estimate.id}/convert`, { confirm_price_change: true });
  assert.equal(ok.status, 201); assert.ok(ok.body.price_difference > 0);
  await db.GoldRate.destroy({ where: { rate_per_gram: 7500, tenant_id: a.tenant.id } });

  const item3 = await stockBulk(a, null, 5, 50);
  const e3 = (await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [line(item3, 1)], valid_until: '2099-01-01' })).body;
  await db.Estimate.update({ valid_until: '2020-01-01' }, { where: { id: e3.estimate.id } });
  const exp = await a.adminApi.post(`/estimates/${e3.estimate.id}/convert`, {});
  assert.equal(exp.status, 409); assert.match(exp.body.error, /expired/);
  assert.equal((await a.adminApi.get(`/estimates/${e3.estimate.id}`)).body.expired, true);
  assert.equal((await a.adminApi.post(`/estimates/${e3.estimate.id}/convert`, { allow_expired: true })).status, 201);

  const e4 = (await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [line(item3, 1)] })).body;
  assert.equal((await a.adminApi.post(`/estimates/${e4.estimate.id}/cancel`, { reason: 'No longer needed' })).body.status, 'CANCELLED');
  assert.equal((await a.adminApi.post(`/estimates/${e4.estimate.id}/convert`, {})).status, 409);
});

test('exchange credit settles part of the bill but NEVER reduces the taxable value or the GST', async () => {
  const item = await stockBulk(a, null, 9, 90);
  const og = (await a.adminApi.post('/old-gold', { branch_id: a.branch.id, kind: 'EXCHANGE', customer_id: cust.id, location_id: a.wholesale.id,
    items: [{ description: 'Old chain', metal_type: 'GOLD', gross_weight: 10, deduction_weight: 0, tested_purity_percent: 91.6, rate_basis: 'FINE_GRAM', rate_per_gram: 7000 }] })).body;
  const credit = og.available_credit; // 9.16 g fine x 7000 = 64120
  assert.equal(credit, 64120);
  const plain = (await sale({ customer_id: cust.id, items: [line(item)], payments: [{ mode: 'CASH', amount: RING }] })).body;
  const ex = await sale({ customer_id: cust.id, items: [line(item)], exchange_credits: [{ old_gold_id: og.purchase.id, amount: credit }], payments: [{ mode: 'CASH', amount: RING - credit }] });
  assert.equal(ex.status, 201, JSON.stringify(ex.body));
  assert.equal(ex.body.totals.gst, plain.totals.gst); assert.equal(ex.body.totals.subtotal, plain.totals.subtotal); assert.equal(ex.body.totals.grand_total, plain.totals.grand_total);
  assert.equal(ex.body.settlement.exchange_applied, credit); assert.equal(ex.body.payment_status, 'PAID'); assert.equal(ex.body.settlement.due, 0);
  assert.equal((await a.adminApi.get(`/old-gold/${og.purchase.id}`)).body.available_credit, 0);
  // credit cannot be used twice, nor by someone else
  const again = await sale({ customer_id: cust.id, items: [line(item)], exchange_credits: [{ old_gold_id: og.purchase.id, amount: 1 }] });
  assert.equal(again.status, 409); assert.match(again.body.error, /Only 0.00 of exchange credit/);
  const other = await db.Customer.create({ tenant_id: a.tenant.id, name: 'Other', phone: '9333333333' });
  const og2 = (await a.adminApi.post('/old-gold', { branch_id: a.branch.id, kind: 'EXCHANGE', customer_id: cust.id, location_id: a.wholesale.id,
    items: [{ description: 'Ring', metal_type: 'GOLD', gross_weight: 5, tested_purity_percent: 90, rate_basis: 'FINE_GRAM', rate_per_gram: 7000 }] })).body;
  assert.equal((await sale({ customer_id: other.id, items: [line(item)], exchange_credits: [{ old_gold_id: og2.purchase.id, amount: 100 }] })).status, 409);
  assert.equal((await sale({ items: [line(item)], exchange_credits: [{ old_gold_id: og2.purchase.id, amount: 100 }] })).status, 409);
  // cancelling the bill gives the credit back
  assert.equal((await a.adminApi.post(`/sales/${ex.body.id}/cancel`, { reason: 'Returned', refund_mode: 'CASH' })).body.exchange_credit_restored, credit);
  assert.equal((await a.adminApi.get(`/old-gold/${og.purchase.id}`)).body.available_credit, credit);
  assert.equal(Number((await db.OldGoldPurchase.findByPk(og.purchase.id)).credit_used), 0);
});

test('Scenario C (full): old gold exchange -> new sale with exchange credit -> balance collected -> stock and credit verified', async () => {
  const item = await stockBulk(a, null, 9, 90);
  const og = (await a.adminApi.post('/old-gold', { branch_id: a.branch.id, kind: 'EXCHANGE', customer_id: cust.id, location_id: a.wholesale.id,
    items: [{ description: 'Old bangles', metal_type: 'GOLD', gross_weight: 20, deduction_weight: 0.5, tested_purity_percent: 91.6, rate_basis: 'FINE_GRAM', rate_per_gram: 7000 }] })).body;
  assert.equal(og.available_credit, 125034);
  const two = await sale({ customer_id: cust.id, items: [line(item, 2)], exchange_credits: [{ old_gold_id: og.purchase.id, amount: 125034 }], payments: [{ mode: 'UPI', amount: RING * 2 - 125034 }] });
  assert.equal(two.status, 201, JSON.stringify(two.body));
  assert.equal(two.body.totals.grand_total, RING * 2); assert.equal(two.body.totals.gst, 4620); assert.equal(two.body.settlement.exchange_applied, 125034);
  assert.equal(two.body.settlement.paid, RING * 2 - 125034); assert.equal(two.body.settlement.due, 0);
  const lots = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === og.items[0].metal_lot_id);
  assert.equal(lots.material_class, 'OLD_METAL'); assert.equal(lots.total_gross, 19.5); // the old gold sits in metal stock, not in jewellery stock
});

test('partial return of a bulk line: exact stock back, credit note with GST, cannot over-return, refund due reported', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const s = (await sale({ customer_id: cust.id, items: [line(item, 3)], payments: [{ mode: 'CASH', amount: RING * 3 }] })).body;
  assert.deepEqual(await bulkOf(item), { pieces: 2, gross: 20, net: 20 });
  const sl = s.lines[0].sale_item_id;
  assert.equal((await a.adminApi.post(`/sales/${s.id}/returns`, { items: [{ sale_item_id: sl, quantity: 1 }] })).status, 400); // reason needed
  const r1 = await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'Size too big', items: [{ sale_item_id: sl, quantity: 1 }], request_id: 'ret-1' });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.match(r1.body.credit_note.credit_note_number, /^CN-\d{6}$/);
  assert.equal(num(r1.body.credit_note.credit_amount), RING); assert.equal(num(r1.body.credit_note.gst_amount), 2310);
  assert.deepEqual(await bulkOf(item), { pieces: 3, gross: 30, net: 30 });
  assert.equal(r1.body.refund_due, RING); // the customer paid in full, so this much is owed back
  assert.equal((await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'Size too big', items: [{ sale_item_id: sl, quantity: 1 }], request_id: 'ret-1' })).status, 200); // replay
  assert.deepEqual(await bulkOf(item), { pieces: 3, gross: 30, net: 30 }); // not restored twice
  const over = await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'x', items: [{ sale_item_id: sl, quantity: 3 }] });
  assert.equal(over.status, 409); assert.match(over.body.error, /only 2 unit/);
  // refund it: cash back is bounded by the overpayment
  assert.equal((await a.adminApi.post(`/sales/${s.id}/refunds`, { amount: RING + 1, mode: 'CASH' })).status, 409);
  const ref = await a.adminApi.post(`/sales/${s.id}/refunds`, { amount: RING, mode: 'CASH', reason: 'Return CN' });
  assert.equal(ref.status, 201); assert.equal(ref.body.sale.overpaid, 0); assert.equal(ref.body.sale.net_total, RING * 2);
  // return the rest (last units take back exactly what is left)
  const r2 = await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'Rest', items: [{ sale_item_id: sl }] });
  assert.equal(r2.status, 201); assert.equal(num(r2.body.credit_note.credit_amount), RING * 2);
  assert.deepEqual(await bulkOf(item), { pieces: 5, gross: 50, net: 50 });
  assert.equal((await a.adminApi.get(`/sales/${s.id}/returns`)).body.length, 2);
  assert.equal((await a.adminApi.get(`/sales/${s.id}/invoice`)).body.settlement.credit_notes.length, 2);
  assert.equal(await db.StockMovement.count({ where: { item_id: item.id, movement_type: 'RETURN' } }), 2);
});

test('return to customer advance; return when the bill was unpaid only lowers what is due', async () => {
  const item = await stockBulk(a, null, 9, 90);
  const paid = (await sale({ customer_id: cust.id, items: [line(item, 2)], payments: [{ mode: 'UPI', amount: RING * 2 }] })).body;
  const r = await a.adminApi.post(`/sales/${paid.id}/returns`, { reason: 'Defect', items: [{ sale_item_id: paid.lines[0].sale_item_id, quantity: 1 }] });
  const before = (await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance;
  const toAdv = await a.adminApi.post(`/sales/${paid.id}/refunds`, { amount: r.body.refund_due, mode: 'UPI', to_advance: true });
  assert.equal(toAdv.status, 201); assert.equal((await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance, before + RING);
  const unpaid = (await sale({ customer_id: cust.id, items: [line(item, 2)], payments: [] })).body;
  const ru = await a.adminApi.post(`/sales/${unpaid.id}/returns`, { reason: 'Changed mind', items: [{ sale_item_id: unpaid.lines[0].sale_item_id, quantity: 1 }] });
  assert.equal(ru.body.refund_due, 0); assert.equal(ru.body.sale.due, RING); assert.equal(ru.body.sale.net_total, RING);
  assert.equal((await a.adminApi.post(`/sales/${unpaid.id}/refunds`, { amount: 1, mode: 'CASH' })).status, 409);
});

test('piece (tagged item) sale and return: the same Item comes back into stock', async () => {
  const k = (await a.adminApi.post('/karigars', { branch_id: a.branch.id, name: 'K', labour_rate: 0 })).body;
  await db.PurityMaster.findOrCreate({ where: { tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: '22K' }, defaults: { fineness_percent: 91.6 } });
  await db.PurityMaster.findOrCreate({ where: { tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: '24K' }, defaults: { fineness_percent: 99.9 } });
  const lot = (await a.adminApi.post('/metal-lots', { branch_id: a.branch.id, metal_type: 'GOLD', purity_code: '24K', gross_weight: 50, location_id: a.wholesale.id })).body.lot;
  const iss = (await a.adminApi.post('/karigars/issues', { branch_id: a.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: 20, from_location_id: a.wholesale.id })).body;
  const rc = (await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [{ product_master_id: a.necklaceDesign.id, gross_weight: 10, purity: '22K', location_id: a.wholesale.id }] })).body;
  const piece = rc.items[0];
  assert.equal(piece.mode, 'PIECE');
  const s = await sale({ items: [{ item_id: piece.id, source: 'WHOLESALE' }] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal((await db.Item.findByPk(piece.id)).status, 'SOLD');
  assert.equal((await sale({ items: [{ item_id: piece.id, source: 'WHOLESALE' }] })).status, 409); // cannot be sold twice
  const r = await a.adminApi.post(`/sales/${s.body.id}/returns`, { reason: 'Customer returned', items: [{ sale_item_id: s.body.lines[0].sale_item_id }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await db.Item.findByPk(piece.id)).status, 'IN_STOCK');
});

test('cancellation: reverses stock, keeps the invoice and every payment, needs a manager, reason and a refund decision', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const s = (await sale({ customer_id: cust.id, items: [line(item, 2)], payments: [{ mode: 'CASH', amount: 50000 }] })).body;
  const salesman = await db.User.create({ name: 'S2', tenant_id: a.tenant.id, branch_id: a.branch.id, email: 'sm2@a.local', password_hash: 'x', role: 'SALESMAN' });
  const { client } = await import('./helpers.js');
  assert.equal((await client(salesman).post(`/sales/${s.id}/cancel`, { reason: 'x', refund_mode: 'CASH' })).status, 403);
  assert.equal((await a.adminApi.post(`/sales/${s.id}/cancel`, { refund_mode: 'CASH' })).status, 400);
  const noRefund = await a.adminApi.post(`/sales/${s.id}/cancel`, { reason: 'Wrong item' });
  assert.equal(noRefund.status, 400); assert.match(noRefund.body.error, /Say how it is returned/);
  assert.deepEqual(await bulkOf(item), { pieces: 3, gross: 30, net: 30 }); // nothing changed by the refusals
  const c = await a.adminApi.post(`/sales/${s.id}/cancel`, { reason: 'Wrong item', refund_mode: 'CASH' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.sale.status, 'CANCELLED'); assert.equal(c.body.refunded, 50000); assert.equal(c.body.credit_note.kind, 'CANCELLATION');
  assert.deepEqual(await bulkOf(item), { pieces: 5, gross: 50, net: 50 });
  const inv = (await a.adminApi.get(`/sales/${s.id}/invoice`)).body;
  assert.equal(inv.status, 'CANCELLED'); assert.equal(inv.cancelled.reason, 'Wrong item'); assert.ok(inv.invoice_number); // the invoice is still there
  assert.deepEqual(inv.settlement.payments.map((p) => p.kind), ['RECEIPT', 'REFUND']);
  assert.equal(inv.settlement.paid, 0);
  assert.equal((await a.adminApi.post(`/sales/${s.id}/cancel`, { reason: 'again', refund_mode: 'CASH' })).status, 409);
  assert.equal((await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'CASH', amount: 1 })).status, 409);
  assert.equal((await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'x', items: [{ sale_item_id: s.lines[0].sale_item_id }] })).status, 409);
});

test('cancel after a partial return only returns what is left, and can move the money to the customer advance', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const s = (await sale({ customer_id: cust.id, items: [line(item, 3)], payments: [{ mode: 'UPI', amount: RING * 3 }] })).body;
  await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'One back', items: [{ sale_item_id: s.lines[0].sale_item_id, quantity: 1 }] });
  await a.adminApi.post(`/sales/${s.id}/refunds`, { amount: RING, mode: 'UPI' });
  const before = (await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance;
  const c = await a.adminApi.post(`/sales/${s.id}/cancel`, { reason: 'All back', to_advance: true, refund_mode: 'UPI' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(num(c.body.credit_note.credit_amount), RING * 2);
  assert.deepEqual(await bulkOf(item), { pieces: 5, gross: 50, net: 50 });
  assert.equal((await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance, before + RING * 2);
});

test('concurrent-looking duplicates: same advance / return / payment request ids never post twice (sequential replay)', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const s = (await sale({ items: [line(item)], payments: [] })).body;
  const calls = [];
  for (let i = 0; i < 3; i += 1) calls.push(await a.adminApi.post(`/sales/${s.id}/payments`, { mode: 'CASH', amount: 1000, request_id: 'dup-pay' }));
  assert.deepEqual(calls.map((c) => c.status), [201, 200, 200]);
  assert.equal((await a.adminApi.get(`/sales/${s.id}/invoice`)).body.settlement.paid, 1000);
});

test('shop isolation: another shop cannot see, pay, return, cancel, convert or use advance / credit of this shop', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const s = (await sale({ customer_id: cust.id, items: [line(item)], payments: [] })).body;
  const e = (await a.adminApi.post('/estimates', { branch_id: a.branch.id, items: [line(item)] })).body;
  for (const [m, p, body] of [
    ['post', `/sales/${s.id}/payments`, { mode: 'CASH', amount: 1 }], ['get', `/sales/${s.id}/payments`], ['post', `/sales/${s.id}/returns`, { reason: 'x', items: [{ sale_item_id: 1 }] }],
    ['post', `/sales/${s.id}/cancel`, { reason: 'x', refund_mode: 'CASH' }], ['post', `/sales/${s.id}/refunds`, { amount: 1, mode: 'CASH' }],
    ['get', `/estimates/${e.estimate.id}`], ['post', `/estimates/${e.estimate.id}/convert`, {}], ['post', `/estimates/${e.estimate.id}/send`, {}], ['patch', `/estimates/${e.estimate.id}`, { notes: 'x' }],
    ['get', `/customer-advances/${cust.id}`], ['post', `/customer-advances/${cust.id}`, { branch_id: b.branch.id, amount: 1, mode: 'CASH' }],
  ]) assert.equal((await b.adminApi[m](p, body)).status, 404, `${m} ${p}`);
  const own = await b.adminApi.post('/estimates', { branch_id: b.branch.id, items: [line(item)] });
  assert.equal(own.status, 404); // their shop cannot quote this shop's stock
  assert.equal((await a.managerApi.get(`/estimates/${e.estimate.id}`)).status, 200);
  const otherBranch = (await a.adminApi.post('/estimates', { branch_id: a.otherBranch.id, items: [line(item)] }));
  assert.equal(otherBranch.status, 404); // the item is held by the main branch, so the other branch cannot quote it
});

test('a bill sells only the stock of its own branch (a branch-locked cashier cannot sell another branch\'s item)', async () => {
  const item = await stockBulk(a, null, 3, 30); // belongs to the main branch
  const elsewhere = await a.adminApi.post('/sales', { branch_id: a.otherBranch.id, items: [line(item)] });
  assert.equal(elsewhere.status, 404);
  assert.deepEqual(await bulkOf(item), { pieces: 3, gross: 30, net: 30 });
  assert.equal((await a.managerApi.post('/sales', { items: [line(item)] })).status, 201); // the main-branch manager can
});

test('a bill-level discount is shared across lines on return: a full return never refunds more than the bill total', async () => {
  const i1 = await stockBulk(a, null, 4, 40); const i2 = await stockBulk(a, null, 4, 40);
  const s = (await sale({ items: [line(i1, 2), line(i2, 1)], discount_amount: 3000, payments: [{ mode: 'CASH', amount: RING * 3 - 3000 }] })).body;
  assert.equal(s.totals.grand_total, RING * 3 - 3000);
  const part = await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'One back', items: [{ sale_item_id: s.lines[0].sale_item_id, quantity: 1 }] });
  assert.equal(part.status, 201, JSON.stringify(part.body));
  const rest = await a.adminApi.post(`/sales/${s.id}/returns`, { reason: 'Rest', items: s.lines.map((l, i) => ({ sale_item_id: l.sale_item_id, ...(i === 0 ? { quantity: 1 } : {}) })) });
  assert.equal(rest.status, 201, JSON.stringify(rest.body));
  const total = num(part.body.credit_note.credit_amount) + num(rest.body.credit_note.credit_amount);
  assert.equal(Math.round(total * 100) / 100, RING * 3 - 3000); // exactly what the customer paid, not more
  assert.equal(rest.body.sale.net_total, 0); assert.equal(rest.body.sale.overpaid, RING * 3 - 3000);
  assert.deepEqual(await bulkOf(i1), { pieces: 4, gross: 40, net: 40 });
});

test('collect_balance_mode: after exchange credit and advance, the server collects exactly the remaining balance', async () => {
  const item = await stockBulk(a, null, 5, 50);
  const og = (await a.adminApi.post('/old-gold', { branch_id: a.branch.id, kind: 'EXCHANGE', customer_id: cust.id, location_id: a.wholesale.id,
    items: [{ description: 'Old ring', metal_type: 'GOLD', gross_weight: 5, tested_purity_percent: 90, rate_basis: 'FINE_GRAM', rate_per_gram: 7000 }] })).body;
  await a.adminApi.post(`/customer-advances/${cust.id}`, { branch_id: a.branch.id, amount: 10000, mode: 'CASH' });
  const advBefore = (await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance;
  const s = await sale({ customer_id: cust.id, items: [line(item)], exchange_credits: [{ old_gold_id: og.purchase.id, amount: og.available_credit }], advance_amount: 10000, collect_balance_mode: 'UPI' });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.payment_status, 'PAID'); assert.equal(s.body.settlement.due, 0);
  assert.equal(s.body.settlement.exchange_applied, og.available_credit); assert.equal(s.body.settlement.advance_applied, 10000);
  assert.equal(Math.round(s.body.settlement.paid * 100) / 100, Math.round((RING - og.available_credit - 10000) * 100) / 100);
  assert.equal((await a.adminApi.get(`/customer-advances/${cust.id}`)).body.balance, advBefore - 10000);
  assert.equal((await sale({ items: [line(item)], collect_balance_mode: 'GOLD' })).status, 400);
  // when nothing is left to collect no empty receipt is written
  const og2 = (await a.adminApi.post('/old-gold', { branch_id: a.branch.id, kind: 'EXCHANGE', customer_id: cust.id, location_id: a.wholesale.id,
    items: [{ description: 'Old chain', metal_type: 'GOLD', gross_weight: 20, tested_purity_percent: 91.6, rate_basis: 'FINE_GRAM', rate_per_gram: 7000 }] })).body;
  const full = await sale({ customer_id: cust.id, items: [line(item)], exchange_credits: [{ old_gold_id: og2.purchase.id, amount: RING }], collect_balance_mode: 'CASH' });
  assert.equal(full.body.settlement.payments.length, 0); assert.equal(full.body.payment_status, 'PAID');
});
