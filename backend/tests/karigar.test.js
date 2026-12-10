// Phase 4: karigar master, challans, receipts + fine-metal reconciliation, settlement, piece issues.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, db } from './helpers.js';

let a; let b;
before(async () => {
  await startApp();
  a = await seedShop('A'); b = await seedShop('B');
  for (const [code, pct] of [['24K', 99.9], ['22K', 91.6]]) {
    await db.PurityMaster.create({ tenant_id: a.tenant.id, metal_type: 'GOLD', purity_code: code, fineness_percent: pct });
  }
});
after(stopApp);

const mkKarigar = (extra = {}) => a.adminApi.post('/karigars', {
  branch_id: a.branch.id, name: 'Ramesh Soni', specialization: 'Rings', labour_rate: 300, labour_rate_type: 'PER_GRAM',
  wastage_percent: 2, max_loss_percent: 0.5, ...extra,
});
const mkLot = async (g = 100) => (await a.adminApi.post('/metal-lots', {
  branch_id: a.branch.id, metal_type: 'GOLD', material_class: 'BULLION', purity_code: '24K', gross_weight: g, cost_per_gram: 7000, location_id: a.wholesale.id,
})).body.lot;
const issue = async (k, lot, g = 100, extra = {}) => (await a.adminApi.post('/karigars/issues', {
  branch_id: a.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: g, from_location_id: a.wholesale.id, ...extra,
})).body;
const piece = (gross, extra = {}) => ({ product_master_id: a.ringDesign.id, gross_weight: gross, purity: '22K', location_id: a.wholesale.id, ...extra });
const held = async (k) => {
  const r = (await a.adminApi.get(`/karigars/metal-report?branch_id=${a.branch.id}`)).body;
  return r.rows.find((x) => x.karigar_id === k.id);
};
const ledger = async (k) => (await a.adminApi.get(`/karigars/${k.id}/ledger`)).body;

test('master: auto/unique code, rates, wastage and loss terms, opening balances; bad input refused', async () => {
  const r = await mkKarigar({ opening_balance: 1000, opening_metal_balance_fine: 2.5, payment_terms: 'Weekly' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.code, /^KAR-\d{6}$/);
  assert.equal(Number(r.body.wastage_percent), 2);
  assert.deepEqual((await ledger(r.body)).balance, { money: 1000, fine_metal: 2.5 });
  assert.equal((await mkKarigar({ code: 'k-1' })).body.code, 'K-1');
  assert.equal((await mkKarigar({ code: 'K-1' })).status, 409);
  assert.equal((await mkKarigar({ name: ' ' })).status, 400);
  assert.equal((await mkKarigar({ labour_rate_type: 'MONTHLY' })).status, 400);
  assert.equal((await mkKarigar({ wastage_percent: 150 })).status, 400);
});

test('challan: bulk issue moves metal to the karigar, keeps ownership, records fine and agreed terms', async () => {
  const k = (await mkKarigar()).body; const lot = await mkLot(100);
  const i = await a.adminApi.post('/karigars/issues', { branch_id: a.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: 60, from_location_id: a.wholesale.id, expected_designs: 'Rings, chains', expected_pieces: 12, expected_return_date: '2026-11-15' });
  assert.equal(i.status, 201, JSON.stringify(i.body));
  assert.match(i.body.challan_number, /^KI-\d{6}$/);
  assert.equal(Number(i.body.fine_weight), 59.94);
  assert.equal(Number(i.body.agreed_labour_rate), 300); assert.equal(Number(i.body.agreed_wastage_percent), 2);
  const lots = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === lot.id);
  assert.equal(lots.total_gross, 100); // nothing left the books
  assert.equal(lots.buckets.find((x) => x.state === 'AVAILABLE').gross, 40);
  const w = lots.buckets.find((x) => x.state === 'WITH_KARIGAR');
  assert.equal(w.gross, 60); assert.equal(w.holder_type, 'KARIGAR');
  assert.equal((await ledger(k)).balance.fine_metal, 59.94);
  assert.equal((await a.adminApi.post('/karigars/issues', { branch_id: a.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: 40.001, from_location_id: a.wholesale.id })).status, 409);
  // the agreed terms are a snapshot: changing the master later does not rewrite the challan
  await a.adminApi.patch(`/karigars/${k.id}`, { labour_rate: 999 });
  assert.equal(Number((await a.adminApi.get(`/karigars/issues/${i.body.id}`)).body.issue.agreed_labour_rate), 300);
});

