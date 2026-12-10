// Phase 5: old gold buy-back, exchange credit, cancellation, refining and traceability.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, stopApp, seedShop, db } from './helpers.js';

let a; let b; let customer;
before(async () => {
  await startApp();
  a = await seedShop('A'); b = await seedShop('B');
  customer = await db.Customer.create({ tenant_id: a.tenant.id, name: 'Meena Devi', phone: '9000000001' });
});
after(stopApp);

const item = (extra = {}) => ({
  description: 'Old bangles', metal_type: 'GOLD', gross_weight: 20, deduction_weight: 0.5, tested_purity_percent: 91.6,
  rate_basis: 'FINE_GRAM', rate_per_gram: 7000, ...extra,
});
const mkOG = (extra = {}) => a.adminApi.post('/old-gold', {
  branch_id: a.branch.id, kind: 'BUYBACK', customer_id: customer.id, location_id: a.wholesale.id, payment_mode: 'CASH', items: [item()], ...extra,
});
const lots = async () => (await a.adminApi.get(`/metal-lots?branch_id=${a.branch.id}`)).body;

test('buy-back: assessed weight, fine weight and valuation are computed from tested purity; lot is OLD_METAL, not jewellery', async () => {
  const itemsBefore = await db.Item.count({ where: { tenant_id: a.tenant.id } });
  const r = await mkOG();
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.purchase.voucher_number, /^OG-\d{6}$/);
  const it = r.body.items[0];
  assert.equal(Number(it.assessed_weight), 19.5);
  assert.equal(Number(it.fine_weight), 17.862); // 19.5 x 91.6%
  assert.equal(Number(it.valuation), 125034); // 17.862 x 7000
  assert.equal(Number(r.body.purchase.final_amount), 125034);
  assert.equal(Number(r.body.purchase.paid_amount), 125034); // buy-back pays out in full by default
  const lot = (await lots()).find((l) => l.id === it.metal_lot_id);
  assert.equal(lot.material_class, 'OLD_METAL');
  assert.equal(lot.total_gross, 19.5); assert.equal(lot.total_fine, 17.862);
  assert.equal(Number(lot.cost_per_gram), 6412.0); // valuation / assessed weight
  assert.equal(await db.Item.count({ where: { tenant_id: a.tenant.id } }), itemsBefore); // no jewellery item is created
  assert.equal(r.body.available_credit, 0);
});

test('assessed-gram rate basis and agreed deductions', async () => {
  const r = await mkOG({ items: [item({ rate_basis: 'ASSESSED_GRAM', rate_per_gram: 6000 })], agreed_deductions: 1000, payment_mode: 'UPI' });
  assert.equal(Number(r.body.items[0].valuation), 117000); // 19.5 x 6000
  assert.equal(Number(r.body.purchase.final_amount), 116000);
  assert.equal((await mkOG({ agreed_deductions: 9999999 })).status, 400);
  assert.equal((await mkOG({ agreed_deductions: -1 })).status, 400);
});

test('multi-item voucher: each item has its own purity and its own lot', async () => {
  const r = await mkOG({ items: [item(), item({ description: 'Old chain', gross_weight: 10, deduction_weight: 0, tested_purity_percent: 75, rate_per_gram: 7000 })] });
  assert.equal(r.status, 201);
  assert.equal(r.body.items.length, 2);
  assert.notEqual(r.body.items[0].metal_lot_id, r.body.items[1].metal_lot_id);
  assert.equal(Number(r.body.purchase.total_fine_weight), 25.362); // 17.862 + 7.5
});

test('validation: purity must be tested (no default), weights, rate basis, payment mode, customer', async () => {
  const bad = (items, extra = {}) => mkOG({ items, ...extra });
  assert.equal((await bad([item({ tested_purity_percent: undefined })])).status, 400);
  assert.equal((await bad([item({ tested_purity_percent: 120 })])).status, 400);
  assert.equal((await bad([item({ deduction_weight: 20 })])).status, 400); // deduction >= gross
  assert.equal((await bad([item({ gross_weight: 0 })])).status, 400);
  assert.equal((await bad([item({ rate_basis: 'PER_TOLA' })])).status, 400);
  assert.equal((await bad([item({ metal_type: 'COPPER' })])).status, 400);
  assert.equal((await bad([])).status, 400);
  assert.equal((await mkOG({ payment_mode: undefined })).status, 400);
  assert.equal((await mkOG({ customer_id: 99999 })).status, 404);
  assert.equal((await mkOG({ customer_id: undefined, customer_name: '' })).status, 400);
  assert.equal((await mkOG({ paid_amount: 999999999 })).status, 400);
});

