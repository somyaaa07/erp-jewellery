// Finished-jewellery stock: every change to an item's stock has a StockMovement row, so the item balance equals the ledger.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, seedPricing, stockBulk, db } from './helpers.js';

let a; let b; let remote; let trayRoot;
const integrity = async (shop = a, branch = a.branch.id) => (await shop.adminApi.get(`/accounting/stock/integrity?branch_id=${branch}`)).body;
const bulk = async (item) => (await db.BulkItem.findOne({ where: { item_id: item.id } })).toJSON();
const num = (x) => Number(x);

before(async () => {
  await startApp();
  a = await seedShop('A'); b = await seedShop('B');
  await seedPricing(a);
  remote = await db.Location.create({ tenant_id: a.tenant.id, branch_id: a.otherBranch.id, name: 'Remote Store', level: 1, storage_type: 'WHOLESALE_STORE', container_type: 'SAFE' });
  trayRoot = await db.Location.create({ tenant_id: a.tenant.id, branch_id: a.branch.id, name: 'Display Trays', level: 1, storage_type: 'TRAY_DISPLAY', container_type: 'SAFE' });
});
after(stopApp);

test('integrity: new stock, merged lots, sales and returns all reconcile with the ledger', async () => {
  const item = await stockBulk(a, null, 6, 60);
  await stockBulk(a, item.ProductMaster ?? await db.ProductMaster.findByPk(item.product_master_id), 4, 40); // merges into the same lot
  assert.deepEqual((await integrity()).mismatches, []);
  const sale = (await a.adminApi.post('/sales', { branch_id: a.branch.id, items: [{ item_id: item.id, source: 'WHOLESALE', quantity: 3 }] })).body;
  assert.equal((await integrity()).ok, true);
  await a.adminApi.post(`/sales/${sale.id}/returns`, { reason: 'x', items: [{ sale_item_id: sale.lines[0].sale_item_id, quantity: 2 }] });
  const r = await integrity();
  assert.equal(r.ok, true, JSON.stringify(r.mismatches));
  assert.ok(r.checked >= 1);
});

test('integrity: a stock adjustment and a lot moved into another box (merge) both keep the ledger whole', async () => {
  const design = await db.ProductMaster.create({ tenant_id: a.tenant.id, category_id: a.ring.id, design_code: 'MRG-1', product_name: 'Merge ring', metal_type: 'GOLD', default_purity: '22K' });
  const boxA = (await a.adminApi.post('/locations', { branch_id: a.branch.id, name: 'Merge Box A', container_type: 'BOX' })).body;
  const boxB = (await a.adminApi.post('/locations', { branch_id: a.branch.id, name: 'Merge Box B', container_type: 'BOX' })).body;
  const place = (box, pieces, weight) => a.adminApi.post(`/locations/${box.id}/place-design`, { product_master_id: design.id, pieces, weight });
  await place(boxA, 3, 30); await place(boxB, 2, 20);
  const lotA = await db.Item.findOne({ where: { tenant_id: a.tenant.id, product_master_id: design.id, location_id: boxA.id } });
  const mv = await a.adminApi.post(`/locations/items/${lotA.id}/move`, { location_id: boxB.id });
  assert.equal(mv.status, 200, JSON.stringify(mv.body)); assert.ok(mv.body.merged_into);
  const r = await integrity();
  assert.equal(r.ok, true, JSON.stringify(r.mismatches));
  const twin = await db.Item.findByPk(mv.body.merged_into);
  assert.deepEqual([num((await bulk(twin)).total_pieces), num((await bulk(twin)).total_gross_weight)], [5, 50]);
  assert.equal((await db.StockMovement.findAll({ where: { item_id: lotA.id, reference_type: 'LOT_MERGE' } })).length, 1);
  const adj = await a.adminApi.post('/stock-adjustments', { branch_id: a.branch.id, item_id: twin.id, physical_quantity: 4, reason: 'Count' });
  assert.equal(adj.status, 201);
  assert.equal((await integrity()).ok, true);
});

test('integrity report catches stock that was changed behind the ledger', async () => {
  const item = await stockBulk(a, null, 5, 50);
  await db.BulkItem.update({ total_pieces: 9 }, { where: { item_id: item.id } }); // a tampered / buggy change with no ledger row
  const r = await integrity();
  assert.equal(r.ok, false);
  const m = r.mismatches.find((x) => x.item_id === item.id);
  assert.equal(m.pieces_on_item, 9); assert.equal(m.pieces_in_ledger, 5);
  await db.BulkItem.update({ total_pieces: 5 }, { where: { item_id: item.id } });
  assert.equal((await integrity()).ok, true);
});