test('receipt: 24K gold becomes 22K jewellery - alloy does not hide a shortage, balance reconciles to zero', async () => {
  const k = (await mkKarigar()).body; const lot = await mkLot(100);
  const iss = await issue(k, lot, 100); // 99.900 g fine
  // 90 g of 22K rings (82.44 g fine) + 5 g scrap at 90% (4.5 g fine) + 20 g alloy added, 1.5 loss? 82.44+4.5=86.94 -> 12.96 outstanding
  const r1 = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, {
    pieces: [piece(60, { stone_weight: 0 }), piece(30, { stone_weight: 0 })], scrap: { gross_weight: 5, purity_percent: 90, location_id: a.wholesale.id }, alloy_added_gross: 20,
  });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(Number(r1.body.receipt.finished_fine), 82.44);
  assert.equal(Number(r1.body.receipt.scrap_fine), 4.5);
  assert.equal(Number(r1.body.receipt.alloy_added_gross), 20);
  assert.equal(r1.body.issue.status, 'PARTIAL');
  assert.equal(Math.round(r1.body.outstanding_fine * 1000) / 1000, 12.96); // the missing fine is still the karigar's liability
  assert.equal(r1.body.items.length, 2);
  assert.ok(Math.abs((await held(k)).difference_fine) <= 0.002); // ledger == challans, within the 1 mg rounding of per-movement fine weights

  // the rest: 14.14 g of 22K = 12.95 fine ... then close the last 0.01 g as approved loss within tolerance
  const r2 = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [piece(14.127)], approved_loss_fine: 0.02, loss_reason: 'Filing dust' });
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  assert.equal(r2.body.issue.status, 'CLOSED');
  assert.equal(Number(r2.body.issue.outstanding_fine), 0);
  const l = await ledger(k);
  assert.equal(l.balance.fine_metal, 0); // karigar owes no metal
  const rep = (await a.adminApi.get(`/karigars/metal-report?branch_id=${a.branch.id}`)).body;
  assert.equal(rep.rows.find((x) => x.karigar_id === k.id), undefined); // nothing held any more
  assert.equal((await a.adminApi.get(`/metal-lots/reconciliation?branch_id=${a.branch.id}`)).body.negative_buckets.length, 0);
  // scrap came back as its own SCRAP lot at its own purity
  const scrapLot = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((x) => x.material_class === 'SCRAP');
  assert.equal(scrapLot.total_gross, 5); assert.equal(scrapLot.total_fine, 4.5);
});

test('receipt cannot account for more fine than is outstanding (alloy is not gold)', async () => {
  const k = (await mkKarigar()).body; const lot = await mkLot(100);
  const iss = await issue(k, lot, 10); // 9.99 fine
  const r = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [piece(12)] }); // 12 g of 22K = 10.992 fine
  assert.equal(r.status, 409);
  assert.match(r.body.error, /alloy is not fine metal/);
  assert.equal(Number((await a.adminApi.get(`/karigars/issues/${iss.id}`)).body.issue.outstanding_fine), 9.99);
  assert.equal(await db.Item.count({ where: { source_reference_id: iss.id, source_type: 'MANUFACTURING' } }), 0); // no stock created
});

