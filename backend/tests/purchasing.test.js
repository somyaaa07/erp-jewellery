// Phase 3: suppliers, supplier ledger, payments, raw-metal receipt into a lot, purchase returns.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, db } from './helpers.js';

let a; let b;
before(async () => { await startApp(); a = await seedShop('A'); b = await seedShop('B'); });
after(stopApp);

const mkSupplier = (extra = {}) => a.adminApi.post('/suppliers', { branch_id: a.branch.id, name: 'ABC Bullion Traders', ...extra });
const mkPurchase = (supplier, extra = {}) => a.adminApi.post('/purchases', {
  branch_id: a.branch.id, supplier_id: supplier.id, purchase_date: '2026-10-01', metal_type: 'GOLD',
  gross_weight: 100, tunch_percentage: 99.9, subtotal_amount: 700000, tax_amount: 21000, ...extra,
});
const ledger = async (id) => (await a.adminApi.get(`/suppliers/${id}/ledger`)).body;

test('supplier: auto code, unique code, multiple types, terms, notes, id-format checks', async () => {
  const s1 = await mkSupplier({ supplier_types: ['bullion', 'Raw Gold'], payment_terms: '15 days', notes: 'Pays on Fridays', gstin: '27AAPFU0939F1ZV', pan_number: 'AAPFU0939F' });
  assert.equal(s1.status, 201, JSON.stringify(s1.body));
  assert.match(s1.body.code, /^SUP-\d{6}$/);
  assert.deepEqual(s1.body.supplier_types, ['BULLION', 'RAW_GOLD']);
  assert.equal(s1.body.payment_terms, '15 days');
  assert.equal((await mkSupplier({ code: 'abc-1' })).body.code, 'ABC-1');
  assert.equal((await mkSupplier({ code: 'ABC-1' })).status, 409);
  assert.equal((await mkSupplier({ gstin: 'BAD' })).status, 400);
  assert.equal((await mkSupplier({ pan_number: '123' })).status, 400);
  assert.equal((await mkSupplier({ name: '  ' })).status, 400);
  assert.ok((await a.adminApi.get('/suppliers/types')).body.includes('JOB_WORK'));
});

test('opening balances (money and fine metal) are the start of the derived account', async () => {
  const s = (await mkSupplier({ opening_balance: 5000, opening_metal_balance_fine: 12.5 })).body;
  const l = await ledger(s.id);
  assert.deepEqual(l.balance, { money: 5000, fine_metal: 12.5 });
  assert.equal(l.entries.length, 0);
});

test('purchase -> approve -> partial payment -> final payment; balance is derived and never over-paid', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body; // total 721000
  assert.equal(Number(p.total_amount), 721000);
  assert.equal((await ledger(s.id)).balance.money, 721000);

  assert.equal((await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 0, payment_mode: 'CASH' })).status, 400);
  assert.equal((await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 10, payment_mode: 'BITCOIN' })).status, 400);
  const part = await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 300000, payment_mode: 'BANK_TRANSFER', reference: 'UTR123' });
  assert.equal(part.status, 201);
  assert.equal(part.body.purchase.payment_status, 'PARTIAL');
  assert.equal(part.body.balance.money, 421000);

  const over = await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 421000.01, payment_mode: 'CASH' });
  assert.equal(over.status, 409);
  assert.match(over.body.error, /still due/);
  assert.equal((await ledger(s.id)).balance.money, 421000); // refused payment left nothing behind

  const rest = await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 421000, payment_mode: 'UPI' });
  assert.equal(rest.body.purchase.payment_status, 'PAID');
  assert.equal(rest.body.balance.money, 0);
  const cache = await db.SupplierLedger.findOne({ where: { supplier_id: s.id } });
  assert.equal(Number(cache.currency_balance), 0); // old cached screen value agrees
  assert.equal(Number(cache.pure_metal_balance_24k_grams), 99.9);
});

test('payment idempotency: the same request id never pays twice', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body;
  const body = { amount: 1000, payment_mode: 'CASH', request_id: 'pay-1' };
  const one = await a.adminApi.post(`/purchases/${p.id}/payments`, body);
  const two = await a.adminApi.post(`/purchases/${p.id}/payments`, body);
  assert.equal(one.status, 201); assert.equal(two.status, 200); assert.equal(two.body.replayed, true);
  assert.equal(Number((await db.Purchase.findByPk(p.id)).paid_amount), 1000);
  assert.equal((await a.adminApi.post(`/purchases/${p.id}/payments`, { ...body, amount: 2000 })).status, 409);
});

