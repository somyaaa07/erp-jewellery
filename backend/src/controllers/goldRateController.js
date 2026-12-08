// controllers/goldRateController.js
// Daily Metal Rates management with daily locking, audit logs, and authorized corrections.

import { Op } from 'sequelize';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';

const { GoldRate, User, AuditLog } = db;

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Add or update a metal rate.
 * Ordinary entry is blocked if rates for the day are locked.
 */
export const addGoldRate = async (req, res, next) => {
  try {
    const { metal_type, purity, rate_per_gram, rate_date, branch_id } = req.body;
    if (!metal_type || !purity || !rate_per_gram) {
      throw new AppError('metal_type, purity, rate_per_gram are required', 400);
    }

    const effectiveDate = rate_date || today();
    const effectiveBranch = branch_id || req.scope.branch_id || null;
    const cleanMetal = String(metal_type).trim().toUpperCase();
    const cleanPurity = String(purity).trim();

    // Check if the rate for this specific metal/purity/date is locked
    const existingLocked = await GoldRate.findOne({
      where: {
        tenant_id: req.scope.tenant_id,
        metal_type: cleanMetal,
        purity: cleanPurity,
        rate_date: effectiveDate,
        branch_id: effectiveBranch,
        is_locked: true,
      },
      order: [['id', 'DESC']],
    });

    if (existingLocked) {
      throw new AppError(
        `Today's ${cleanPurity} ${cleanMetal} rate is already locked. Use the authorized rate correction flow to update it.`,
        403
      );
    }

    const rate = await GoldRate.create({
      tenant_id: req.scope.tenant_id,
      branch_id: effectiveBranch,
      rate_date: effectiveDate,
      metal_type: cleanMetal,
      purity: cleanPurity,
      rate_per_gram: Number(rate_per_gram),
      created_by: req.user.id,
      is_locked: false,
    });

    res.status(201).json(rate);
  } catch (err) {
    next(err);
  }
};

/**
 * Lock rates for today.
 * Supports locking a specific combination (metal_type + purity or id)
 * or all open rates for the given date.
 * POST /api/gold-rates/lock
 */