test('loss: up to the tolerance is allowed with a reason; above it needs a manager, and a salesman-level role cannot approve', async () => {
  const k = (await mkKarigar({ max_loss_percent: 0.5 })).body; const lot = await mkLot(100);
  const iss = await issue(k, lot, 100); // tolerated 0.4995 g
  assert.equal((await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { approved_loss_fine: 0.3 })).status, 400); // reason needed
  const ok = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { approved_loss_fine: 0.3, loss_reason: 'Melting loss' });
  assert.equal(ok.status, 201);
  const over = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { approved_loss_fine: 0.3, loss_reason: 'More loss' });
  assert.equal(over.status, 409); assert.match(over.body.error, /manager must approve/);
  const approved = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { approved_loss_fine: 0.3, loss_reason: 'More loss', approve_over_tolerance: true });
  assert.equal(approved.status, 201);
  assert.ok(approved.body.receipt.loss_approved_by);
  // loss is a write-off of fine metal: karigar liability falls, stock is consumed, never silently
  assert.equal((await ledger(k)).entries.filter((e) => e.entry_type === 'LOSS_WRITEOFF').length, 2);
});

test('commercial wastage and labour are separate from loss: wastage lowers the metal he owes, labour raises what we owe him', async () => {
  const k = (await mkKarigar({ labour_rate: 300, labour_rate_type: 'PER_GRAM', wastage_percent: 2 })).body; const lot = await mkLot(100);
  const iss = await issue(k, lot, 100);
  const r = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [piece(50)], charge_wastage: true }); // fine 45.8
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(Number(r.body.receipt.commercial_wastage_fine), 0.916); // 2% of 45.8
  assert.equal(Number(r.body.receipt.labour_amount), 15000); // 300 x 50 g net
  const l = await ledger(k);
  assert.equal(l.balance.money, 15000);
  assert.equal(Math.round(l.balance.fine_metal * 1000) / 1000, 53.184); // 99.9 issued - 45.8 finished - 0.916 wastage
  const types = l.entries.map((e) => e.entry_type);
  assert.ok(types.includes('WASTAGE_CHARGE') && types.includes('LABOUR') && types.includes('METAL_RETURN'));
  assert.equal((await a.adminApi.get(`/karigars/metal-report?branch_id=${a.branch.id}`)).body.ok, true); // wastage never touches stock
});

test('per-piece and fixed labour; stone weight is excluded from net metal', async () => {
  const kp = (await mkKarigar({ labour_rate: 150, labour_rate_type: 'PER_PIECE' })).body;
  const ip = await issue(kp, await mkLot(50), 50);
  const rp = await a.adminApi.post(`/karigars/issues/${ip.id}/receipts`, { pieces: [piece(10, { pieces: 4, stone_weight: 1 })] });
  assert.equal(rp.status, 201, JSON.stringify(rp.body));
  assert.equal(Number(rp.body.receipt.finished_net), 9);
  assert.equal(Number(rp.body.receipt.labour_amount), 600);
  const kf = (await mkKarigar({ labour_rate: 2000, labour_rate_type: 'FIXED' })).body;
  const ifx = await issue(kf, await mkLot(50), 50);
  const rf = await a.adminApi.post(`/karigars/issues/${ifx.id}/receipts`, { pieces: [piece(5)] });
  assert.equal(Number(rf.body.receipt.labour_amount), 2000);
  assert.equal((await a.adminApi.post(`/karigars/issues/${ifx.id}/receipts`, { pieces: [piece(5, { stone_weight: 5 })] })).status, 400);
});

test('quality rework/rejected is recorded but moves no metal and creates no stock', async () => {
  const k = (await mkKarigar()).body; const iss = await issue(k, await mkLot(20), 20);
  const items = await db.Item.count();
  const r = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { quality_result: 'REWORK', pieces: [piece(10)], notes: 'Polish uneven' });
  assert.equal(r.status, 201); assert.equal(r.body.accepted, false);
  assert.equal(await db.Item.count(), items);
  assert.equal(Number((await a.adminApi.get(`/karigars/issues/${iss.id}`)).body.issue.outstanding_fine), 19.98);
  assert.equal((await held(k)).held_gross, 20);
});