test('advance to supplier (no purchase) is a credit; adjustments need a reason; ledger has a running balance', async () => {
  const s = (await mkSupplier()).body;
  const adv = await a.adminApi.post(`/suppliers/${s.id}/payments`, { amount: 50000, payment_mode: 'CASH' });
  assert.equal(adv.status, 201); assert.equal(adv.body.entry.entry_type, 'ADVANCE'); assert.equal(adv.body.balance.money, -50000);
  assert.equal((await a.adminApi.post(`/suppliers/${s.id}/adjustments`, { direction: 'CREDIT', amount: 10 })).status, 400);
  const cr = await a.adminApi.post(`/suppliers/${s.id}/adjustments`, { direction: 'CREDIT', amount: 1200.5, reason: 'Making charge correction' });
  assert.equal(cr.status, 201); assert.equal(cr.body.balance.money, -48799.5);
  const l = await ledger(s.id);
  assert.deepEqual(l.entries.map((e) => [e.entry_type, e.running_money]), [['ADVANCE', -50000], ['CREDIT_NOTE', -48799.5]]);
});

test('duplicate supplier invoice number from the same supplier is refused', async () => {
  const s = (await mkSupplier()).body;
  assert.equal((await mkPurchase(s, { supplier_invoice_number: 'INV-77' })).status, 201);
  const dup = await mkPurchase(s, { supplier_invoice_number: 'INV-77' });
  assert.equal(dup.status, 409);
  assert.equal((await mkPurchase((await mkSupplier()).body, { supplier_invoice_number: 'INV-77' })).status, 201); // other supplier is fine
});

test('raw bullion purchase is received into a metal lot once: weight, purity, fine and cost are right', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body;
  const r = await a.adminApi.post(`/purchases/${p.id}/receive-metal`, { location_id: a.wholesale.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(Number(r.body.lot.purity_percent), 99.9);
  assert.equal(Number(r.body.movement.fine_weight), 99.9);
  assert.equal(Number(r.body.lot.cost_per_gram), 7000);
  const lots = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === r.body.lot.id);
  assert.equal(lots.total_gross, 100); assert.equal(lots.total_fine, 99.9);

  assert.equal((await a.adminApi.post(`/purchases/${p.id}/receive-metal`, {})).status, 409);
  // the design-based receipt must not count the same metal again
  const dbl = await a.adminApi.post(`/purchases/${p.id}/receive-into-inventory`, { items: [{ product_master_id: a.ringDesign.id, weight: 100, pieces: 1 }] });
  assert.equal(dbl.status, 409);
  assert.match(dbl.body.error, /twice/);
});

test('cannot receive metal before the tunch is verified', async () => {
  const s = (await mkSupplier()).body;
  const p = (await a.adminApi.post('/purchases', { branch_id: a.branch.id, supplier_id: s.id, purchase_date: '2026-10-01', metal_type: 'GOLD', gross_weight: 10, is_jangad: true, subtotal_amount: 1, tax_amount: 0 })).body;
  assert.equal(p.verification_status, 'PENDING_TUNCH');
  assert.equal((await a.adminApi.post(`/purchases/${p.id}/receive-metal`, {})).status, 409);
  assert.equal((await ledger(s.id)).entries.length, 0); // unverified purchase is not on the account yet
  assert.equal((await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 1, payment_mode: 'CASH' })).status, 409);
});

test('purchase return: partial then full, reverses stock and supplier account, cannot exceed what was received', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body; // 100 g, total 721000
  const rec = (await a.adminApi.post(`/purchases/${p.id}/receive-metal`, { location_id: a.wholesale.id })).body;
  const lotTotal = async () => (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === rec.lot.id).total_gross;

  assert.equal((await a.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 10 })).status, 400); // reason required
  const r1 = await a.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 25, reason: 'Wrong purity on assay' });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.match(r1.body.purchase_return.return_number, /^PR-\d{6}$/);
  assert.equal(Number(r1.body.purchase_return.credit_amount), 180250);
  assert.equal(Number(r1.body.purchase_return.fine_weight), 24.975);
  assert.equal(await lotTotal(), 75);
  let l = await ledger(s.id);
  assert.equal(l.balance.money, 540750); assert.equal(l.balance.fine_metal, 74.925);

  const tooMuch = await a.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 75.001, reason: 'x' });
  assert.equal(tooMuch.status, 409);
  assert.match(tooMuch.body.error, /Only 75.000 g/);

  const r2 = await a.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 75, reason: 'Return the rest' });
  assert.equal(r2.status, 201);
  assert.equal(Number(r2.body.purchase_return.credit_amount), 540750); // remainder - no paisa lost
  assert.equal(await lotTotal(), 0);
  l = await ledger(s.id);
  assert.equal(l.balance.money, 0); assert.equal(l.balance.fine_metal, 0);
  assert.equal((await a.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 0.001, reason: 'x' })).status, 409);
  const listed = (await a.adminApi.get(`/purchases/${p.id}/returns`)).body;
  assert.equal(listed.returns.length, 2); assert.equal(listed.still_returnable, 0);
});