export const lockDailyRates = async (req, res, next) => {
  try {
    const { metal_type, purity, id } = req.body;
    let effectiveDate = req.body.rate_date || today();
    let effectiveBranch = req.body.branch_id || req.scope.branch_id || null;

    let targetMetal = metal_type ? String(metal_type).trim().toUpperCase() : null;
    let targetPurity = purity ? String(purity).trim() : null;

    if (id) {
      const existing = await GoldRate.findOne({
        where: { id, tenant_id: req.scope.tenant_id },
      });
      if (!existing) {
        throw new AppError('Rate record not found.', 404);
      }
      effectiveDate = existing.rate_date;
      effectiveBranch = existing.branch_id;
      targetMetal = existing.metal_type;
      targetPurity = existing.purity;
    }

    const where = {
      tenant_id: req.scope.tenant_id,
      rate_date: effectiveDate,
    };
    if (effectiveBranch) where.branch_id = effectiveBranch;

    if (id) {
      where.id = id;
    } else {
      if (targetMetal) where.metal_type = targetMetal;
      if (targetPurity) where.purity = targetPurity;
    }

    const rates = await GoldRate.findAll({ where });
    if (rates.length === 0) {
      const desc = targetPurity && targetMetal ? `${targetPurity} ${targetMetal} rate` : targetMetal || 'rates';
      throw new AppError(`No ${desc} found to lock for ${effectiveDate}. Add daily rates first.`, 400);
    }

    await GoldRate.update(
      {
        is_locked: true,
        locked_by: req.user.id,
        locked_at: new Date(),
      },
      { where }
    );

    await AuditLog.create({
      tenant_id: req.scope.tenant_id,
      table_name: 'gold_rates',
      record_id: id || rates[0]?.id || 0,
      action: 'UPDATE',
      after_data: {
        locked_date: effectiveDate,
        metal_type: targetMetal || 'ALL',
        purity: targetPurity || 'ALL',
        locked_by: req.user.id,
        locked_count: rates.length,
      },
      operator_id: req.user.id,
    });

    const desc = targetPurity && targetMetal ? `${targetPurity} ${targetMetal}` : 'Metal';
    res.json({
      success: true,
      message: `${desc} rate for ${effectiveDate} locked successfully.`,
      locked_count: rates.length,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Authorized Rate Correction for Locked Rates.
 * Requires a mandatory correction reason and logs an audit trail.
 * POST /api/gold-rates/correct
 */
export const correctDailyRate = async (req, res, next) => {
  try {
    const { metal_type, purity, new_rate_per_gram, correction_reason, rate_date, branch_id } = req.body;

    if (!metal_type || !purity || !new_rate_per_gram) {
      throw new AppError('metal_type, purity, and new_rate_per_gram are required.', 400);
    }
    if (!correction_reason || !String(correction_reason).trim()) {
      throw new AppError('An explicit correction reason is required to correct a locked rate.', 400);
    }

    const effectiveDate = rate_date || today();
    const effectiveBranch = branch_id || req.scope.branch_id || null;
    const cleanMetal = String(metal_type).trim().toUpperCase();
    const cleanPurity = String(purity).trim();

    const previousRate = await GoldRate.findOne({
      where: {
        tenant_id: req.scope.tenant_id,
        metal_type: cleanMetal,
        purity: cleanPurity,
        rate_date: effectiveDate,
        branch_id: effectiveBranch,
      },
      order: [['id', 'DESC']],
    });

    const newRate = await GoldRate.create({
      tenant_id: req.scope.tenant_id,
      branch_id: effectiveBranch,
      rate_date: effectiveDate,
      metal_type: cleanMetal,
      purity: cleanPurity,
      rate_per_gram: Number(new_rate_per_gram),
      created_by: req.user.id,
      is_locked: true,
      locked_by: req.user.id,
      locked_at: new Date(),
      correction_reason: String(correction_reason).trim(),
    });

    await AuditLog.create({
      tenant_id: req.scope.tenant_id,
      table_name: 'gold_rates',
      record_id: newRate.id,
      action: 'UPDATE',
      before_data: previousRate ? previousRate.toJSON() : null,
      after_data: {
        ...newRate.toJSON(),
        correction_reason: String(correction_reason).trim(),
        corrected_by: req.user.id,
      },
      operator_id: req.user.id,
    });

    res.status(201).json({
      success: true,
      message: `Rate for ${cleanPurity} ${cleanMetal} corrected successfully.`,
      rate: newRate,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Check lock status for rates on a specific date.
 * Returns overall flags plus a per-combination map of lock states.
 * GET /api/gold-rates/status
 */
export const getRateStatus = async (req, res, next) => {
  try {
    const asOf = req.query.date || today();
    const branch_id = req.query.branch_id || req.scope.branch_id || null;

    const where = {
      tenant_id: req.scope.tenant_id,
      rate_date: asOf,
    };
    if (branch_id) where.branch_id = branch_id;
    if (req.query.metal_type) where.metal_type = String(req.query.metal_type).trim().toUpperCase();
    if (req.query.purity) where.purity = String(req.query.purity).trim();

    const rates = await GoldRate.findAll({
      where,
      include: [
        { model: User, as: 'creator', attributes: ['id', 'name'] },
        { model: User, as: 'locker', attributes: ['id', 'name'] },
      ],
      order: [['id', 'DESC']],
    });

    const isLocked = rates.length > 0 && rates.every((r) => r.is_locked);
    const anyLocked = rates.some((r) => r.is_locked);

    // Map lock status by metal_type and purity (latest entry per combination takes precedence)
    const lockedCombinations = {};
    for (const r of rates) {
      const key = `${r.metal_type}_${String(r.purity).trim().toUpperCase()}`;
      if (lockedCombinations[key] === undefined) {
        lockedCombinations[key] = !!r.is_locked;
      }
    }

    res.json({
      date: asOf,
      is_locked: isLocked,
      any_locked: anyLocked,
      locked_combinations: lockedCombinations,
      rates_count: rates.length,
      rates,
    });
  } catch (err) {
    next(err);
  }
};

export const listGoldRates = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };
    if (req.query.metal_type) where.metal_type = req.query.metal_type;
    if (req.query.purity) where.purity = req.query.purity;

    const rates = await GoldRate.findAll({
      where,
      include: [
        { model: User, as: 'creator', attributes: ['id', 'name'] },
        { model: User, as: 'locker', attributes: ['id', 'name'] },
      ],
      order: [['rate_date', 'DESC'], ['created_at', 'DESC']],
      limit: 200,
    });
    res.json(rates);
  } catch (err) {
    next(err);
  }
};

export const todaysRates = async (req, res, next) => {
  try {
    const asOf = req.query.date || today();

    const all = await GoldRate.findAll({
      where: { tenant_id: req.scope.tenant_id, rate_date: { [Op.lte]: asOf } },
      include: [
        { model: User, as: 'creator', attributes: ['id', 'name'] },
        { model: User, as: 'locker', attributes: ['id', 'name'] },
      ],
      order: [['rate_date', 'DESC'], ['id', 'DESC']],
    });

    const latestByKey = {};
    for (const r of all) {
      const key = `${r.metal_type}|${r.purity}|${r.branch_id || 'ALL'}`;
      if (!latestByKey[key]) latestByKey[key] = r;
    }
    res.json(Object.values(latestByKey));
  } catch (err) {
    next(err);
  }
};