test('a challan with metal outstanding cannot be closed without a reasoned manager approval; the liability stays', async () => {
  const k = (await mkKarigar()).body; const iss = await issue(k, await mkLot(30), 30);
  await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [piece(10)] });
  const refuse = await a.adminApi.post(`/karigars/issues/${iss.id}/close`, {});
  assert.equal(refuse.status, 409); assert.match(refuse.body.error, /still outstanding/);
  assert.equal((await a.adminApi.post(`/karigars/issues/${iss.id}/close`, { approve_shortage: true })).status, 400);
  const ok = await a.adminApi.post(`/karigars/issues/${iss.id}/close`, { approve_shortage: true, reason: 'Karigar to return next week' });
  assert.equal(ok.body.status, 'SHORTAGE_APPROVED');
  assert.ok((await ledger(k)).balance.fine_metal > 20); // still owed
  // it still accepts the metal when it finally comes back
  const late = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { scrap: { gross_weight: 20.81, purity_percent: 100 } });
  assert.equal(late.status, 201, JSON.stringify(late.body));
  assert.equal(late.body.issue.status, 'CLOSED');
});

test('payments, advances, recoveries and adjustments; payment cannot exceed what is owed', async () => {
  const k = (await mkKarigar({ labour_rate: 100 })).body; const iss = await issue(k, await mkLot(20), 20);
  await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { pieces: [piece(10)] }); // labour 1000
  assert.equal((await ledger(k)).balance.money, 1000);
  assert.equal((await a.adminApi.post(`/karigars/${k.id}/payments`, { amount: 1000.01, payment_mode: 'CASH' })).status, 409);
  const p = await a.adminApi.post(`/karigars/${k.id}/payments`, { amount: 400, payment_mode: 'CASH', request_id: 'p1' });
  const again = await a.adminApi.post(`/karigars/${k.id}/payments`, { amount: 400, payment_mode: 'CASH', request_id: 'p1' });
  assert.equal(p.status, 201); assert.equal(again.status, 200); assert.equal(again.body.balance.money, 600);
  const adv = await a.adminApi.post(`/karigars/${k.id}/payments`, { type: 'ADVANCE', amount: 1000 });
  assert.equal(adv.body.balance.money, -400);
  assert.equal((await a.adminApi.post(`/karigars/${k.id}/adjustments`, { kind: 'MONEY', direction: 'CREDIT', amount: 10 })).status, 400);
  const adj = await a.adminApi.post(`/karigars/${k.id}/adjustments`, { kind: 'METAL', direction: 'DEBIT', fine_weight: 0.5, reason: 'Shortage converted to dues' });
  assert.equal(adj.body.balance.fine_metal, 99.9 * 0 + (await ledger(k)).balance.fine_metal);
  const l = await ledger(k);
  assert.equal(l.entries.at(-1).running_fine_metal, l.balance.fine_metal);
  await assert.rejects(db.KarigarLedgerEntry.update({ money_amount: 1 }, { where: { karigar_id: k.id } }), /append-only/);
});

test('piece-wise issue: tagged item goes out for repair, keeps its identity, comes back; labour charged', async () => {
  const k = (await mkKarigar()).body;
  const item = (await a.adminApi.post(`/locations/${a.wholesale.id}/place-design`, { product_master_id: a.chainDesign.id, pieces: 1, weight: 12 })).body;
  const itemId = item.id || item.item?.id || (await db.Item.findOne({ where: { product_master_id: a.chainDesign.id } })).id;
  const out = await a.adminApi.post('/karigars/piece-issues', { branch_id: a.branch.id, karigar_id: k.id, item_id: itemId, purpose: 'POLISHING', weight_out: 12, condition_out: 'Dull, minor scratches', expected_return_date: '2026-11-01' });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  assert.equal((await db.Item.findByPk(itemId)).status, 'IN_REPAIR');
  assert.equal((await a.adminApi.post('/karigars/piece-issues', { branch_id: a.branch.id, karigar_id: k.id, item_id: itemId, purpose: 'REPAIR' })).status, 409); // already out
  const back = await a.adminApi.post(`/karigars/piece-issues/${out.body.id}/return`, { weight_in: 11.95, condition_in: 'Bright', labour_amount: 250 });
  assert.equal(back.status, 200);
  assert.equal((await db.Item.findByPk(itemId)).status, 'IN_STOCK');
  assert.equal((await db.Item.findByPk(itemId)).id, itemId); // same record, same identity
  assert.equal((await ledger(k)).balance.money, 250);
  assert.equal((await a.adminApi.post(`/karigars/piece-issues/${out.body.id}/return`, {})).status, 409);
  assert.equal((await a.adminApi.get('/karigars/piece-issues?status=RETURNED')).body.length >= 1, true);
});