test('purchase return is refused when the metal is no longer in stock; nothing is posted', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body;
  const rec = (await a.adminApi.post(`/purchases/${p.id}/receive-metal`, { location_id: a.wholesale.id })).body;
  // 90 g goes out to a karigar (ledger state change), leaving only 10 g on hand
  const raw = await db.RawMaterial.create({ tenant_id: a.tenant.id, branch_id: a.branch.id, location_id: a.wholesale.id, material_type: 'GOLD', quantity: 0, metal_lot_id: rec.lot.id });
  await db.MetalMovement.create({
    tenant_id: a.tenant.id, branch_id: a.branch.id, lot_id: rec.lot.id, movement_type: 'ISSUE', gross_weight: 90, cost_value: 0,
    from_state: 'AVAILABLE', from_location_id: a.wholesale.id, from_holder_type: 'SHOP', to_state: 'WITH_KARIGAR', to_holder_type: 'KARIGAR', to_holder_ref: 'R',
    idempotency_key: `TEST:${rec.lot.id}`, moved_at: new Date(),
  });
  assert.ok(raw);
  const before = (await ledger(s.id)).entries.length;
  const r = await a.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 50, reason: 'Return' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Not enough GOLD/);
  assert.equal((await ledger(s.id)).entries.length, before);
  assert.equal(await db.PurchaseReturn.count({ where: { purchase_id: p.id } }), 0);
});

test('return idempotency and payment status after a return', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body; // 721000
  await a.adminApi.post(`/purchases/${p.id}/receive-metal`, { location_id: a.wholesale.id });
  await a.adminApi.post(`/purchases/${p.id}/payments`, { amount: 400000, payment_mode: 'CASH' });
  const body = { gross_weight: 50, reason: 'Half back', request_id: 'ret-1' };
  const one = await a.adminApi.post(`/purchases/${p.id}/returns`, body);
  const two = await a.adminApi.post(`/purchases/${p.id}/returns`, body);
  assert.equal(one.status, 201); assert.equal(two.status, 200); assert.equal(two.body.replayed, true);
  assert.equal(await db.PurchaseReturn.count({ where: { purchase_id: p.id } }), 1);
  // net payable is now 360500, so the 400000 already paid covers it: the purchase is PAID and the supplier owes us 39500
  assert.equal((await db.Purchase.findByPk(p.id)).payment_status, 'PAID');
  assert.equal((await ledger(s.id)).balance.money, -39500);
});

test('ledger entries are immutable', async () => {
  const s = (await mkSupplier()).body;
  await mkPurchase(s);
  const e = await db.SupplierLedgerEntry.findOne({ where: { supplier_id: s.id } });
  e.money_amount = 1;
  await assert.rejects(e.save(), /append-only/);
  await assert.rejects(e.destroy(), /append-only/);
  await assert.rejects(db.SupplierLedgerEntry.update({ money_amount: 1 }, { where: { supplier_id: s.id } }), /append-only/);
});

test('shop isolation for suppliers, payments, returns and ledgers', async () => {
  const s = (await mkSupplier()).body;
  const p = (await mkPurchase(s)).body;
  assert.equal((await b.adminApi.get(`/suppliers/${s.id}`)).status, 404);
  assert.equal((await b.adminApi.get(`/suppliers/${s.id}/ledger`)).status, 404);
  assert.equal((await b.adminApi.post(`/suppliers/${s.id}/payments`, { amount: 1, payment_mode: 'CASH' })).status, 404);
  assert.equal((await b.adminApi.post(`/purchases/${p.id}/payments`, { amount: 1, payment_mode: 'CASH' })).status, 404);
  assert.equal((await b.adminApi.post(`/purchases/${p.id}/returns`, { gross_weight: 1, reason: 'x' })).status, 404);
  assert.equal((await b.adminApi.post(`/purchases/${p.id}/receive-metal`, {})).status, 404);
  // branch-locked manager cannot reach a supplier of the other branch
  const other = (await a.adminApi.post('/suppliers', { branch_id: a.otherBranch.id, name: 'Other branch supplier' })).body;
  assert.equal((await a.managerApi.get(`/suppliers/${other.id}`)).status, 404);
});