test('transfer between branches: partial split, receive - both branches reconcile and stock is conserved', async () => {
  const item = await stockBulk(a, null, 6, 60);
  const t = await a.adminApi.post('/stock-transfers', { item_id: item.id, to_branch_id: a.otherBranch.id, quantity: 2 });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  let r = await integrity(); assert.equal(r.ok, true, JSON.stringify(r.mismatches)); // in transit: the split belongs to no branch
  assert.equal(num((await bulk(item)).total_pieces), 4);
  assert.equal((await a.adminApi.patch(`/stock-transfers/${t.body.id}/receive`, {})).status, 400); // destination required
  const rc = await a.adminApi.patch(`/stock-transfers/${t.body.id}/receive`, { to_location_id: remote.id });
  assert.equal(rc.status, 200, JSON.stringify(rc.body));
  r = await integrity(); assert.equal(r.ok, true, JSON.stringify(r.mismatches));
  r = await integrity(a, a.otherBranch.id); assert.equal(r.ok, true, JSON.stringify(r.mismatches));
  const arrived = await db.Item.findByPk(t.body.item_id);
  assert.equal(arrived.branch_id, a.otherBranch.id); assert.equal(arrived.status, 'IN_STOCK');
  const rows = await db.StockMovement.findAll({ where: { reference_type: 'STOCK_TRANSFER', reference_id: t.body.id }, raw: true });
  assert.deepEqual(rows.map((x) => [x.movement_type, x.branch_id, num(x.quantity_change), num(x.weight_change)]).sort(), [['TRANSFER_IN', a.otherBranch.id, 2, 20], ['TRANSFER_OUT', a.branch.id, -2, -20]].sort());
});

test('transfer: rejected or cancelled stock returns to the sender exactly, in the item and in the ledger', async () => {
  for (const action of ['reject', 'cancel']) {
    const item = await stockBulk(a, null, 6, 60);
    const t = (await a.adminApi.post('/stock-transfers', { item_id: item.id, to_branch_id: a.otherBranch.id, quantity: 3 })).body;
    assert.equal((await a.adminApi.patch(`/stock-transfers/${t.id}/${action}`, {})).status, 200);
    assert.deepEqual([num((await bulk(item)).total_pieces), num((await bulk(item)).total_gross_weight)], [6, 60]);
    const r = await integrity(); assert.equal(r.ok, true, `${action}: ${JSON.stringify(r.mismatches)}`);
    assert.equal(await db.Item.count({ where: { id: t.item_id } }), 0); // the temporary split item is gone
  }
});

test('transfer of a whole lot and of a tagged piece', async () => {
  const whole = await stockBulk(a, null, 4, 40);
  const t = (await a.adminApi.post('/stock-transfers', { item_id: whole.id, to_branch_id: a.otherBranch.id, quantity: 4 })).body;
  assert.equal((await db.Item.findByPk(whole.id)).status, 'IN_TRANSIT');
  assert.equal((await integrity()).ok, true);
  await a.adminApi.patch(`/stock-transfers/${t.id}/receive`, { to_location_id: remote.id });
  assert.equal((await integrity(a, a.otherBranch.id)).ok, true);
  assert.equal((await integrity()).ok, true);
  // and back again: cancel of a whole-lot transfer
  const w2 = await stockBulk(a, null, 3, 30);
  const t2 = (await a.adminApi.post('/stock-transfers', { item_id: w2.id, to_branch_id: a.otherBranch.id, quantity: 3 })).body;
  await a.adminApi.patch(`/stock-transfers/${t2.id}/cancel`, {});
  assert.equal((await db.Item.findByPk(w2.id)).status, 'IN_STOCK'); assert.equal((await integrity()).ok, true);
  // tagged piece
  await db.PurityMaster.create({ tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: '22K', fineness_percent: 91.6 });
  await db.PurityMaster.create({ tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: '24K', fineness_percent: 99.9 });
  const k = (await a.adminApi.post('/karigars', { branch_id: a.branch.id, name: 'K' })).body;
  const lot = (await a.adminApi.post('/metal-lots', { branch_id: a.branch.id, metal_type: 'GOLD', purity_code: '24K', gross_weight: 20, location_id: a.wholesale.id })).body.lot;
  const iss = (await a.adminApi.post('/karigars/issues', { branch_id: a.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: 10, from_location_id: a.wholesale.id })).body;
  const piece = (await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [{ product_master_id: a.necklaceDesign.id, gross_weight: 8, purity: '22K', location_id: a.wholesale.id }] })).body.items[0];
  const tp = (await a.adminApi.post('/stock-transfers', { item_id: piece.id, to_branch_id: a.otherBranch.id })).body;
  assert.equal((await integrity()).ok, true);
  await a.adminApi.patch(`/stock-transfers/${tp.id}/receive`, { to_location_id: remote.id });
  assert.equal((await integrity(a, a.otherBranch.id)).ok, true, JSON.stringify((await integrity(a, a.otherBranch.id)).mismatches));
  assert.equal((await integrity()).ok, true);
});