test('shop isolation for karigars, challans, receipts and ledgers', async () => {
  const k = (await mkKarigar()).body; const lot = await mkLot(10); const iss = await issue(k, lot, 10);
  assert.equal((await b.adminApi.get(`/karigars/${k.id}`)).status, 404);
  assert.equal((await b.adminApi.get(`/karigars/${k.id}/ledger`)).status, 404);
  assert.equal((await b.adminApi.get(`/karigars/issues/${iss.id}`)).status, 404);
  assert.equal((await b.adminApi.post(`/karigars/issues/${iss.id}/receipts`, { scrap: { gross_weight: 1, purity_percent: 99 } })).status, 404);
  assert.equal((await b.adminApi.post(`/karigars/${k.id}/payments`, { amount: 1 })).status, 404);
  assert.equal((await b.adminApi.post('/karigars/issues', { branch_id: b.branch.id, karigar_id: k.id, metal_lot_id: lot.id, gross_weight: 1 })).status, 404);
  assert.equal((await b.adminApi.get('/karigars')).body.some((x) => x.id === k.id), false);
  const otherBranchK = (await a.adminApi.post('/karigars', { branch_id: a.otherBranch.id, name: 'Other' })).body;
  assert.equal((await a.managerApi.get(`/karigars/${otherBranchK.id}`)).status, 404);
});

test('Scenario A end to end: purchase 100 g -> metal lot -> issue to karigar -> receive pieces -> scrap/loss -> reconcile -> items tagged', async () => {
  const s = (await a.adminApi.post('/suppliers', { branch_id: a.branch.id, name: 'Bullion Co' })).body;
  const p = (await a.adminApi.post('/purchases', { branch_id: a.branch.id, supplier_id: s.id, purchase_date: '2026-10-05', metal_type: 'GOLD', gross_weight: 100, tunch_percentage: 99.9, subtotal_amount: 700000, tax_amount: 21000 })).body;
  const rec = (await a.adminApi.post(`/purchases/${p.id}/receive-metal`, { location_id: a.wholesale.id })).body;
  const k = (await mkKarigar({ labour_rate: 200, max_loss_percent: 1 })).body;
  const iss = (await a.adminApi.post('/karigars/issues', { branch_id: a.branch.id, karigar_id: k.id, metal_lot_id: rec.lot.id, gross_weight: 60, from_location_id: a.wholesale.id })).body;
  const r = await a.adminApi.post(`/karigars/issues/${iss.id}/receipts`, {
    pieces: [piece(40), piece(10, { pieces: 2 })], scrap: { gross_weight: 3, purity_percent: 90, location_id: a.wholesale.id }, approved_loss_fine: 0.4, loss_reason: 'Process loss', alloy_added_gross: 10,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  // fine: 50 g of 22K = 45.8; scrap 2.7; loss 0.4; issued 59.94 -> outstanding 11.04
  assert.equal(Math.round(r.body.outstanding_fine * 1000) / 1000, 11.04);
  assert.equal(r.body.items.length, 2);
  assert.ok((await db.Item.count({ where: { source_type: 'MANUFACTURING', source_reference_id: iss.id, mode: 'PIECE' } })) >= 1); // the 40 g ring is its own tagged piece (the bulk lot may merge into existing stock)
  const ls = await ledger(k);
  assert.equal(ls.balance.fine_metal, 11.04); // the karigar's remaining metal liability
  assert.equal((await a.adminApi.get(`/karigars/metal-report?branch_id=${a.branch.id}`)).body.ok, true);
  const lotNow = (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body.find((l) => l.id === rec.lot.id);
  assert.equal(lotNow.buckets.find((x) => x.state === 'AVAILABLE').gross, 40); // 100 bought - 60 issued
  assert.equal((await a.adminApi.get(`/metal-lots/reconciliation?branch_id=${a.branch.id}`)).body.negative_buckets.length, 0);
});
