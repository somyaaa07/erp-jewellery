// Scenario E (category restrictions) and Scenario F (location hierarchy), through the real API.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, db } from './helpers.js';

let s; // shop A
let other; // shop B (must never be reachable from shop A)

before(async () => {
  await startApp();
  s = await seedShop('A');
  other = await seedShop('B');
});
after(stopApp);

const loc = (api, body) => api.post('/locations', { branch_id: s.branch.id, ...body });
const lotsIn = async (id) => (await s.adminApi.get(`/locations/${id}/contents`)).body.lots;
const place = (api, id, product) => api.post(`/locations/${id}/place-design`, { product_master_id: product.id, pieces: 2, weight: 10 });

test('E1: notes are optional, saved, editable, and long notes survive', async () => {
  const plain = await loc(s.adminApi, { name: 'Plain Box', container_type: 'BOX' });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.notes, null);

  const long = 'Keep the velvet lining dry. '.repeat(60); // ~1.7k chars
  const withNotes = await loc(s.adminApi, { name: 'Noted Box', container_type: 'BOX', notes: long });
  assert.equal(withNotes.status, 201);
  assert.equal(withNotes.body.notes, long.trim());

  const edited = await s.adminApi.patch(`/locations/${plain.body.id}`, { notes: 'Fragile pieces' });
  assert.equal(edited.body.notes, 'Fragile pieces');
  const cleared = await s.adminApi.patch(`/locations/${plain.body.id}`, { notes: '   ' });
  assert.equal(cleared.body.notes, null);

  const contents = (await s.adminApi.get(`/locations/${withNotes.body.id}/contents`)).body;
  assert.equal(contents.location.notes, long.trim());
});

