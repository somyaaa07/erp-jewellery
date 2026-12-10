// controllers/metalLotController.js - raw-metal lots and the movement ledger.
import crypto from 'crypto';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import {
  bucket, postMovement, bucketRows, resolvePurityPercent,
} from '../utils/metalLedger.js';
import { sumWeights } from '../utils/decimal.js';

const { sequelize, MetalLot, MetalMovement, Location, RawMaterial } = db;

const METALS = ['GOLD', 'SILVER', 'PLATINUM', 'OTHER'];
const CLASSES = ['BULLION', 'RAW', 'SCRAP', 'OLD_METAL', 'REFINED'];
// States a person may move metal between by hand. Karigar / refining / consumption states are
// entered only through their own documents (issue challan, refining job...), because they also
// change who holds the metal.
const MANUAL_STATES = ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'QUARANTINED'];

const branchOf = (req) => {
  const b = req.scope.branch_id || req.query.branch_id || req.body?.branch_id;
  if (!b) throw new AppError('branch_id is required', 400);
  return Number(b);
};

async function assertLocationInBranch(req, location_id, branch_id, transaction) {
  if (!location_id) return null;
  const loc = await Location.findOne({ where: { id: location_id, tenant_id: req.scope.tenant_id, branch_id }, transaction });
  if (!loc) throw new AppError('Location not found in this branch', 404);
  return loc.id;
}

const idemKey = (req, fallbackPrefix) => {
  const given = req.body?.request_id || req.get('Idempotency-Key');
  return given ? `REQ:${String(given).slice(0, 100)}` : `${fallbackPrefix}:${crypto.randomUUID()}`;
};

export const createLot = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const {
      metal_type, material_class, purity_code, purity_percent, gross_weight, cost_per_gram, remarks, source_type,
    } = req.body;
    if (!METALS.includes(metal_type)) throw new AppError(`metal_type must be one of ${METALS.join(', ')}`, 400);
    const klass = material_class || 'RAW';
    if (!CLASSES.includes(klass)) throw new AppError(`material_class must be one of ${CLASSES.join(', ')}`, 400);
    if (!(Number(gross_weight) > 0)) throw new AppError('gross_weight must be greater than 0', 400);
    if (Number(cost_per_gram || 0) < 0) throw new AppError('cost_per_gram cannot be negative', 400);
    const location_id = await assertLocationInBranch(req, req.body.location_id, branch_id, t);

    const percent = await resolvePurityPercent({
      tenant_id: req.scope.tenant_id, metal_type, purity_code, explicit: purity_percent, transaction: t,
    });
    const lot_no = await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'METAL_LOT', prefix: 'LOT', transaction: t });
    const lot = await MetalLot.create({
      tenant_id: req.scope.tenant_id, branch_id, lot_no, metal_type, material_class: klass,
      purity_code: purity_code || null, purity_percent: percent, cost_per_gram: cost_per_gram || 0,
      source_type: source_type || 'MANUAL', remarks: remarks || null,
    }, { transaction: t });

    const { movement } = await postMovement({
      tenant_id: req.scope.tenant_id, branch_id, lot_id: lot.id, movement_type: 'OPENING',
      to: bucket('AVAILABLE', location_id), gross_weight, doc_type: 'METAL_LOT', doc_id: lot.id,
      idempotency_key: `LOT:${lot.id}:open`, reason: remarks || 'Lot created', user_id: req.user.id, transaction: t,
    });
    await t.commit();
    res.status(201).json({ lot, opening_movement: movement });
  } catch (err) { await t.rollback(); next(err); }
};

export const listLots = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id;
    else if (req.query.branch_id) where.branch_id = req.query.branch_id;
    if (req.query.metal_type) where.metal_type = req.query.metal_type;
    const lots = await MetalLot.findAll({ where, order: [['id', 'DESC']] });
    const rows = await bucketRows({ tenant_id: req.scope.tenant_id, branch_id: where.branch_id || null });
    res.json(lots.map((l) => {
      const mine = rows.filter((r) => r.lot_id === l.id);
      return {
        ...l.toJSON(),
        total_gross: sumWeights(mine.map((r) => r.gross)),
        total_fine: sumWeights(mine.map((r) => r.fine)),
        buckets: mine.map((r) => ({
          state: r.state, location_id: r.location_id, holder_type: r.holder_type, holder_ref: r.holder_ref, gross: r.gross, fine: r.fine,
        })),
      };
    }));
  } catch (err) { next(err); }
};

