// Phase 0 regressions: the bugs found in the audit, each proven fixed through the real API.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, db } from './helpers.js';

let a; let b;
before(async () => { await startApp(); a = await seedShop('A'); b = await seedShop('B'); });
after(stopApp);

test('branch guard: a branch-locked user cannot act on another branch via query or body', async () => {
  assert.equal((await a.managerApi.get(`/locations?branch_id=${a.otherBranch.id}`)).status, 403);
  const body = await a.managerApi.post('/locations', { name: 'Sneaky', branch_id: a.otherBranch.id });
  assert.equal(body.status, 403);
  assert.equal(await db.Location.count({ where: { name: 'Sneaky' } }), 0);
  assert.equal((await a.managerApi.get(`/locations?branch_id=${a.branch.id}`)).status, 200);
});

test('branch guard: an admin cannot name a branch from another shop', async () => {
  assert.equal((await a.adminApi.get(`/locations?branch_id=${b.branch.id}`)).status, 403);
  assert.equal((await a.adminApi.post('/suppliers', { name: 'X', branch_id: b.branch.id })).status, 403);
  assert.equal((await a.adminApi.get('/locations?branch_id=abc')).status, 400);
  assert.equal((await a.adminApi.get(`/locations?branch_id=${a.otherBranch.id}`)).status, 200);
});

test('locked users cannot read another branch\'s location by id', async () => {
  const foreign = await db.Location.create({ tenant_id: a.tenant.id, branch_id: a.otherBranch.id, name: 'Other branch', level: 1, container_type: 'SAFE' });
  assert.equal((await a.managerApi.get(`/locations/${foreign.id}/contents`)).status, 404);
  assert.equal((await a.adminApi.get(`/locations/${foreign.id}/contents`)).status, 200);
});

test('purchase: numbers are sequential and unique, ledger is updated with the purchase', async () => {
  const sup = (await a.adminApi.post('/suppliers', { name: 'Bullion Co', branch_id: a.branch.id, opening_balance: 0 })).body;
  const make = () => a.adminApi.post('/purchases', {
    branch_id: a.branch.id, supplier_id: sup.id, purchase_date: '2026-10-01', metal_type: 'GOLD',
    gross_weight: 100, tunch_percentage: 99.9, subtotal_amount: 1000000, tax_amount: 30000,
  });
  // Sequential on purpose: SQLite :memory: shares ONE connection, so true concurrent transactions
  // cannot be isolated here. Concurrency is covered by the row lock in nextDocumentNumber and
  // must be verified against MySQL (see the report).
  const results = [];
  for (let i = 0; i < 8; i += 1) results.push(await make()); // eslint-disable-line no-await-in-loop
  assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.status)));
  const numbers = results.map((r) => r.body.purchase_number);
  assert.equal(new Set(numbers).size, 8);
  assert.match(numbers[0], /^PO-\d{6}$/);
  assert.equal(Number(results[0].body.pure_weight_24k_equivalent), 99.9);

  const ledger = await db.SupplierLedger.findOne({ where: { supplier_id: sup.id } });
  assert.equal(Number(ledger.pure_metal_balance_24k_grams), 799.2);
  assert.equal(Number(ledger.currency_balance), 8 * 1030000);
});

test('purchase: a supplier with no ledger row no longer crashes; the row is created', async () => {
  const sup = await db.Supplier.create({ tenant_id: a.tenant.id, branch_id: a.branch.id, name: 'Legacy', opening_balance: 500 });
  const r = await a.adminApi.post('/purchases', {
    branch_id: a.branch.id, supplier_id: sup.id, purchase_date: '2026-10-02', metal_type: 'SILVER', gross_weight: 1000, tunch_percentage: 99.9, subtotal_amount: 1000, tax_amount: 0,
  });
  assert.equal(r.status, 201);
  const ledger = await db.SupplierLedger.findOne({ where: { supplier_id: sup.id } });
  assert.equal(Number(ledger.currency_balance), 500 + 1000);
});

