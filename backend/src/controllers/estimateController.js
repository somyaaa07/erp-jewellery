// controllers/estimateController.js - estimates (quotations) and their conversion into a real sale.
//
// An estimate is a provisional price document. Creating, editing, sending or printing one NEVER deducts stock, posts
// payments or touches the books. Conversion re-validates stock, re-prices at today's rates and GST, and calls the SAME
// postSale() the POS uses - so there is exactly one place that deducts stock, and a converted estimate can only be
// converted once (the row is locked and its status flips to CONVERTED in the same transaction).
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { roundMoney } from '../utils/decimal.js';
import { postSale, quoteLine, loadItemForPricing } from './saleController.js';

const {
  sequelize, Estimate, EstimateItem, EstimateEvent, Customer, Sale, SaleItem,
} = db;
const r2 = roundMoney;
const today = () => new Date().toISOString().slice(0, 10);
const scopeWhere = (req, extra = {}) => ({
  tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}), ...extra,
});
const branchOf = (req) => {
  const b = req.scope.branch_id || req.body?.branch_id || req.query?.branch_id;
  if (!b) throw new AppError('branch_id is required', 400);
  return Number(b);
};
const event = (est, name, req, t, note = null, data = null) => EstimateEvent.create({
  tenant_id: est.tenant_id, estimate_id: est.id, event: name, note, data, user_id: req.user.id,
}, { transaction: t });

// Quotes every requested line against current stock/rates. Throws (and quotes nothing) if a line cannot be sold.
async function quoteAll({ tenant_id, branch_id, items, discount, t }) {
  if (!Array.isArray(items) || items.length === 0) throw new AppError('Add at least one item to the estimate', 400);
  const quotes = [];
  for (const line of items) {
    const item = await loadItemForPricing(tenant_id, line.item_id, t);
    if (!item) throw new AppError(`Item ${line.item_id} not found`, 404);
    if (item.status !== 'IN_STOCK') throw new AppError(`Item ${line.item_id} is not available (status: ${item.status})`, 409);
    // An estimate is for ONE branch's stock: an item held by another branch cannot be quoted on it.
    if (Number(item.branch_id) !== Number(branch_id)) throw new AppError(`Item ${line.item_id} not found in this branch`, 404);
    const q = await quoteLine({ item, line, tenant_id, date: today(), transaction: t });
    quotes.push({ line, item, q });
  }
  const subtotal = r2(quotes.reduce((a, x) => a + x.q.taxable, 0));
  const gst = r2(quotes.reduce((a, x) => a + x.q.gst, 0));
  const disc = r2(discount || 0);
  if (disc < 0) throw new AppError('Discount cannot be negative', 400);
  if (disc > subtotal + gst + 0.005) throw new AppError('Discount cannot be more than the estimate total', 400);
  return { quotes, subtotal, gst, discount: disc, total: r2(subtotal + gst - disc) };
}

async function writeLines(est, quotes, t) {
  await EstimateItem.destroy({ where: { estimate_id: est.id }, transaction: t });
  for (const { line, item, q } of quotes) {
    await EstimateItem.create({
      tenant_id: est.tenant_id, estimate_id: est.id, item_id: item.id, source: q.source, quantity: q.quantity, weight_removed: q.manualWeightRemoved,
      description: line.description || item.ProductMaster?.product_name || null, quoted_gold_rate: q.b.gold_rate_used || 0, quoted_net_weight: q.b.net_weight || 0,
      quoted_gold_value: q.b.gold_value || 0, quoted_making: q.b.making_charge || 0, quoted_wastage: q.b.wastage_amount || 0, quoted_stone: q.b.stone_value || 0,
      quoted_gst: q.gst, quoted_total: q.lineFinalPrice,
    }, { transaction: t });
  }
}

async function customerOf(req, id, t) {
  if (!id) return null;
  const c = await Customer.findOne({ where: { id, tenant_id: req.scope.tenant_id }, transaction: t });
  if (!c) throw new AppError('Customer not found', 404);
  return c;
}

export const createEstimate = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const b = req.body;
    const customer = await customerOf(req, b.customer_id, t);
    if (b.valid_until && b.valid_until < today()) throw new AppError('valid_until cannot be in the past', 400);
    const { quotes, subtotal, gst, discount, total } = await quoteAll({ tenant_id: req.scope.tenant_id, branch_id, items: b.items, discount: b.discount_amount, t });
    const est = await Estimate.create({
      tenant_id: req.scope.tenant_id, branch_id, estimate_date: today(), valid_until: b.valid_until || null,
      estimate_number: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'ESTIMATE', prefix: 'EST', transaction: t }),
      customer_id: customer ? customer.id : null, customer_name: customer ? customer.name : (b.customer_name || null), status: 'DRAFT',
      subtotal_amount: subtotal, gst_amount: gst, discount_amount: discount, total_amount: total, notes: b.notes || null, created_by: req.user.id,
    }, { transaction: t });
    await writeLines(est, quotes, t);
    await event(est, 'CREATED', req, t, null, { total });
    await t.commit();
    res.status(201).json(await present(est.id));
  } catch (err) { await t.rollback(); next(err); }
};

