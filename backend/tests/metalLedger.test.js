// Phase 2: raw-metal lots and the append-only movement ledger, through the real API.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, db } from './helpers.js';

let a; let b;
before(async () => {
  await startApp();
  a = await seedShop('A'); b = await seedShop('B');
  await db.PurityMaster.create({ tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: '22K', fineness_percent: 91.6 });
  await db.PurityMaster.create({ tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: '24K', fineness_percent: 99.9 });
});
after(stopApp);

const mkLot = (extra = {}) => a.adminApi.post('/metal-lots', {
  branch_id: a.branch.id, metal_type: 'GOLD', material_class: 'BULLION', purity_code: '24K', gross_weight: 100,
  cost_per_gram: 7000, location_id: a.wholesale.id, ...extra,
});
const balances = async (q = '') => (await a.adminApi.get(`/metal-lots/balances?branch_id=${a.branch.id}${q}`)).body;

test('bullion lot: 100 g of 24K (99.9%) holds 99.900 g fine, at cost, in AVAILABLE', async () => {
  const r = await mkLot();
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.lot.lot_no, /^LOT-\d{6}$/);
  assert.equal(Number(r.body.lot.purity_percent), 99.9);
  assert.equal(Number(r.body.opening_movement.fine_weight), 99.9);
  assert.equal(Number(r.body.opening_movement.cost_value), 700000);
  const byState = await balances('&group_by=state');
  assert.equal(byState.find((x) => x.key === 'AVAILABLE').gross_weight, 100);
});

test('purity is never guessed from the label: unknown label has no percent and no fine weight', async () => {
  const r = await mkLot({ purity_code: '916HM', gross_weight: 10 });
  assert.equal(r.body.lot.purity_percent, null);
  assert.equal(r.body.opening_movement.fine_weight, null);
  const explicit = await mkLot({ purity_code: '916HM', purity_percent: 91.6, gross_weight: 10 });
  assert.equal(Number(explicit.body.opening_movement.fine_weight), 9.16);
});

test('state change keeps ownership with the shop and splits the balance by state', async () => {
  const lot = (await mkLot({ gross_weight: 50 })).body.lot;
  const r = await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, { from_state: 'AVAILABLE', to_state: 'QUARANTINED', gross_weight: 20, from_location_id: a.wholesale.id, to_location_id: a.wholesale.id, reason: 'Needs assay' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.movement.movement_type, 'STATE_CHANGE');
  const lots = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body;
  const mine = lots.find((l) => l.id === lot.id);
  assert.equal(mine.total_gross, 50);
  const q = mine.buckets.find((x) => x.state === 'QUARANTINED');
  assert.equal(q.gross, 20); assert.equal(q.holder_type, 'SHOP');
  // the by-hand endpoint refuses states that also change who holds the metal
  const bad = await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, { to_state: 'WITH_KARIGAR', gross_weight: 1, from_location_id: a.wholesale.id });
  assert.equal(bad.status, 400);
});

test('cannot move more than the bucket holds; ledger unchanged after refusal', async () => {
  const lot = (await mkLot({ gross_weight: 10 })).body.lot;
  const before = (await a.adminApi.get(`/metal-lots/${lot.id}/movements`)).body.movements.length;
  const r = await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, { to_state: 'RESERVED', gross_weight: 10.001, from_location_id: a.wholesale.id, to_location_id: a.wholesale.id });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Not enough GOLD/);
  assert.equal((await a.adminApi.get(`/metal-lots/${lot.id}/movements`)).body.movements.length, before);
  assert.equal((await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, { to_state: 'RESERVED', gross_weight: 0, from_location_id: a.wholesale.id })).status, 400);
  assert.equal((await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, { to_state: 'RESERVED', gross_weight: -5, from_location_id: a.wholesale.id })).status, 400);
});

test('idempotency: the same request id posts once and replays; reusing it for something else is refused', async () => {
  const lot = (await mkLot({ gross_weight: 30 })).body.lot;
  const body = { to_state: 'RESERVED', gross_weight: 5, from_location_id: a.wholesale.id, to_location_id: a.wholesale.id, request_id: 'abc-123' };
  const first = await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, body);
  const again = await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, body);
  assert.equal(first.status, 201); assert.equal(again.status, 200); assert.equal(again.body.replayed, true);
  assert.equal(again.body.movement.id, first.body.movement.id);
  const reserved = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === lot.id).buckets.find((x) => x.state === 'RESERVED');
  assert.equal(reserved.gross, 5); // not 10
  const clash = await a.adminApi.post(`/metal-lots/${lot.id}/transfer`, { ...body, gross_weight: 7 });
  assert.equal(clash.status, 409);
});

