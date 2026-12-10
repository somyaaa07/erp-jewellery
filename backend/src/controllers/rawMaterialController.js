// controllers/rawMaterialController.js
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { bucket, postMovement, resolvePurityPercent } from '../utils/metalLedger.js';
import { sumWeights } from '../utils/decimal.js';

const { RawMaterial, Location, MetalLot, sequelize } = db;

// Weight-based metal stock is tracked in the ledger. Stones/diamonds and non-gram units are not metal weight.
const isLedgerMetal = (material_type, unit) => ['GOLD', 'SILVER', 'OTHER'].includes(material_type) && (unit || 'GRAM') === 'GRAM';

export const addRawMaterial = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = req.scope.branch_id || req.body.branch_id;
    if (!branch_id) throw new AppError('branch_id is required', 400);
    const { material_type, purity, quantity, unit, location_id, notes } = req.body;
    if (!material_type || quantity == null) throw new AppError('material_type and quantity are required', 400);
    if (!(Number(quantity) >= 0)) throw new AppError('quantity cannot be negative', 400);
    if (location_id) {
      const loc = await Location.findOne({ where: { id: location_id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t });
      if (!loc) throw new AppError('Location not found in this branch', 404);
    }

    const raw = await RawMaterial.create({
      tenant_id: req.scope.tenant_id, branch_id, location_id: location_id || null,
      material_type, purity: purity || null, quantity, unit: unit || 'GRAM', notes: notes || null,
    }, { transaction: t });

    if (isLedgerMetal(material_type, unit)) {
      const percent = await resolvePurityPercent({
        tenant_id: req.scope.tenant_id, metal_type: material_type, purity_code: purity, explicit: req.body.purity_percent, transaction: t,
      });
      const lot = await MetalLot.create({
        tenant_id: req.scope.tenant_id, branch_id, metal_type: material_type, material_class: 'RAW',
        lot_no: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'METAL_LOT', prefix: 'LOT', transaction: t }),
        purity_code: purity || null, purity_percent: percent, cost_per_gram: req.body.cost_per_gram || 0,
        source_type: 'RAW_MATERIAL', source_id: raw.id, remarks: notes || null,
      }, { transaction: t });
      raw.metal_lot_id = lot.id;
      await raw.save({ transaction: t });
      if (Number(quantity) > 0) {
        await postMovement({
          tenant_id: req.scope.tenant_id, branch_id, lot_id: lot.id, movement_type: 'RECEIPT', to: bucket('AVAILABLE', raw.location_id),
          gross_weight: quantity, doc_type: 'RAW_MATERIAL', doc_id: raw.id, idempotency_key: `RAW:${raw.id}:open`,
          reason: 'Raw material added', user_id: req.user.id, transaction: t,
        });
      }
    }
    await t.commit();
    res.status(201).json(raw);
  } catch (err) { await t.rollback(); next(err); }
};

export const listRawMaterials = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id;
    if (req.query.material_type) where.material_type = req.query.material_type;

    const raw = await RawMaterial.findAll({ where, order: [['created_at', 'DESC']] });
    res.json(raw);
  } catch (err) { next(err); }
};

export const adjustRawMaterial = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const raw = await RawMaterial.findOne({
      where: { id: req.params.id, tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}) },
      transaction: t, lock: t.LOCK.UPDATE,
    });
    if (!raw) throw new AppError('Raw material record not found', 404);

    const change = Number(req.body.quantity_change);
    if (req.body.quantity_change == null || !Number.isFinite(change) || change === 0) throw new AppError('quantity_change is required', 400);
    const next_quantity = sumWeights([raw.quantity, change]);
    if (next_quantity < 0) throw new AppError('Resulting quantity cannot be negative', 400);

    if (raw.metal_lot_id) {
      const b = bucket('AVAILABLE', raw.location_id);
      await postMovement({
        tenant_id: req.scope.tenant_id, branch_id: raw.branch_id, lot_id: raw.metal_lot_id, movement_type: 'ADJUSTMENT',
        from: change < 0 ? b : null, to: change > 0 ? b : null, gross_weight: Math.abs(change),
        doc_type: 'RAW_MATERIAL', doc_id: raw.id,
        idempotency_key: req.body.request_id ? `REQ:${String(req.body.request_id).slice(0, 100)}` : `RAWADJ:${raw.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
        reason: req.body.reason || 'Raw material adjustment', user_id: req.user.id, transaction: t,
      });
    }
    raw.quantity = next_quantity;
    await raw.save({ transaction: t });
    await t.commit();
    res.json(raw);
  } catch (err) { await t.rollback(); next(err); }
};