async function present(id) {
  const est = await Estimate.findByPk(id);
  const lines = await EstimateItem.findAll({ where: { estimate_id: id }, order: [['id', 'ASC']] });
  const history = await EstimateEvent.findAll({ where: { estimate_id: id }, order: [['id', 'ASC']] });
  return { estimate: est, lines, history };
}

export const listEstimates = async (req, res, next) => {
  try {
    const where = scopeWhere(req);
    if (!req.scope.branch_id && req.query.branch_id) where.branch_id = req.query.branch_id;
    if (req.query.status) where.status = req.query.status;
    if (req.query.customer_id) where.customer_id = req.query.customer_id;
    res.json(await Estimate.findAll({ where, order: [['id', 'DESC']] }));
  } catch (err) { next(err); }
};

export const getEstimate = async (req, res, next) => {
  try {
    const est = await Estimate.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!est) throw new AppError('Estimate not found', 404);
    const out = await present(est.id);
    const expired = est.valid_until && est.valid_until < today() && ['DRAFT', 'SENT'].includes(est.status);
    res.json({ ...out, expired: !!expired });
  } catch (err) { next(err); }
};

export const updateEstimate = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const est = await Estimate.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!est) throw new AppError('Estimate not found', 404);
    if (!['DRAFT', 'SENT'].includes(est.status)) throw new AppError(`A ${est.status.toLowerCase()} estimate cannot be edited`, 409);
    const b = req.body;
    const before = { total: Number(est.total_amount) };
    if (b.customer_id !== undefined) {
      const c = await customerOf(req, b.customer_id, t);
      est.customer_id = c ? c.id : null; est.customer_name = c ? c.name : (b.customer_name || null);
    } else if (b.customer_name !== undefined) est.customer_name = b.customer_name;
    if (b.valid_until !== undefined) {
      if (b.valid_until && b.valid_until < today()) throw new AppError('valid_until cannot be in the past', 400);
      est.valid_until = b.valid_until || null;
    }
    if (b.notes !== undefined) est.notes = b.notes;
    if (b.items !== undefined || b.discount_amount !== undefined) {
      const items = b.items !== undefined ? b.items : (await EstimateItem.findAll({ where: { estimate_id: est.id }, raw: true }))
        .map((l) => ({ item_id: l.item_id, source: l.source, quantity: l.quantity, weight_removed: l.weight_removed ? Number(l.weight_removed) : undefined, description: l.description }));
      const discount = b.discount_amount !== undefined ? b.discount_amount : est.discount_amount;
      const { quotes, subtotal, gst, discount: d, total } = await quoteAll({ tenant_id: est.tenant_id, branch_id: est.branch_id, items, discount, t });
      await writeLines(est, quotes, t);
      est.subtotal_amount = subtotal; est.gst_amount = gst; est.discount_amount = d; est.total_amount = total;
    }
    await est.save({ transaction: t });
    await event(est, 'EDITED', req, t, null, { before, after: { total: Number(est.total_amount) } });
    await t.commit();
    res.json(await present(est.id));
  } catch (err) { await t.rollback(); next(err); }
};

export const sendEstimate = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const est = await Estimate.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!est) throw new AppError('Estimate not found', 404);
    if (!['DRAFT', 'SENT'].includes(est.status)) throw new AppError(`A ${est.status.toLowerCase()} estimate cannot be sent`, 409);
    est.status = 'SENT';
    await est.save({ transaction: t });
    await event(est, 'SENT', req, t, req.body.note || null);
    await t.commit();
    res.json(est);
  } catch (err) { await t.rollback(); next(err); }
};

export const cancelEstimate = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const est = await Estimate.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!est) throw new AppError('Estimate not found', 404);
    if (est.status === 'CONVERTED') throw new AppError('This estimate was converted to a sale; cancel the sale instead', 409);
    if (est.status === 'CANCELLED') throw new AppError('This estimate is already cancelled', 409);
    est.status = 'CANCELLED';
    await est.save({ transaction: t });
    await event(est, 'CANCELLED', req, t, req.body.reason || null);
    await t.commit();
    res.json(est);
  } catch (err) { await t.rollback(); next(err); }
};