test('ledger rows are immutable: edit and delete are refused at the model level', async () => {
  const lot = (await mkLot({ gross_weight: 5 })).body.lot;
  const m = await db.MetalMovement.findOne({ where: { lot_id: lot.id } });
  m.gross_weight = 999;
  await assert.rejects(m.save(), /append-only/);
  await assert.rejects(m.destroy(), /append-only/);
  await assert.rejects(db.MetalMovement.update({ gross_weight: 1 }, { where: { lot_id: lot.id } }), /append-only/);
  await assert.rejects(db.MetalMovement.destroy({ where: { lot_id: lot.id } }), /append-only/);
});

test('adjustment needs a reason; reversal restores the balance once and is itself not reversible', async () => {
  const lot = (await mkLot({ gross_weight: 40 })).body.lot;
  assert.equal((await a.adminApi.post(`/metal-lots/${lot.id}/adjust`, { gross_weight_change: -2, location_id: a.wholesale.id })).status, 400);
  const adj = await a.adminApi.post(`/metal-lots/${lot.id}/adjust`, { gross_weight_change: -2, location_id: a.wholesale.id, reason: 'Stock-take shortage' });
  assert.equal(adj.status, 201);
  const total = async () => (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === lot.id).total_gross;
  assert.equal(await total(), 38);
  const rev = await a.adminApi.post(`/metal-lots/movements/${adj.body.movement.id}/reverse`, { reason: 'Counted wrong' });
  assert.equal(rev.status, 201, JSON.stringify(rev.body));
  assert.equal(await total(), 40);
  const twice = await a.adminApi.post(`/metal-lots/movements/${adj.body.movement.id}/reverse`, { reason: 'again' });
  assert.equal(twice.status, 200); assert.equal(twice.body.replayed, true);
  assert.equal(await total(), 40);
  assert.equal((await a.adminApi.post(`/metal-lots/movements/${rev.body.movement.id}/reverse`, { reason: 'x' })).status, 409);
});

test('fine weight stays correct across purities: 24K and 22K lots are reported separately', async () => {
  const fresh = await seedShop('P');
  await db.PurityMaster.create({ tenant_id: fresh.tenant.id, metal_type: 'GOLD', purity_code: '22K', fineness_percent: 91.6 });
  await db.PurityMaster.create({ tenant_id: fresh.tenant.id, metal_type: 'GOLD', purity_code: '24K', fineness_percent: 99.9 });
  const mk = (code, g) => fresh.adminApi.post('/metal-lots', { branch_id: fresh.branch.id, metal_type: 'GOLD', purity_code: code, gross_weight: g, location_id: fresh.wholesale.id });
  await mk('24K', 100); await mk('22K', 100);
  const rows = (await fresh.adminApi.get(`/metal-lots/balances?branch_id=${fresh.branch.id}&group_by=purity`)).body;
  assert.deepEqual(rows.map((r) => [r.key, r.gross_weight, r.fine_weight]).sort(), [['GOLD 22K', 100, 91.6], ['GOLD 24K', 100, 99.9]]);
  const all = (await fresh.adminApi.get(`/metal-lots/balances?branch_id=${fresh.branch.id}&group_by=metal`)).body;
  assert.equal(all[0].gross_weight, 200); assert.equal(all[0].fine_weight, 191.5); // not 200
  const byLoc = (await fresh.adminApi.get(`/metal-lots/balances?branch_id=${fresh.branch.id}&group_by=location`)).body;
  assert.equal(byLoc[0].key, String(fresh.wholesale.id));
});

test('shop isolation: another shop cannot see, move or reverse this shop\'s lots', async () => {
  const lot = (await mkLot({ gross_weight: 8 })).body.lot;
  assert.equal((await b.adminApi.get(`/metal-lots/${lot.id}/movements`)).status, 404);
  assert.equal((await b.adminApi.post(`/metal-lots/${lot.id}/transfer`, { to_state: 'RESERVED', gross_weight: 1 })).status, 404);
  const mv = await db.MetalMovement.findOne({ where: { lot_id: lot.id } });
  assert.equal((await b.adminApi.post(`/metal-lots/movements/${mv.id}/reverse`, { reason: 'x' })).status, 404);
  assert.equal((await b.adminApi.get(`/metal-lots?branch_id=${b.branch.id}`)).body.some((l) => l.id === lot.id), false);
  // location of another shop
  const foreignLoc = await db.Location.create({ tenant_id: b.tenant.id, branch_id: b.branch.id, name: 'F', level: 1, container_type: 'SAFE' });
  assert.equal((await mkLot({ location_id: foreignLoc.id })).status, 404);
  // branch-locked manager cannot touch the other branch's lots
  const otherBranchLot = await a.adminApi.post('/metal-lots', { branch_id: a.otherBranch.id, metal_type: 'GOLD', gross_weight: 3, purity_percent: 99.9 });
  assert.equal(otherBranchLot.status, 201);
  assert.equal((await a.managerApi.get(`/metal-lots/${otherBranchLot.body.lot.id}/movements`)).status, 404);
});