test('walk-in buy-back is allowed; an exchange needs an identifiable customer', async () => {
  assert.equal((await mkOG({ customer_id: undefined, customer_name: 'Walk-in' })).status, 201);
  assert.equal((await mkOG({ kind: 'EXCHANGE', customer_id: undefined, customer_name: 'Walk-in' })).status, 400);
  assert.equal((await mkOG({ kind: 'EXCHANGE', customer_id: undefined, customer_name: 'Walk-in', customer_phone: '9111111111' })).status, 201);
});

test('ID requirement is opt-in via configuration, never assumed', async () => {
  assert.equal((await mkOG()).status, 201); // not enforced by default
  process.env.OLD_GOLD_ID_REQUIRED_ABOVE = '100000';
  try {
    const r = await mkOG();
    assert.equal(r.status, 400); assert.match(r.body.error, /ID document reference/);
    assert.equal((await mkOG({ id_document_type: 'AADHAAR', id_document_ref: 'XXXX-1234' })).status, 201);
  } finally { delete process.env.OLD_GOLD_ID_REQUIRED_ABOVE; }
});

test('idempotency: the same request id never posts a second voucher or second stock', async () => {
  const before = await db.OldGoldPurchase.count();
  const one = await mkOG({ request_id: 'og-1' }); const two = await mkOG({ request_id: 'og-1' });
  assert.equal(one.status, 201); assert.equal(two.status, 200); assert.equal(two.body.replayed, true);
  assert.equal(await db.OldGoldPurchase.count(), before + 1);
  assert.equal(two.body.purchase.id, one.body.purchase.id);
});

test('exchange: value is held as credit; applying it is a settlement adjustment, bounded and idempotent', async () => {
  const r = await mkOG({ kind: 'EXCHANGE', payment_mode: undefined });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(Number(r.body.purchase.paid_amount), 0);
  assert.equal(r.body.available_credit, 125034);
  const id = r.body.purchase.id;
  assert.equal((await a.adminApi.post(`/old-gold/${id}/consume`, { amount: 0 })).status, 400);
  const use1 = await a.adminApi.post(`/old-gold/${id}/consume`, { amount: 100000, reference_type: 'SALE', reference_id: 55, request_id: 'c1' });
  assert.equal(use1.status, 201); assert.equal(use1.body.available_credit, 25034);
  const replay = await a.adminApi.post(`/old-gold/${id}/consume`, { amount: 100000, reference_type: 'SALE', reference_id: 55, request_id: 'c1' });
  assert.equal(replay.status, 200); assert.equal(replay.body.replayed, true); assert.equal(replay.body.available_credit, 25034);
  assert.equal((await a.adminApi.post(`/old-gold/${id}/consume`, { amount: 5000, request_id: 'c1' })).status, 409); // same id, different amount
  const over = await a.adminApi.post(`/old-gold/${id}/consume`, { amount: 25034.01 });
  assert.equal(over.status, 409); assert.match(over.body.error, /25034.00 of exchange credit/);
  assert.equal((await a.adminApi.post(`/old-gold/${id}/consume`, { amount: 25034 })).body.available_credit, 0);
  const detail = (await a.adminApi.get(`/old-gold/${id}`)).body;
  assert.equal(detail.credit_uses.length, 2); assert.equal(Number(detail.purchase.credit_used), 125034);
  // a buy-back has no credit to consume
  const bb = await mkOG();
  assert.equal((await a.adminApi.post(`/old-gold/${bb.body.purchase.id}/consume`, { amount: 1 })).status, 409);
});