// Read-only: what would this estimate cost TODAY (stock, rates, GST), line by line? Nothing is changed.
export const requote = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const est = await Estimate.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t });
    if (!est) throw new AppError('Estimate not found', 404);
    const lines = await EstimateItem.findAll({ where: { estimate_id: est.id }, order: [['id', 'ASC']], transaction: t });
    const items = lines.map((l) => ({ item_id: l.item_id, source: l.source, quantity: l.quantity, weight_removed: l.weight_removed ? Number(l.weight_removed) : undefined }));
    const { quotes, total } = await quoteAll({ tenant_id: est.tenant_id, branch_id: est.branch_id, items, discount: est.discount_amount, t });
    await t.rollback();
    res.json({
      quoted_total: Number(est.total_amount), current_total: total, changed: Math.abs(total - Number(est.total_amount)) > 0.004,
      lines: quotes.map((x, i) => ({ item_id: x.item.id, quoted: Number(lines[i].quoted_total), current: x.q.lineFinalPrice, gold_rate_then: Number(lines[i].quoted_gold_rate), gold_rate_now: x.q.b.gold_rate_used || 0 })),
    });
  } catch (err) { await t.rollback(); next(err); }
};

// Estimate -> confirmed sale / GST invoice. Body: payments / advance_amount / exchange_credits / document_type /
// place_of_supply exactly as for a normal sale, plus confirm_price_change and allow_expired.
export const convertEstimate = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const est = await Estimate.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!est) throw new AppError('Estimate not found', 404);
    if (est.status === 'CONVERTED') {
      const sale = await Sale.findByPk(est.converted_sale_id, { transaction: t });
      throw new AppError(`This estimate was already converted to ${sale ? sale.sale_number : 'a sale'}. Stock is deducted only once.`, 409);
    }
    if (est.status === 'CANCELLED') throw new AppError('This estimate is cancelled', 409);
    if (est.valid_until && est.valid_until < today() && !req.body.allow_expired) {
      throw new AppError(`This estimate expired on ${est.valid_until}. Re-send with allow_expired=true to convert it at today's prices.`, 409);
    }
    const lines = await EstimateItem.findAll({ where: { estimate_id: est.id }, order: [['id', 'ASC']], transaction: t });
    const passthrough = {};
    ['payments', 'advance_amount', 'exchange_credits', 'document_type', 'place_of_supply', 'payment_status', 'payment_mode', 'paid_amount'].forEach((k) => { if (req.body[k] !== undefined) passthrough[k] = req.body[k]; });
    // An estimate carries no payment of its own; if none is supplied the converted bill is left UNPAID (not "PAID").
    if (passthrough.payments === undefined && passthrough.payment_status === undefined && passthrough.advance_amount === undefined && passthrough.exchange_credits === undefined) passthrough.payments = [];

    const sale = await postSale({
      tenant_id: est.tenant_id, branch_id: est.branch_id, user: req.user, estimate_id: est.id,
      body: {
        ...passthrough, customer_id: est.customer_id, discount_amount: est.discount_amount,
        items: lines.map((l) => ({ item_id: l.item_id, source: l.source, quantity: l.quantity, weight_removed: l.weight_removed ? Number(l.weight_removed) : undefined })),
      },
    }, t);

    const saleLines = await SaleItem.findAll({ where: { sale_id: sale.id }, order: [['id', 'ASC']], transaction: t });
    const diff = r2(Number(sale.total_amount) - Number(est.total_amount));
    if (Math.abs(diff) > 0.004 && !req.body.confirm_price_change) {
      throw new AppError(`Prices changed since this estimate: it was ${Number(est.total_amount).toFixed(2)}, the bill now comes to ${Number(sale.total_amount).toFixed(2)} (${diff > 0 ? '+' : ''}${diff.toFixed(2)}). `
        + 'Use POST /estimates/:id/requote to see each line, then re-send with confirm_price_change=true to accept the new price. Nothing was sold.', 409);
    }
    est.status = 'CONVERTED';
    est.converted_sale_id = sale.id;
    await est.save({ transaction: t });
    await event(est, 'CONVERTED', req, t, null, {
      sale_id: sale.id, sale_number: sale.sale_number, estimate_total: Number(est.total_amount), final_total: Number(sale.total_amount), price_changed: Math.abs(diff) > 0.004,
      lines: saleLines.map((s, i) => ({ quoted: Number(lines[i].quoted_total), final: Number(s.final_price) })),
    });
    await t.commit();
    res.status(201).json({ estimate: est, sale: { id: sale.id, sale_number: sale.sale_number, total_amount: Number(sale.total_amount), payment_status: sale.payment_status }, price_difference: diff });
  } catch (err) { await t.rollback(); next(err); }
};