test('E2: a Ring box accepts a ring design and rejects necklace and chain designs', async () => {
  const box = (await loc(s.adminApi, { name: 'Ring Box', container_type: 'BOX', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  assert.equal(box.storage_mode, 'CATEGORY_SPECIFIC');

  assert.equal((await place(s.adminApi, box.id, s.ringDesign)).status, 201);
  const bad = await place(s.adminApi, box.id, s.necklaceDesign);
  assert.equal(bad.status, 409);
  assert.match(bad.body.error, /only accepts Rings/);
  assert.match(bad.body.error, /Nothing was moved or changed/);
  assert.equal((await place(s.adminApi, box.id, s.chainDesign)).status, 409);

  const lots = await lotsIn(box.id);
  assert.equal(lots.length, 1);
  assert.equal(lots[0].design_code, 'R-001');
});

test('E3: a category-specific child must agree with its parent box', async () => {
  const ringBox = (await loc(s.adminApi, { name: 'Ring Box 2', container_type: 'BOX', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  const wrong = await loc(s.adminApi, { name: 'Necklace Tray', container_type: 'TRAY', parent_id: ringBox.id, storage_mode: 'CATEGORY_SPECIFIC', category_id: s.necklace.id });
  assert.equal(wrong.status, 409);
  const right = await loc(s.adminApi, { name: 'Ring Tray', container_type: 'TRAY', parent_id: ringBox.id, storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id });
  assert.equal(right.status, 201);
  // A universal tray under a Ring box is allowed, but still only takes rings.
  const uni = (await loc(s.adminApi, { name: 'Universal Tray in Ring Box', container_type: 'TRAY', parent_id: ringBox.id })).body;
  assert.equal((await place(s.adminApi, uni.id, s.ringDesign)).status, 201);
  assert.equal((await place(s.adminApi, uni.id, s.necklaceDesign)).status, 409);
});

test('E4: a universal box holds trays of different categories and mixed designs', async () => {
  const ubox = (await loc(s.adminApi, { name: 'Universal Box', container_type: 'BOX', storage_mode: 'UNIVERSAL' })).body;
  const ringTray = (await loc(s.adminApi, { name: 'U Ring Tray', container_type: 'TRAY', parent_id: ubox.id, storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  const neckTray = (await loc(s.adminApi, { name: 'U Necklace Tray', container_type: 'TRAY', parent_id: ubox.id, storage_mode: 'CATEGORY_SPECIFIC', category_id: s.necklace.id })).body;
  const mixed = (await loc(s.adminApi, { name: 'U Mixed Tray', container_type: 'TRAY', parent_id: ubox.id })).body;

  assert.equal((await place(s.adminApi, ringTray.id, s.ringDesign)).status, 201);
  assert.equal((await place(s.adminApi, ringTray.id, s.chainDesign)).status, 409); // Chain -> Ring Tray -> Universal Box
  assert.equal((await place(s.adminApi, neckTray.id, s.necklaceDesign)).status, 201);
  for (const d of [s.ringDesign, s.necklaceDesign, s.chainDesign]) {
    assert.equal((await place(s.adminApi, mixed.id, d)).status, 201);
  }
});

test('E5: moving a universal tray holding a necklace into a Ring box is rejected and changes nothing', async () => {
  const mixed = (await loc(s.adminApi, { name: 'Mixed Tray Mover', container_type: 'TRAY' })).body;
  await place(s.adminApi, mixed.id, s.necklaceDesign);
  const ringBox = (await loc(s.adminApi, { name: 'Ring Box 3', container_type: 'BOX', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;

  const res = await s.adminApi.post(`/locations/${mixed.id}/move`, { parent_id: ringBox.id });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /only accepts Rings/);
  assert.match(res.body.error, /contains design N-001/);

  const after = (await s.adminApi.get(`/locations/${mixed.id}/contents`)).body.location;
  assert.equal(after.parent_id, null);
  assert.equal((await lotsIn(mixed.id)).length, 1); // stock untouched
});

test('E6: moving a universal tray holding only rings into a Ring box is allowed, and the box rule keeps applying', async () => {
  const mixed = (await loc(s.adminApi, { name: 'Ring-only Tray', container_type: 'TRAY' })).body;
  await place(s.adminApi, mixed.id, s.ringDesign);
  const ringBox = (await loc(s.adminApi, { name: 'Ring Box 4', container_type: 'BOX', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  assert.equal((await s.adminApi.post(`/locations/${mixed.id}/move`, { parent_id: ringBox.id })).status, 200);
  assert.equal((await place(s.adminApi, mixed.id, s.necklaceDesign)).status, 409);
});

test('E7: changing the category of an occupied box is refused unless everything still fits', async () => {
  const box = (await loc(s.adminApi, { name: 'Occupied Box', container_type: 'BOX', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  await place(s.adminApi, box.id, s.ringDesign);

  const toNecklace = await s.adminApi.patch(`/locations/${box.id}`, { storage_mode: 'CATEGORY_SPECIFIC', category_id: s.necklace.id });
  assert.equal(toNecklace.status, 409);
  assert.match(toNecklace.body.error, /Rings|Necklaces|design R-001/);
  assert.equal((await s.adminApi.get(`/locations/${box.id}/contents`)).body.location.category_id, s.ring.id);

  // Loosening to universal is always safe and keeps the stock.
  const toUniversal = await s.adminApi.patch(`/locations/${box.id}`, { storage_mode: 'UNIVERSAL' });
  assert.equal(toUniversal.status, 200);
  assert.equal(toUniversal.body.category_id, null);
  assert.equal((await lotsIn(box.id)).length, 1);

  // Tightening a box that holds mixed categories is refused.
  const mixed = (await loc(s.adminApi, { name: 'Mixed Occupied', container_type: 'BOX' })).body;
  await place(s.adminApi, mixed.id, s.ringDesign);
  await place(s.adminApi, mixed.id, s.chainDesign);
  const tighten = await s.adminApi.patch(`/locations/${mixed.id}`, { storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id });
  assert.equal(tighten.status, 409);
  assert.match(tighten.body.error, /C-001/);
});

test('E8: category-specific mode needs a category, and the category must belong to this shop', async () => {
  const noCat = await loc(s.adminApi, { name: 'No Cat', storage_mode: 'CATEGORY_SPECIFIC' });
  assert.equal(noCat.status, 400);
  const bad = await loc(s.adminApi, { name: 'Foreign Cat', storage_mode: 'CATEGORY_SPECIFIC', category_id: other.ring.id });
  assert.equal(bad.status, 404);
  const mode = await loc(s.adminApi, { name: 'Bad mode', storage_mode: 'ALL_CATEGORIES' });
  assert.equal(mode.status, 400);
});

test('E9: the Wholesale Store root cannot be made category-specific', async () => {
  const res = await s.adminApi.patch(`/locations/${s.wholesale.id}`, { storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id });
  assert.equal(res.status, 400);
});

test('E10: duplicate sibling names are refused, same name under another parent is fine', async () => {
  const a = (await loc(s.adminApi, { name: 'Dup Parent A', container_type: 'SAFE' })).body;
  const b = (await loc(s.adminApi, { name: 'Dup Parent B', container_type: 'SAFE' })).body;
  assert.equal((await loc(s.adminApi, { name: 'Box 1', parent_id: a.id })).status, 201);
  assert.equal((await loc(s.adminApi, { name: ' box 1 ', parent_id: a.id })).status, 409);
  assert.equal((await loc(s.adminApi, { name: 'Box 1', parent_id: b.id })).status, 201);
});

test('E11: re-categorising a design that sits in a restricted box is refused', async () => {
  const box = (await loc(s.adminApi, { name: 'Ring Box Design Guard', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  const design = await db.ProductMaster.create({ tenant_id: s.tenant.id, category_id: s.ring.id, design_code: 'R-GUARD', product_name: 'g', metal_type: 'GOLD', default_purity: '22K' });
  await place(s.adminApi, box.id, design);
  const res = await s.adminApi.patch(`/products/${design.id}`, { category_id: s.necklace.id });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /only accepts Rings/);
});

test('F1: a location cannot be moved inside itself or its own descendant', async () => {
  const root = (await loc(s.adminApi, { name: 'Cycle Root', container_type: 'SAFE' })).body;
  const kid = (await loc(s.adminApi, { name: 'Cycle Kid', parent_id: root.id })).body;
  const grand = (await loc(s.adminApi, { name: 'Cycle Grandkid', parent_id: kid.id })).body;
  const res = await s.adminApi.post(`/locations/${root.id}/move`, { parent_id: grand.id });
  assert.equal(res.status, 400);
});

test('F2: lazy children endpoint returns one level with box, tray, design counts and categories', async () => {
  const main = (await loc(s.adminApi, { name: 'Main Shop', container_type: 'SAFE' })).body;
  const floor = (await loc(s.adminApi, { name: 'Ground Floor', parent_id: main.id, container_type: 'SHELF' })).body;
  const gold = (await loc(s.adminApi, { name: 'Gold Section', parent_id: floor.id, container_type: 'SHELF' })).body;
  const boxA = (await loc(s.adminApi, { name: 'Box A', parent_id: gold.id, container_type: 'BOX', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  const boxB = (await loc(s.adminApi, { name: 'Box B', parent_id: gold.id, container_type: 'BOX' })).body;
  await place(s.adminApi, boxA.id, s.ringDesign);
  await place(s.adminApi, boxB.id, s.chainDesign);
  const tray = await s.adminApi.post('/display-trays', { name: 'Tray under Box A', total_slots: 5, location_id: boxA.id, branch_id: s.branch.id });
  assert.equal(tray.status, 201);

  const roots = (await s.adminApi.get(`/locations/children?branch_id=${s.branch.id}`)).body;
  const mainNode = roots.children.find((c) => c.id === main.id);
  assert.equal(mainNode.has_children, true);
  assert.equal(mainNode.box_count, 2);
  assert.equal(mainNode.tray_count, 1);
  assert.equal(mainNode.design_count, 2);

  const goldKids = (await s.adminApi.get(`/locations/children?parent_id=${gold.id}`)).body;
  assert.deepEqual(goldKids.parent.path_ids, [main.id, floor.id, gold.id]);
  assert.equal(goldKids.parent.path, 'Main Shop > Ground Floor > Gold Section');
  const a = goldKids.children.find((c) => c.id === boxA.id);
  assert.equal(a.category_name, 'Rings');
  assert.equal(a.tray_count, 1);
  assert.equal(a.has_children, false);
  const leaf = (await s.adminApi.get(`/locations/children?parent_id=${boxB.id}`)).body;
  assert.deepEqual(leaf.children, []); // empty state
});

test('F3: tree payload carries notes, category and nested box counts', async () => {
  const tree = (await s.adminApi.get(`/locations/tree?branch_id=${s.branch.id}`)).body;
  const find = (nodes, name) => { for (const n of nodes) { if (n.name === name) return n; const r = find(n.children, name); if (r) return r; } return null; };
  const main = find(tree, 'Main Shop');
  assert.equal(main.total.boxes, 2);
  const boxA = find(tree, 'Box A');
  assert.equal(boxA.category_name, 'Rings');
  assert.equal(boxA.storage_mode, 'CATEGORY_SPECIFIC');
});

// ---------- Trays ----------

test('T1: tray categories are enforced against the box above, and trays default to the category rule', async () => {
  const ringBox = (await loc(s.adminApi, { name: 'Ring Box for Trays', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  const bad = await s.adminApi.post('/display-trays', { name: 'Necklace Display', total_slots: 4, location_id: ringBox.id, category_id: s.necklace.id, branch_id: s.branch.id });
  assert.equal(bad.status, 409);
  const ok = await s.adminApi.post('/display-trays', { name: 'Ring Display', total_slots: 4, location_id: ringBox.id, category_id: s.ring.id, branch_id: s.branch.id });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.storage_mode, 'CATEGORY_SPECIFIC');
  // Explicit universal tray with a label category keeps the label but is not restricted by it.
  const uni = await s.adminApi.post('/display-trays', { name: 'Labelled Universal', total_slots: 4, category_id: s.necklace.id, storage_mode: 'UNIVERSAL', branch_id: s.branch.id });
  assert.equal(uni.body.storage_mode, 'UNIVERSAL');
  assert.equal(uni.body.category_id, s.necklace.id);
});

test('T2: a tray cannot be moved into a box whose rule rejects its category; nothing changes', async () => {
  const ringBox = (await loc(s.adminApi, { name: 'Ring Box Tray Move', storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id })).body;
  const tray = (await s.adminApi.post('/display-trays', { name: 'Necklace Tray Move', total_slots: 3, category_id: s.necklace.id, branch_id: s.branch.id })).body;
  const res = await s.adminApi.post(`/display-trays/${tray.id}/move`, { location_id: ringBox.id });
  assert.equal(res.status, 409);
  const after = await db.DisplayTray.findByPk(tray.id);
  assert.equal(after.location_id, null);
});

test('T3: changing a tray category is refused when pieces on it would no longer fit', async () => {
  const tray = (await s.adminApi.post('/display-trays', { name: 'Piece Tray', total_slots: 3, storage_mode: 'UNIVERSAL', branch_id: s.branch.id })).body;
  await db.DisplayTrayItem.create({
    tenant_id: s.tenant.id, branch_id: s.branch.id, tray_id: tray.id, slot_no: 1, item_code: 'RNG-9001', product_master_id: s.ringDesign.id,
    category_id: s.ring.id, weight: 5, status: 'ON_DISPLAY', date_added: '2026-10-01',
  });
  const res = await s.adminApi.patch(`/display-trays/${tray.id}`, { storage_mode: 'CATEGORY_SPECIFIC', category_id: s.necklace.id });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /piece RNG-9001/);
  const ok = await s.adminApi.patch(`/display-trays/${tray.id}`, { storage_mode: 'CATEGORY_SPECIFIC', category_id: s.ring.id });
  assert.equal(ok.status, 200);
});

test('T4: tray list filters by location (nested included), by location name, paginates, and sorts', async () => {
  const hall = (await loc(s.adminApi, { name: 'Filter Hall', container_type: 'SAFE' })).body;
  const cabinet = (await loc(s.adminApi, { name: 'Filter Cabinet', parent_id: hall.id, container_type: 'COUNTER' })).body;
  const other2 = (await loc(s.adminApi, { name: 'Filter Elsewhere', container_type: 'SAFE' })).body;
  const mk = (name, location_id) => s.adminApi.post('/display-trays', { name, total_slots: 2, location_id, branch_id: s.branch.id });
  await mk('FT-1', hall.id); await mk('FT-2', cabinet.id); await mk('FT-3', cabinet.id); await mk('FT-4', other2.id);

  const names = (r) => r.body.map((t) => t.name).sort();
  assert.deepEqual(names(await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_id=${hall.id}`)), ['FT-1', 'FT-2', 'FT-3']);
  assert.deepEqual(names(await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_id=${hall.id}&include_nested=false`)), ['FT-1']);
  assert.deepEqual(names(await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_q=cabinet`)), ['FT-2', 'FT-3']);
  assert.deepEqual(names(await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_q=filter hall&q=FT-3`)), ['FT-3']);
  const none = await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_q=zzz-no-such-place`);
  assert.deepEqual(none.body, []);

  const p1 = (await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_q=filter&page=1&limit=2&sort=name`)).body;
  const p2 = (await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_q=filter&page=2&limit=2&sort=name`)).body;
  assert.equal(p1.total, 4);
  assert.deepEqual(p1.rows.map((t) => t.name), ['FT-1', 'FT-2']);
  assert.deepEqual(p2.rows.map((t) => t.name), ['FT-3', 'FT-4']);
  const desc = (await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_q=filter&sort=name&dir=desc`)).body;
  assert.deepEqual(desc.map((t) => t.name), ['FT-4', 'FT-3', 'FT-2', 'FT-1']);
});

test('T5: tray location filter never reveals another branch or another shop', async () => {
  const locked = s.managerApi; // MANAGER locked to s.branch
  const otherBranchRoot = await db.Location.create({ tenant_id: s.tenant.id, branch_id: s.otherBranch.id, name: 'Other Branch Root', level: 1, container_type: 'SAFE' });
  await db.DisplayTray.create({ tenant_id: s.tenant.id, branch_id: s.otherBranch.id, name: 'OB-Tray', total_slots: 1, location_id: otherBranchRoot.id });

  // Asking for the other branch explicitly is refused outright.
  assert.equal((await locked.get(`/display-trays?branch_id=${s.otherBranch.id}`)).status, 403);
  // Filtering by a location id from another branch yields nothing.
  const viaLoc = await locked.get(`/display-trays?location_id=${otherBranchRoot.id}`);
  assert.equal(viaLoc.status, 200);
  assert.deepEqual(viaLoc.body, []);
  // Another shop's location id yields nothing either.
  const foreign = await db.Location.create({ tenant_id: other.tenant.id, branch_id: other.branch.id, name: 'Foreign', level: 1, container_type: 'SAFE' });
  assert.deepEqual((await s.adminApi.get(`/display-trays?branch_id=${s.branch.id}&location_id=${foreign.id}`)).body, []);
});