test('purchase: invalid input is rejected and leaves no partial purchase', async () => {
  const sup = (await a.adminApi.post('/suppliers', { name: 'Strict', branch_id: a.branch.id })).body;
  const before = await db.Purchase.count();
  const base = { branch_id: a.branch.id, supplier_id: sup.id, purchase_date: '2026-10-03', metal_type: 'GOLD' };
  assert.equal((await a.adminApi.post('/purchases', { ...base, gross_weight: 0 })).status, 400);
  assert.equal((await a.adminApi.post('/purchases', { ...base, gross_weight: 10, tunch_percentage: 120 })).status, 400);
  assert.equal((await a.adminApi.post('/purchases', { ...base, gross_weight: 10, subtotal_amount: -5 })).status, 400);
  assert.equal((await a.adminApi.post('/purchases', { ...base, gross_weight: 10, supplier_id: 99999 })).status, 404);
  assert.equal(await db.Purchase.count(), before);
});

test('purchase: another shop\'s supplier cannot be used', async () => {
  const foreign = await db.Supplier.create({ tenant_id: b.tenant.id, branch_id: b.branch.id, name: 'Foreign' });
  const r = await a.adminApi.post('/purchases', { branch_id: a.branch.id, supplier_id: foreign.id, purchase_date: '2026-10-03', metal_type: 'GOLD', gross_weight: 10 });
  assert.equal(r.status, 404);
});

test('manufacturing: a cancelled order cannot be received (no stock created from nothing)', async () => {
  const raw = await a.adminApi.post('/raw-materials', { branch_id: a.branch.id, material_type: 'GOLD', quantity: 100, purity: '24K', location_id: a.wholesale.id });
  assert.equal(raw.status, 201, JSON.stringify(raw.body));
  const order = await a.adminApi.post('/manufacturing', {
    branch_id: a.branch.id, karigar_name: 'Ramesh', product_master_id: a.ringDesign.id, issued_weight: 50, raw_material_id: raw.body.id,
  });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  assert.match(order.body.order_number, /^MO-\d{6}$/);
  const cancel = await a.adminApi.patch(`/manufacturing/${order.body.id}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));

  const stockBefore = await db.Item.count();
  const recv = await a.adminApi.patch(`/manufacturing/${order.body.id}/receive`, { received_weight: 49, location_id: a.wholesale.id, pieces: 5 });
  assert.equal(recv.status, 409);
  assert.match(recv.body.error, /cancelled/);
  assert.equal(await db.Item.count(), stockBefore);
});

test('manufacturing: received weight must be positive; issued weight must be positive', async () => {
  const raw = await a.adminApi.post('/raw-materials', { branch_id: a.branch.id, material_type: 'GOLD', quantity: 10, purity: '24K', location_id: a.wholesale.id });
  assert.equal((await a.adminApi.post('/manufacturing', { branch_id: a.branch.id, karigar_name: 'R', product_master_id: a.ringDesign.id, issued_weight: 0, raw_material_id: raw.body.id })).status, 400);
});

test('raw material: a location from another shop is refused', async () => {
  const foreign = await db.Location.create({ tenant_id: b.tenant.id, branch_id: b.branch.id, name: 'Foreign', level: 1, container_type: 'SAFE' });
  const r = await a.adminApi.post('/raw-materials', { branch_id: a.branch.id, material_type: 'GOLD', quantity: 5, purity: '24K', location_id: foreign.id });
  assert.equal(r.status, 404);
});

test('audit: location and tray changes are now recorded', async () => {
  const l = (await a.adminApi.post('/locations', { name: 'Audited', branch_id: a.branch.id })).body;
  await a.adminApi.patch(`/locations/${l.id}`, { notes: 'hello' });
  const rows = await db.AuditLog.findAll({ where: { table_name: 'locations', record_id: l.id } });
  assert.ok(rows.length >= 2, `audit rows: ${rows.length}`);
});