test('cancel: reverses the stock receipt, refused once credit is used or the metal has moved on', async () => {
  const ok = await mkOG({ kind: 'EXCHANGE', payment_mode: undefined });
  const lotId = ok.body.items[0].metal_lot_id;
  assert.equal((await a.adminApi.post(`/old-gold/${ok.body.purchase.id}/cancel`, {})).status, 400); // reason needed
  const c = await a.adminApi.post(`/old-gold/${ok.body.purchase.id}/cancel`, { reason: 'Customer changed mind' });
  assert.equal(c.status, 200); assert.equal(c.body.purchase.status, 'CANCELLED');
  assert.equal((await lots()).find((l) => l.id === lotId).total_gross, 0);
  assert.equal((await a.adminApi.post(`/old-gold/${ok.body.purchase.id}/cancel`, { reason: 'again' })).status, 409);
  assert.equal((await a.adminApi.post(`/old-gold/${ok.body.purchase.id}/consume`, { amount: 1 })).status, 409);

  const used = await mkOG({ kind: 'EXCHANGE', payment_mode: undefined });
  await a.adminApi.post(`/old-gold/${used.body.purchase.id}/consume`, { amount: 10 });
  assert.equal((await a.adminApi.post(`/old-gold/${used.body.purchase.id}/cancel`, { reason: 'x' })).status, 409);

  // buy-back that was paid: cancellation tells you how much has to come back from the customer
  const paid = await mkOG();
  const cp = await a.adminApi.post(`/old-gold/${paid.body.purchase.id}/cancel`, { reason: 'Wrong weight' });
  assert.equal(cp.body.refund_due_from_customer, 125034);

  // metal already sent for refining cannot be "cancelled away"
  const moved = await mkOG();
  await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'R', lines: [{ lot_id: moved.body.items[0].metal_lot_id, gross_weight: 19.5, from_location_id: a.wholesale.id }] });
  const before = (await lots()).find((l) => l.id === moved.body.items[0].metal_lot_id);
  const refuse = await a.adminApi.post(`/old-gold/${moved.body.purchase.id}/cancel`, { reason: 'x' });
  assert.equal(refuse.status, 409); assert.match(refuse.body.error, /Not enough GOLD/);
  assert.equal((await db.OldGoldPurchase.findByPk(moved.body.purchase.id)).status, 'POSTED');
  assert.equal(before.total_gross, 19.5);
});

test('refining: old gold -> refiner -> 999 refined lot + scrap + approved loss; fine reconciles and cost carries over', async () => {
  const og = await mkOG({ items: [item({ gross_weight: 100, deduction_weight: 0, tested_purity_percent: 80, rate_per_gram: 7000 })] }); // 80 g fine, cost 5600/g
  const lotId = og.body.items[0].metal_lot_id;
  const job = await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'Shine Refinery', lines: [{ lot_id: lotId, gross_weight: 100, from_location_id: a.wholesale.id }] });
  assert.equal(job.status, 201, JSON.stringify(job.body));
  assert.match(job.body.job_number, /^RF-\d{6}$/);
  assert.equal(Number(job.body.issued_fine), 80);
  let src = (await lots()).find((l) => l.id === lotId);
  assert.equal(src.buckets.find((x) => x.state === 'UNDER_REFINING').holder_type, 'REFINER');

  // 70 g of 99.9 = 69.93 fine + 7 g scrap at 50% = 3.5 fine; loss 0.8 -> 74.23; outstanding 5.77
  const r1 = await a.adminApi.post(`/refining/${job.body.id}/receipts`, {
    refined: { gross_weight: 70, purity_percent: 99.9, location_id: a.wholesale.id }, scrap: { gross_weight: 7, purity_percent: 50, location_id: a.wholesale.id },
    process_loss_fine: 0.8, loss_reason: 'Furnace loss', charges: 1500,
  });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(Number(r1.body.receipt.refined_fine), 69.93); assert.equal(Number(r1.body.receipt.scrap_fine), 3.5);
  assert.equal(r1.body.job.status, 'PARTIAL');
  assert.equal(Math.round(Number(r1.body.job.outstanding_fine) * 1000) / 1000, 5.77);
  assert.equal(r1.body.refined_lot.material_class, 'REFINED'); assert.equal(r1.body.scrap_lot.material_class, 'SCRAP');
  assert.equal(r1.body.refined_lot.source_type, 'REFINING');
  // cost: the 100 g source cost 5600/g; 92.79 g of it (74.23 / 80 fine) was consumed, plus the 1500 refiner charge,
  // and all of it is carried into the two output lots (the loss cost stays in the outputs).
  const consumedGross = Math.round((74.23 * 100) / 80 * 1000) / 1000; // 92.788
  const expectedCost = consumedGross * 5600 + 1500;
  const carried = Number(r1.body.refined_lot.cost_per_gram) * 70 + Number(r1.body.scrap_lot.cost_per_gram) * 7;
  assert.ok(Math.abs(carried - expectedCost) < 5, `carried ${carried} vs expected ${expectedCost}`); // within per-gram 4dp rounding

  const r2 = await a.adminApi.post(`/refining/${job.body.id}/receipts`, { refined: { gross_weight: 5.77, purity_percent: 100 } });
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  assert.equal(r2.body.job.status, 'CLOSED'); assert.equal(Number(r2.body.job.outstanding_fine), 0);
  src = (await lots()).find((l) => l.id === lotId);
  assert.equal(src.total_gross, 0); // everything accounted for
  assert.equal((await a.adminApi.get(`/metal-lots/reconciliation?branch_id=${a.branch.id}`)).body.negative_buckets.length, 0);
  assert.equal((await a.adminApi.post(`/refining/${job.body.id}/receipts`, { refined: { gross_weight: 1, purity_percent: 100 } })).status, 409);
});