// GET /metal-lots/balances?group_by=metal|purity|location|state|holder|lot&state=AVAILABLE&metal_type=GOLD
export const balances = async (req, res, next) => {
  try {
    const branch_id = req.scope.branch_id || req.query.branch_id || null;
    let rows = await bucketRows({ tenant_id: req.scope.tenant_id, branch_id });
    if (req.query.state) rows = rows.filter((r) => r.state === req.query.state);
    if (req.query.metal_type) rows = rows.filter((r) => r.metal_type === req.query.metal_type);

    const groupBy = req.query.group_by || 'metal';
    const keyOf = {
      metal: (r) => r.metal_type,
      purity: (r) => `${r.metal_type} ${r.purity_code || 'unspecified'}`,
      location: (r) => `${r.location_id ?? 'none'}`,
      state: (r) => r.state,
      holder: (r) => `${r.holder_type}${r.holder_ref ? `:${r.holder_ref}` : ''}`,
      lot: (r) => r.lot_no,
    }[groupBy];
    if (!keyOf) throw new AppError('group_by must be metal, purity, location, state, holder or lot', 400);

    const groups = new Map();
    rows.forEach((r) => {
      const k = keyOf(r);
      const g = groups.get(k) || { key: k, gross: [], fine: [], cost: 0 };
      g.gross.push(r.gross); g.fine.push(r.fine); g.cost += Math.round(r.cost * 100);
      groups.set(k, g);
    });
    res.json([...groups.values()].map((g) => ({
      key: g.key, gross_weight: sumWeights(g.gross), fine_weight: sumWeights(g.fine), cost_value: g.cost / 100,
    })));
  } catch (err) { next(err); }
};

export const lotMovements = async (req, res, next) => {
  try {
    const lot = await MetalLot.findOne({ where: { id: req.params.id, tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}) } });
    if (!lot) throw new AppError('Metal lot not found', 404);
    const moves = await MetalMovement.findAll({ where: { lot_id: lot.id }, order: [['id', 'ASC']] });
    res.json({ lot, movements: moves });
  } catch (err) { next(err); }
};

// Move metal between places / states of the SAME holder (the shop). Ownership never changes here.
export const transfer = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const lot = await MetalLot.findOne({ where: { id: req.params.id, tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}) }, transaction: t });
    if (!lot) throw new AppError('Metal lot not found', 404);
    const {
      gross_weight, from_state = 'AVAILABLE', to_state = 'AVAILABLE', from_location_id, to_location_id, reason,
    } = req.body;
    if (![from_state, to_state].every((s) => MANUAL_STATES.includes(s))) {
      throw new AppError(`States you can move metal between by hand: ${MANUAL_STATES.join(', ')}. Karigar, refining and consumption states are set by their own documents.`, 400);
    }
    const fromLoc = await assertLocationInBranch(req, from_location_id, lot.branch_id, t);
    const toLoc = await assertLocationInBranch(req, to_location_id, lot.branch_id, t);
    if (from_state === to_state && (fromLoc || null) === (toLoc || null)) throw new AppError('Source and destination are the same', 400);

    const { movement, replayed } = await postMovement({
      tenant_id: req.scope.tenant_id, branch_id: lot.branch_id, lot_id: lot.id,
      movement_type: from_state === to_state ? 'TRANSFER' : 'STATE_CHANGE',
      from: bucket(from_state, fromLoc), to: bucket(to_state, toLoc), gross_weight,
      doc_type: 'METAL_TRANSFER', idempotency_key: idemKey(req, `XFER:${lot.id}`), reason, user_id: req.user.id, transaction: t,
    });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ movement, replayed });
  } catch (err) { await t.rollback(); next(err); }
};