test('transfer with tray pieces: tray stock that travels comes back on rejection (it used to be lost)', async () => {
  const item = await stockBulk(a, null, 6, 60);
  const mt = await a.adminApi.post(`/items/${item.id}/move-to-tray`, { quantity_pieces: 2, weight_grams: 20 });
  assert.equal(mt.status, 200, JSON.stringify(mt.body));
  const before = await bulk(item);
  assert.deepEqual([num(before.total_pieces), num(before.tray_pieces)], [4, 2]);
  assert.equal((await integrity()).ok, true);
  const t = (await a.adminApi.post('/stock-transfers', { item_id: item.id, to_branch_id: a.otherBranch.id, quantity: 3 })).body;
  assert.equal((await integrity()).ok, true, JSON.stringify((await integrity()).mismatches));
  await a.adminApi.patch(`/stock-transfers/${t.id}/reject`, {});
  const after = await bulk(item);
  assert.deepEqual([num(after.total_pieces), num(after.tray_pieces)], [4, 2]); // nothing lost
  assert.equal((await integrity()).ok, true, JSON.stringify((await integrity()).mismatches));
});

test('stock integrity is shop-scoped', async () => {
  await stockBulk(a, null, 2, 20);
  assert.equal((await b.adminApi.get(`/accounting/stock/integrity?branch_id=${b.branch.id}`)).body.checked, 0);
  assert.equal((await b.adminApi.get(`/accounting/stock/integrity?branch_id=${a.branch.id}`)).status, 403);
});

test('daily stock report: merging lots or rejecting a transfer does not inflate "additions"; transfers out reduce closing; tray moves net to zero', async () => {
  const shop = await seedShop('DR'); await seedPricing(shop);
  const remoteLoc = await db.Location.create({ tenant_id: shop.tenant.id, branch_id: shop.otherBranch.id, name: 'Remote', level: 1, storage_type: 'WHOLESALE_STORE', container_type: 'SAFE' });
  await db.Location.create({ tenant_id: shop.tenant.id, branch_id: shop.branch.id, name: 'Trays', level: 1, storage_type: 'TRAY_DISPLAY', container_type: 'SAFE' });
  const today = new Date().toISOString().slice(0, 10);
  const report = async () => { const r = (await shop.adminApi.get(`/daily-stock-report?branch_id=${shop.branch.id}&date=${today}`)).body; return r.lines.find((l) => l.category_name === 'Rings') || {}; };

  const item = await stockBulk(shop, null, 10, 100); // addition 100
  let l = await report(); assert.equal(l.addition_weight, 100); assert.equal(l.closing_weight, 100);
  const box = (await shop.adminApi.post('/locations', { branch_id: shop.branch.id, name: 'Other Box', container_type: 'BOX' })).body;
  const design = await db.ProductMaster.findByPk(item.product_master_id);
  await shop.adminApi.post(`/locations/${box.id}/place-design`, { product_master_id: design.id, pieces: 1, weight: 10 }); // addition 10 more
  const lotB = await db.Item.findOne({ where: { tenant_id: shop.tenant.id, product_master_id: design.id, location_id: box.id } });
  await shop.adminApi.post(`/locations/items/${lotB.id}/move`, { location_id: shop.wholesale.id }); // merge: stock only moves between lots
  l = await report(); assert.equal(l.addition_weight, 110); assert.equal(l.closing_weight, 110);

  const t = (await shop.adminApi.post('/stock-transfers', { item_id: item.id, to_branch_id: shop.otherBranch.id, quantity: 4 })).body;
  l = await report(); assert.equal(l.closing_weight, 110 - 40); // 4 pieces of ~10 g are in transit: not in this branch's stock
  await shop.adminApi.patch(`/stock-transfers/${t.id}/reject`, {});
  l = await report(); assert.equal(l.closing_weight, 110); assert.equal(l.addition_weight, 110); // returned stock is not a new addition
  const moved = await shop.adminApi.post(`/items/${item.id}/move-to-tray`, { quantity_pieces: 2, weight_grams: 20 });
  assert.equal(moved.status, 200);
  l = await report(); assert.equal(l.closing_weight, 110 - 20); assert.equal(l.tray_weight, 20); // the tray bucket is reported separately, not double counted
  assert.ok(remoteLoc.id);
  assert.equal((await shop.adminApi.get(`/accounting/stock/integrity?branch_id=${shop.branch.id}`)).body.ok, true);
});