test('refining: cannot account for more fine than was sent; loss needs a reason; charges post to the refiner supplier ledger', async () => {
  const sup = (await a.adminApi.post('/suppliers', { branch_id: a.branch.id, name: 'Refiner Supplier' })).body;
  const og = await mkOG({ items: [item({ gross_weight: 10, deduction_weight: 0, tested_purity_percent: 90 })] }); // 9 g fine
  const job = (await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'Ref', supplier_id: sup.id, lines: [{ lot_id: og.body.items[0].metal_lot_id, gross_weight: 10, from_location_id: a.wholesale.id }] })).body;
  const over = await a.adminApi.post(`/refining/${job.id}/receipts`, { refined: { gross_weight: 9.1, purity_percent: 100 } });
  assert.equal(over.status, 409); assert.match(over.body.error, /only 9.000 g is outstanding/);
  assert.equal((await a.adminApi.post(`/refining/${job.id}/receipts`, { process_loss_fine: 0.1 })).status, 400);
  const ok = await a.adminApi.post(`/refining/${job.id}/receipts`, { refined: { gross_weight: 8.9, purity_percent: 100 }, process_loss_fine: 0.1, loss_reason: 'Dross', charges: 450 });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.job.status, 'CLOSED');
  const led = (await a.adminApi.get(`/suppliers/${sup.id}/ledger`)).body;
  assert.equal(led.balance.money, 450); // we owe the refiner their charge
});

test('refining: multiple source lots are released pro rata; closing without full receipt needs a reasoned manager approval', async () => {
  const o1 = await mkOG({ items: [item({ gross_weight: 10, deduction_weight: 0, tested_purity_percent: 90 })] }); // 9
  const o2 = await mkOG({ items: [item({ gross_weight: 20, deduction_weight: 0, tested_purity_percent: 75 })] }); // 15
  const job = (await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'Multi', lines: [
    { lot_id: o1.body.items[0].metal_lot_id, gross_weight: 10, from_location_id: a.wholesale.id },
    { lot_id: o2.body.items[0].metal_lot_id, gross_weight: 20, from_location_id: a.wholesale.id }] })).body;
  assert.equal(Number(job.issued_fine), 24);
  const r = await a.adminApi.post(`/refining/${job.id}/receipts`, { refined: { gross_weight: 12, purity_percent: 100 } }); // 12 of 24 fine = half
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const lines = (await a.adminApi.get(`/refining/${job.id}`)).body.lines;
  assert.equal(Number(lines[0].outstanding_fine), 4.5); assert.equal(Number(lines[1].outstanding_fine), 7.5);
  assert.equal((await a.adminApi.post(`/refining/${job.id}/close`, {})).status, 409);
  assert.equal((await a.adminApi.post(`/refining/${job.id}/close`, { approve_shortage: true })).status, 400);
  const ap = await a.adminApi.post(`/refining/${job.id}/close`, { approve_shortage: true, reason: 'Refiner will return balance' });
  assert.equal(ap.body.status, 'SHORTAGE_APPROVED');
  const late = await a.adminApi.post(`/refining/${job.id}/receipts`, { refined: { gross_weight: 12, purity_percent: 100 } });
  assert.equal(late.body.job.status, 'CLOSED');
});