test('raw material -> ledger: add, issue to karigar, cancel returns it, receive closes it; reconciliation stays clean', async () => {
  const raw = (await a.adminApi.post('/raw-materials', { branch_id: a.branch.id, material_type: 'GOLD', purity: '24K', quantity: 100, location_id: a.wholesale.id })).body;
  assert.ok(raw.metal_lot_id);
  const state = async () => {
    const rows = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === raw.metal_lot_id).buckets;
    const g = (s) => rows.find((x) => x.state === s)?.gross || 0;
    return { available: g('AVAILABLE'), karigar: g('WITH_KARIGAR') };
  };
  assert.deepEqual(await state(), { available: 100, karigar: 0 });

  const order = (await a.adminApi.post('/manufacturing', { branch_id: a.branch.id, karigar_name: 'Ramesh', product_master_id: a.ringDesign.id, issued_weight: 60, raw_material_id: raw.id })).body;
  assert.deepEqual(await state(), { available: 40, karigar: 60 });
  const heldBy = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === raw.metal_lot_id).buckets.find((x) => x.state === 'WITH_KARIGAR');
  assert.equal(heldBy.holder_type, 'KARIGAR'); assert.equal(heldBy.holder_ref, 'Ramesh');

  // cannot issue more than is available
  const tooMuch = await a.adminApi.post('/manufacturing', { branch_id: a.branch.id, karigar_name: 'Ramesh', product_master_id: a.ringDesign.id, issued_weight: 41, raw_material_id: raw.id });
  assert.equal(tooMuch.status, 400);
  assert.deepEqual(await state(), { available: 40, karigar: 60 });

  assert.equal((await a.adminApi.patch(`/manufacturing/${order.id}/cancel`)).status, 200);
  assert.deepEqual(await state(), { available: 100, karigar: 0 });

  const order2 = (await a.adminApi.post('/manufacturing', { branch_id: a.branch.id, karigar_name: 'Suresh', product_master_id: a.ringDesign.id, issued_weight: 30, raw_material_id: raw.id })).body;
  const recv = await a.adminApi.patch(`/manufacturing/${order2.id}/receive`, { received_weight: 29.5, location_id: a.wholesale.id, received_pieces: 3 });
  assert.equal(recv.status, 200, JSON.stringify(recv.body));
  assert.deepEqual(await state(), { available: 70, karigar: 0 });

  const rec = (await a.adminApi.get(`/metal-lots/reconciliation?branch_id=${a.branch.id}`)).body;
  assert.equal(rec.ok, true, JSON.stringify(rec));
});

test('raw material adjust goes through the ledger and cannot go negative', async () => {
  const raw = (await a.adminApi.post('/raw-materials', { branch_id: a.branch.id, material_type: 'SILVER', purity: '92.5', purity_percent: 92.5, quantity: 10, location_id: a.wholesale.id })).body;
  assert.equal((await a.adminApi.patch(`/raw-materials/${raw.id}/adjust`, { quantity_change: 5, reason: 'Found more' })).status, 200);
  assert.equal((await a.adminApi.patch(`/raw-materials/${raw.id}/adjust`, { quantity_change: -20 })).status, 400);
  const lot = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === raw.metal_lot_id);
  assert.equal(lot.total_gross, 15);
  assert.equal(Number((await db.RawMaterial.findByPk(raw.id)).quantity), 15);
});

test('reconciliation reports (never hides) a cached quantity that disagrees with the ledger', async () => {
  const raw = (await a.adminApi.post('/raw-materials', { branch_id: a.branch.id, material_type: 'GOLD', purity: '24K', quantity: 10, location_id: a.wholesale.id })).body;
  await db.RawMaterial.update({ quantity: 12 }, { where: { id: raw.id } }); // simulate a bad manual edit
  const rec = (await a.adminApi.get(`/metal-lots/reconciliation?branch_id=${a.branch.id}`)).body;
  assert.equal(rec.ok, false);
  const m = rec.mismatches.find((x) => x.raw_material_id === raw.id);
  assert.equal(m.difference, 2);
});