// Stock-take correction. Needs a reason; positive adds metal, negative removes it.
export const adjust = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const lot = await MetalLot.findOne({ where: { id: req.params.id, tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}) }, transaction: t });
    if (!lot) throw new AppError('Metal lot not found', 404);
    const change = Number(req.body.gross_weight_change);
    if (!Number.isFinite(change) || change === 0) throw new AppError('gross_weight_change must be a non-zero number', 400);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required for a stock adjustment', 400);
    const loc = await assertLocationInBranch(req, req.body.location_id, lot.branch_id, t);
    const b = bucket('AVAILABLE', loc);
    const { movement, replayed } = await postMovement({
      tenant_id: req.scope.tenant_id, branch_id: lot.branch_id, lot_id: lot.id, movement_type: 'ADJUSTMENT',
      from: change < 0 ? b : null, to: change > 0 ? b : null, gross_weight: Math.abs(change),
      doc_type: 'METAL_ADJUSTMENT', idempotency_key: idemKey(req, `ADJ:${lot.id}`), reason: String(req.body.reason).trim(), user_id: req.user.id, transaction: t,
    });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ movement, replayed });
  } catch (err) { await t.rollback(); next(err); }
};

// Undo a movement by posting its opposite. The original row is never touched; it can be reversed once.
export const reverseMovement = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const original = await MetalMovement.findOne({ where: { id: req.params.movementId, tenant_id: req.scope.tenant_id }, transaction: t });
    if (!original) throw new AppError('Movement not found', 404);
    if (req.scope.branch_id && Number(original.branch_id) !== Number(req.scope.branch_id)) throw new AppError('Movement not found', 404);
    if (original.movement_type === 'REVERSAL') throw new AppError('A reversal cannot be reversed; post a new movement instead', 409);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to reverse a movement', 400);

    const side = (s) => (original[`${s}_state`] ? {
      state: original[`${s}_state`], location_id: original[`${s}_location_id`],
      holder_type: original[`${s}_holder_type`], holder_ref: original[`${s}_holder_ref`],
    } : null);
    const { movement, replayed } = await postMovement({
      tenant_id: req.scope.tenant_id, branch_id: original.branch_id, lot_id: original.lot_id, movement_type: 'REVERSAL',
      from: side('to'), to: side('from'), gross_weight: original.gross_weight,
      doc_type: original.doc_type, doc_id: original.doc_id, idempotency_key: `REV:${original.id}`,
      reverses_id: original.id, reason: String(req.body.reason).trim(), user_id: req.user.id, transaction: t,
    });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ movement, replayed });
  } catch (err) { await t.rollback(); next(err); }
};

// Compares the cached RawMaterial.quantity with the ledger. Any difference is reported, never "fixed" silently.
export const reconciliation = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id;
    else if (req.query.branch_id) where.branch_id = req.query.branch_id;
    const raws = await RawMaterial.findAll({ where });
    const rows = await bucketRows({ tenant_id: req.scope.tenant_id, branch_id: where.branch_id || null });
    const out = [];
    raws.filter((r) => r.metal_lot_id).forEach((r) => {
      const ledger = sumWeights(rows.filter((x) => x.lot_id === r.metal_lot_id && x.state === 'AVAILABLE' && (x.location_id || null) === (r.location_id || null) && x.holder_type === 'SHOP').map((x) => x.gross));
      out.push({
        raw_material_id: r.id, metal_lot_id: r.metal_lot_id, cached_quantity: Number(r.quantity), ledger_quantity: ledger,
        difference: sumWeights([Number(r.quantity), -ledger]),
      });
    });
    const negative = rows.filter((r) => r.gross < -0.0004);
    res.json({
      checked: out.length, mismatches: out.filter((o) => Math.abs(o.difference) > 0.0005), negative_buckets: negative,
      ok: out.every((o) => Math.abs(o.difference) <= 0.0005) && negative.length === 0,
    });
  } catch (err) { next(err); }
};