test('traceability: old-gold voucher -> lot -> refining job -> refined lot, in both directions', async () => {
  const og = await mkOG({ items: [item({ gross_weight: 10, deduction_weight: 0, tested_purity_percent: 90 })] });
  const lotId = og.body.items[0].metal_lot_id;
  const job = (await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'T', lines: [{ lot_id: lotId, gross_weight: 10, from_location_id: a.wholesale.id }] })).body;
  const rr = (await a.adminApi.post(`/refining/${job.id}/receipts`, { refined: { gross_weight: 9, purity_percent: 100 } })).body;
  const fwd = (await a.adminApi.get(`/old-gold/${og.body.purchase.id}/trace`)).body;
  assert.equal(fwd.chain[0].lot_id, lotId);
  assert.equal(fwd.chain[0].refining[0].job_number, job.job_number);
  assert.equal(fwd.chain[0].refining[0].outputs[0].refined_lot_id, rr.refined_lot.id);
  const back = (await a.adminApi.get(`/refining/${job.id}/trace`)).body;
  assert.equal(back.sources[0].source_type, 'OLD_GOLD'); assert.equal(back.sources[0].source_id, og.body.purchase.id);
  assert.equal(back.outputs[0].refined_lot_id, rr.refined_lot.id);
});

test('refining job validation: one metal only, no duplicate lots, lot needs purity, cannot send more than on hand', async () => {
  const gold = await mkOG(); const silver = await mkOG({ items: [item({ metal_type: 'SILVER' })] });
  const mixed = await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'X', lines: [
    { lot_id: gold.body.items[0].metal_lot_id, gross_weight: 1, from_location_id: a.wholesale.id }, { lot_id: silver.body.items[0].metal_lot_id, gross_weight: 1, from_location_id: a.wholesale.id }] });
  assert.equal(mixed.status, 400);
  const lot = gold.body.items[0].metal_lot_id;
  assert.equal((await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'X', lines: [{ lot_id: lot, gross_weight: 1 }, { lot_id: lot, gross_weight: 1 }] })).status, 400);
  assert.equal((await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'X', lines: [{ lot_id: lot, gross_weight: 99, from_location_id: a.wholesale.id }] })).status, 409);
  assert.equal((await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: '', lines: [{ lot_id: lot, gross_weight: 1 }] })).status, 400);
  const noPurity = (await a.adminApi.post('/metal-lots', { branch_id: a.branch.id, metal_type: 'GOLD', gross_weight: 5, location_id: a.wholesale.id })).body.lot;
  assert.equal((await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'X', lines: [{ lot_id: noPurity.id, gross_weight: 1, from_location_id: a.wholesale.id }] })).status, 409);
});

test('shop isolation for vouchers, credit, jobs and traces', async () => {
  const og = await mkOG({ kind: 'EXCHANGE', payment_mode: undefined });
  const job = (await a.adminApi.post('/refining', { branch_id: a.branch.id, refiner_name: 'Iso', lines: [{ lot_id: (await mkOG()).body.items[0].metal_lot_id, gross_weight: 2, from_location_id: a.wholesale.id }] })).body;
  for (const [m, p, body] of [
    ['get', `/old-gold/${og.body.purchase.id}`], ['get', `/old-gold/${og.body.purchase.id}/trace`], ['post', `/old-gold/${og.body.purchase.id}/consume`, { amount: 1 }],
    ['post', `/old-gold/${og.body.purchase.id}/cancel`, { reason: 'x' }], ['get', `/refining/${job.id}`], ['get', `/refining/${job.id}/trace`],
    ['post', `/refining/${job.id}/receipts`, { refined: { gross_weight: 1, purity_percent: 100 } }], ['post', `/refining/${job.id}/close`, {}],
  ]) {
    assert.equal((await b.adminApi[m](p, body)).status, 404, `${m} ${p}`);
  }
  assert.equal((await b.adminApi.post('/old-gold', { branch_id: b.branch.id, kind: 'BUYBACK', customer_id: customer.id, payment_mode: 'CASH', items: [item()] })).status, 404); // other shop's customer
  assert.equal((await a.managerApi.get(`/old-gold/${og.body.purchase.id}`)).status, 200); // same branch
  const other = (await a.adminApi.post('/old-gold', { branch_id: a.otherBranch.id, kind: 'BUYBACK', customer_name: 'W', payment_mode: 'CASH', items: [item()] })).body;
  assert.equal((await a.managerApi.get(`/old-gold/${other.purchase.id}`)).status, 404); // other branch
});

test('Scenario C (stock and credit side): old gold in, exchange credit issued, nothing becomes saleable jewellery', async () => {
  const before = await db.Item.count();
  const og = await mkOG({ kind: 'EXCHANGE', payment_mode: undefined, testing_remarks: 'Acid + XRF tested' });
  assert.equal(og.body.purchase.testing_remarks, 'Acid + XRF tested');
  assert.equal(await db.Item.count(), before); // old metal is a lot, never an Item
  assert.equal(Number(og.body.available_credit), 125034);
});
