// utils/metalLedger.js
// The ONLY way raw-metal stock changes. Every function that moves metal calls postMovement() inside
// the caller's transaction; balances are always computed from the ledger rows.
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { fineWeight, sumWeights, roundMoney } from './decimal.js';

export const bucket = (state, location_id = null, holder_type = 'SHOP', holder_ref = null) => ({
  state, location_id: location_id ?? null, holder_type, holder_ref: holder_ref ?? null,
});

const dim = (side, b) => ({
  [`${side}_state`]: b ? b.state : null,
  [`${side}_location_id`]: b ? b.location_id : null,
  [`${side}_holder_type`]: b ? b.holder_type : null,
  [`${side}_holder_ref`]: b ? b.holder_ref : null,
});

const sameBucket = (side, b) => ({
  [`${side}_state`]: b.state, [`${side}_location_id`]: b.location_id,
  [`${side}_holder_type`]: b.holder_type, [`${side}_holder_ref`]: b.holder_ref,
});

// Net gross / fine / cost sitting in one bucket of one lot.
export async function bucketBalance({ lot_id, b, transaction }) {
  const { MetalMovement } = db;
  const total = async (side) => {
    const rows = await MetalMovement.findAll({
      where: { lot_id, ...sameBucket(side, b) },
      attributes: ['gross_weight', 'fine_weight', 'cost_value'], transaction, raw: true,
    });
    return {
      gross: sumWeights(rows.map((r) => r.gross_weight)),
      fine: sumWeights(rows.map((r) => r.fine_weight)),
      cost: rows.reduce((a, r) => a + Math.round(Number(r.cost_value) * 100), 0) / 100,
    };
  };
  const inn = await total('to');
  const out = await total('from');
  return {
    gross: sumWeights([inn.gross, -out.gross]),
    fine: sumWeights([inn.fine, -out.fine]),
    cost: roundMoney(inn.cost - out.cost),
  };
}

// Posts one balanced movement. Must be called with an open transaction.
// Returns { movement, replayed }.
export async function postMovement({
  tenant_id, branch_id, lot_id, movement_type, from = null, to = null, gross_weight,
  doc_type = null, doc_id = null, idempotency_key, reason = null, user_id = null, reverses_id = null, transaction,
}) {
  const { MetalLot, MetalMovement } = db;
  if (!transaction) throw new Error('postMovement needs an open transaction');
  if (!idempotency_key) throw new AppError('An idempotency key is required for every stock movement', 500);
  if (!from && !to) throw new AppError('A movement needs a source or a destination', 500);

  const gross = Math.round(Number(gross_weight) * 1000) / 1000;
  if (!(gross > 0)) throw new AppError('Weight must be greater than 0', 400);

  const existing = await MetalMovement.findOne({ where: { tenant_id, idempotency_key }, transaction });
  if (existing) {
    if (existing.lot_id !== Number(lot_id) || Math.abs(Number(existing.gross_weight) - gross) > 0.0005) {
      throw new AppError('This request id was already used for a different movement', 409);
    }
    return { movement: existing, replayed: true };
  }

  // Lock the lot so two requests cannot both pass the balance check below.
  const lot = await MetalLot.findOne({ where: { id: lot_id, tenant_id }, transaction, lock: transaction.LOCK.UPDATE });
  if (!lot) throw new AppError('Metal lot not found', 404);
  if (Number(lot.branch_id) !== Number(branch_id)) throw new AppError('Metal lot belongs to another branch', 403);

  if (from) {
    const bal = await bucketBalance({ lot_id, b: from, transaction });
    if (bal.gross + 0.0005 < gross) {
      throw new AppError(
        `Not enough ${lot.metal_type} ${lot.purity_code || ''} in lot ${lot.lot_no} (${from.state}): `
        + `${bal.gross.toFixed(3)} g available, ${gross.toFixed(3)} g requested`, 409
      );
    }
  }

  const percent = lot.purity_percent === null ? null : Number(lot.purity_percent);
  const fine = percent === null ? null : fineWeight(gross, percent);
  const cost = roundMoney(gross * Number(lot.cost_per_gram));

  const movement = await MetalMovement.create({
    tenant_id, branch_id, lot_id, movement_type, gross_weight: gross, fine_weight: fine, cost_value: cost,
    ...dim('from', from), ...dim('to', to),
    doc_type, doc_id, idempotency_key, reason, user_id, reverses_id, moved_at: new Date(),
  }, { transaction });
  return { movement, replayed: false };
}

// Every non-empty bucket, with its lot, for reports. Computed entirely from the ledger.
export async function bucketRows({ tenant_id, branch_id = null, lot_id = null, transaction }) {
  const { MetalLot, MetalMovement } = db;
  const lotWhere = { tenant_id, ...(branch_id ? { branch_id } : {}), ...(lot_id ? { id: lot_id } : {}) };
  const lots = await MetalLot.findAll({ where: lotWhere, transaction });
  const byLot = new Map(lots.map((l) => [l.id, l]));
  if (!lots.length) return [];
  const moves = await MetalMovement.findAll({ where: { tenant_id, lot_id: lots.map((l) => l.id) }, transaction, raw: true });

  const buckets = new Map();
  const add = (m, side, sign) => {
    if (!m[`${side}_state`]) return;
    const key = [m.lot_id, m[`${side}_state`], m[`${side}_location_id`], m[`${side}_holder_type`], m[`${side}_holder_ref`]].join('|');
    const cur = buckets.get(key) || {
      lot_id: m.lot_id, state: m[`${side}_state`], location_id: m[`${side}_location_id`],
      holder_type: m[`${side}_holder_type`], holder_ref: m[`${side}_holder_ref`], gross: 0, fine: 0, cost: 0,
    };
    cur.gross += sign * Math.round(Number(m.gross_weight) * 1000);
    cur.fine += sign * Math.round(Number(m.fine_weight || 0) * 1000);
    cur.cost += sign * Math.round(Number(m.cost_value) * 100);
    buckets.set(key, cur);
  };
  moves.forEach((m) => { add(m, 'to', 1); add(m, 'from', -1); });

  return [...buckets.values()]
    .map((r) => ({
      ...r, gross: r.gross / 1000, fine: r.fine / 1000, cost: r.cost / 100,
      metal_type: byLot.get(r.lot_id).metal_type, purity_code: byLot.get(r.lot_id).purity_code,
      purity_percent: byLot.get(r.lot_id).purity_percent === null ? null : Number(byLot.get(r.lot_id).purity_percent),
      lot_no: byLot.get(r.lot_id).lot_no, material_class: byLot.get(r.lot_id).material_class,
    }))
    .filter((r) => Math.abs(r.gross) > 0.0004);
}

// Resolve a purity percentage from the shop's own PurityMaster (never from the label text).
export async function resolvePurityPercent({ tenant_id, metal_type, purity_code, explicit, transaction }) {
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    const p = Number(explicit);
    if (!(p > 0 && p <= 100)) throw new AppError('purity_percent must be between 0 and 100', 400);
    return p;
  }
  if (!purity_code) return null;
  const row = await db.PurityMaster.findOne({ where: { tenant_id, metal_type, purity_code }, transaction });
  return row && row.fineness_percent !== null ? Number(row.fineness_percent) : null;
}
