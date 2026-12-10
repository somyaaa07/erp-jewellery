// controllers/taxRuleController.js - effective-dated GST rules, entered by the shop (no built-in rates).
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';

const { TaxRule } = db;
const METALS = ['GOLD', 'SILVER', 'PLATINUM', 'OTHER'];
const overlaps = (a, b) => (a.effective_from <= (b.effective_to || '9999-12-31')) && (b.effective_from <= (a.effective_to || '9999-12-31'));

function clean(b) {
  if (!b.name || !String(b.name).trim()) throw new AppError('name is required', 400);
  const rate = Number(b.rate_percent);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new AppError('rate_percent must be between 0 and 100', 400);
  if (!b.effective_from || !/^\d{4}-\d{2}-\d{2}$/.test(b.effective_from)) throw new AppError('effective_from (YYYY-MM-DD) is required', 400);
  if (b.effective_to && b.effective_to < b.effective_from) throw new AppError('effective_to cannot be before effective_from', 400);
  if (b.metal_type && !METALS.includes(b.metal_type)) throw new AppError(`metal_type must be one of ${METALS.join(', ')}`, 400);
  return {
    name: String(b.name).trim(), rate_percent: rate, effective_from: b.effective_from, effective_to: b.effective_to || null,
    metal_type: b.metal_type || null, hsn_code: b.hsn_code || null, notes: b.notes || null,
  };
}

// Two active rules for the same metal+HSN may not cover the same dates: "which rate applied?" must have one answer.
async function assertNoOverlap(tenant_id, rule, exceptId = null) {
  const others = await TaxRule.findAll({ where: { tenant_id, is_active: true } });
  const clash = others.find((o) => o.id !== exceptId && (o.metal_type || null) === rule.metal_type && (o.hsn_code || null) === rule.hsn_code && overlaps(o, rule));
  if (clash) throw new AppError(`"${clash.name}" already covers these dates for the same metal/HSN. End that rule first.`, 409);
}

export const listRules = async (req, res, next) => {
  try { res.json(await TaxRule.findAll({ where: { tenant_id: req.scope.tenant_id }, order: [['effective_from', 'DESC']] })); } catch (err) { next(err); }
};

export const createRule = async (req, res, next) => {
  try {
    const data = clean(req.body);
    await assertNoOverlap(req.scope.tenant_id, data);
    res.status(201).json(await TaxRule.create({ ...data, tenant_id: req.scope.tenant_id }, { userId: req.user.id }));
  } catch (err) { next(err); }
};

export const updateRule = async (req, res, next) => {
  try {
    const rule = await TaxRule.findOne({ where: { id: req.params.id, tenant_id: req.scope.tenant_id } });
    if (!rule) throw new AppError('Tax rule not found', 404);
    const data = clean({ ...rule.toJSON(), ...req.body });
    if (req.body.is_active !== false) await assertNoOverlap(req.scope.tenant_id, data, rule.id);
    Object.assign(rule, data);
    if (req.body.is_active !== undefined) rule.is_active = !!req.body.is_active;
    await rule.save({ userId: req.user.id });
    res.json(rule);
  } catch (err) { next(err); }
};
