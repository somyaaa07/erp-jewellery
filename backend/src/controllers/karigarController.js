// controllers/karigarController.js - karigar master, issue challans, receipts + reconciliation,
// piece-wise issues, settlement and ledgers. Metal moves through the metal ledger; the karigar's
// own account (money + fine metal) is the append-only karigar ledger. Both post in ONE transaction.
import crypto from 'crypto';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { fineWeight, roundMoney, sumWeights } from '../utils/decimal.js';
import { bucket, postMovement, bucketRows, resolvePurityPercent } from '../utils/metalLedger.js';
import { postKarigarEntry, karigarBalance, holderRef } from '../utils/karigarLedger.js';
import { createItemInternal } from './itemController.js';

const {
  sequelize, Karigar, KarigarLedgerEntry, KarigarIssue, KarigarReceipt, KarigarPieceIssue, MetalLot, Location, Item, ProductMaster,
} = db;

const APPROVER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const scopeWhere = (req, extra = {}) => ({
  tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}), ...extra,
});
const reqKey = (req, prefix) => {
  const given = req.body?.request_id || req.get('Idempotency-Key');
  return given ? `REQ:${String(given).slice(0, 100)}` : `${prefix}:${crypto.randomUUID()}`;
};
const branchOf = (req) => {
  const b = req.scope.branch_id || req.body?.branch_id || req.query?.branch_id;
  if (!b) throw new AppError('branch_id is required', 400);
  return Number(b);
};
async function loadKarigar(req, id, t) {
  const k = await Karigar.findOne({ where: scopeWhere(req, { id }), transaction: t });
  if (!k) throw new AppError('Karigar not found', 404);
  return k;
}
async function assertLocation(req, location_id, branch_id, t) {
  if (!location_id) return null;
  const loc = await Location.findOne({ where: { id: location_id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t });
  if (!loc) throw new AppError('Location not found in this branch', 404);
  return loc.id;
}

// ---------------------------------------------------------------- master
export const createKarigar = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const b = req.body;
    if (!b.name || !String(b.name).trim()) throw new AppError('name is required', 400);
    const num = (v, label, max = Infinity) => {
      const n = Number(v ?? 0);
      if (!Number.isFinite(n) || n < 0 || n > max) throw new AppError(`${label} is invalid`, 400);
      return n;
    };
    if (b.labour_rate_type && !['PER_GRAM', 'PER_PIECE', 'FIXED'].includes(b.labour_rate_type)) throw new AppError('labour_rate_type must be PER_GRAM, PER_PIECE or FIXED', 400);
    let code = b.code ? String(b.code).trim().toUpperCase() : null;
    if (code) {
      if (await Karigar.findOne({ where: { tenant_id: req.scope.tenant_id, code }, transaction: t })) throw new AppError(`Karigar code ${code} is already used`, 409);
    } else {
      code = await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'KARIGAR', prefix: 'KAR', transaction: t });
    }
    const k = await Karigar.create({
      tenant_id: req.scope.tenant_id, branch_id, code, name: String(b.name).trim(), phone: b.phone, email: b.email, address: b.address,
      specialization: b.specialization, labour_rate: num(b.labour_rate, 'labour_rate'), labour_rate_type: b.labour_rate_type || 'PER_GRAM',
      wastage_percent: num(b.wastage_percent, 'wastage_percent', 100), max_loss_percent: num(b.max_loss_percent, 'max_loss_percent', 100),
      payment_terms: b.payment_terms, opening_balance: Number(b.opening_balance || 0), opening_metal_balance_fine: Number(b.opening_metal_balance_fine || 0),
      notes: b.notes,
    }, { transaction: t, userId: req.user.id });
    await t.commit();
    res.status(201).json(k);
  } catch (err) { await t.rollback(); next(err); }
};

export const listKarigars = async (req, res, next) => {
  try {
    const where = scopeWhere(req);
    if (!req.scope.branch_id && req.query.branch_id) where.branch_id = req.query.branch_id;
    if (req.query.active === 'true') where.is_active = true;
    res.json(await Karigar.findAll({ where, order: [['name', 'ASC']] }));
  } catch (err) { next(err); }
};

export const getKarigar = async (req, res, next) => {
  try {
    const k = await loadKarigar(req, req.params.id);
    res.json({ ...k.toJSON(), balance: await karigarBalance({ karigar_id: k.id }) });
  } catch (err) { next(err); }
};

// Opening balances are history; labour / wastage terms apply to FUTURE challans (issued ones keep their agreed terms).
export const updateKarigar = async (req, res, next) => {
  try {
    const k = await loadKarigar(req, req.params.id);
    const b = req.body;
    if (b.code !== undefined && String(b.code).trim().toUpperCase() !== k.code) {
      const code = String(b.code).trim().toUpperCase();
      if (!code) throw new AppError('code cannot be empty', 400);
      if (await Karigar.findOne({ where: { tenant_id: req.scope.tenant_id, code } })) throw new AppError(`Karigar code ${code} is already used`, 409);
      k.code = code;
    }
    ['name', 'phone', 'email', 'address', 'specialization', 'labour_rate', 'labour_rate_type', 'wastage_percent', 'max_loss_percent', 'payment_terms', 'is_active', 'notes']
      .forEach((f) => { if (b[f] !== undefined) k[f] = b[f]; });
    await k.save({ userId: req.user.id });
    res.json(k);
  } catch (err) { next(err); }
};

// ---------------------------------------------------------------- bulk metal issue (challan)
export const createIssue = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const b = req.body;
    const karigar = await loadKarigar(req, b.karigar_id, t);
    if (!karigar.is_active) throw new AppError('This karigar is inactive', 409);
    const gross = r3(b.gross_weight);
    if (!(gross > 0)) throw new AppError('gross_weight must be greater than 0', 400);
    const lot = await MetalLot.findOne({ where: { id: b.metal_lot_id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t });
    if (!lot) throw new AppError('Metal lot not found in this branch', 404);
    if (lot.purity_percent === null) throw new AppError('This lot has no purity percentage, so fine weight cannot be issued safely. Set the purity on the lot first.', 409);
    const from_location_id = await assertLocation(req, b.from_location_id, branch_id, t);

    const fine = fineWeight(gross, lot.purity_percent);
    const issue = await KarigarIssue.create({
      tenant_id: req.scope.tenant_id, branch_id, karigar_id: karigar.id, issue_date: b.issue_date || new Date().toISOString().slice(0, 10),
      challan_number: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'KARIGAR_ISSUE', prefix: 'KI', transaction: t }),
      metal_lot_id: lot.id, purity_percent: lot.purity_percent, gross_weight: gross, fine_weight: fine,
      expected_designs: b.expected_designs || null, expected_pieces: b.expected_pieces || null, expected_return_date: b.expected_return_date || null,
      agreed_labour_rate: karigar.labour_rate, agreed_labour_type: karigar.labour_rate_type, agreed_wastage_percent: karigar.wastage_percent,
      outstanding_fine: fine, outstanding_gross: gross, notes: b.notes || null, created_by: req.user.id,
    }, { transaction: t });

    await postMovement({
      tenant_id: req.scope.tenant_id, branch_id, lot_id: lot.id, movement_type: 'ISSUE',
      from: bucket('AVAILABLE', from_location_id), to: bucket('WITH_KARIGAR', null, 'KARIGAR', holderRef(karigar.id)),
      gross_weight: gross, doc_type: 'KARIGAR_ISSUE', doc_id: issue.id, idempotency_key: `KI:${issue.id}:issue`,
      reason: `Challan ${issue.challan_number} to ${karigar.name}`, user_id: req.user.id, transaction: t,
    });
    await postKarigarEntry({
      tenant_id: req.scope.tenant_id, branch_id, karigar_id: karigar.id, entry_type: 'METAL_ISSUE', fine_metal: fine,
      doc_type: 'KARIGAR_ISSUE', doc_id: issue.id, reason: `Challan ${issue.challan_number}`, idempotency_key: `KI:${issue.id}:ledger`, user_id: req.user.id, transaction: t,
    });
    await t.commit();
    res.status(201).json(issue);
  } catch (err) { await t.rollback(); next(err); }
};

export const listIssues = async (req, res, next) => {
  try {
    const where = scopeWhere(req);
    if (!req.scope.branch_id && req.query.branch_id) where.branch_id = req.query.branch_id;
    if (req.query.karigar_id) where.karigar_id = req.query.karigar_id;
    if (req.query.status) where.status = req.query.status;
    res.json(await KarigarIssue.findAll({ where, order: [['id', 'DESC']] }));
  } catch (err) { next(err); }
};

export const getIssue = async (req, res, next) => {
  try {
    const issue = await KarigarIssue.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!issue) throw new AppError('Challan not found', 404);
    const receipts = await KarigarReceipt.findAll({ where: { issue_id: issue.id }, order: [['id', 'ASC']] });
    res.json({ issue, receipts });
  } catch (err) { next(err); }
};

// ---------------------------------------------------------------- receipt + reconciliation
// Fine-metal reconciliation:  outstanding = issued fine - finished fine - recoverable scrap fine - approved loss.
// Alloy added is recorded but never counted as fine, so 24K -> 22K conversion cannot hide a shortage.
// Physical loss, scrap, commercial wastage and labour are four separate things and are posted separately.
export const createReceipt = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const b = req.body;
    const issue = await KarigarIssue.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!issue) throw new AppError('Challan not found', 404);
    if (issue.status === 'CLOSED') throw new AppError('This challan is already closed', 409);
    const karigar = await Karigar.findByPk(issue.karigar_id, { transaction: t });
    const quality = b.quality_result || 'PASSED';
    if (!['PASSED', 'REWORK', 'REJECTED'].includes(quality)) throw new AppError('quality_result must be PASSED, REWORK or REJECTED', 400);
    const receiptNo = await nextDocumentNumber({ tenant_id: issue.tenant_id, doc_type: 'KARIGAR_RECEIPT', prefix: 'KR', transaction: t });
    const received_date = b.received_date || new Date().toISOString().slice(0, 10);
    const base = {
      tenant_id: issue.tenant_id, branch_id: issue.branch_id, issue_id: issue.id, karigar_id: issue.karigar_id, receipt_number: receiptNo,
      received_date, quality_result: quality, notes: b.notes || null, created_by: req.user.id,
    };

    // A failed inspection is recorded, but it moves no metal and creates no stock.
    if (quality !== 'PASSED') {
      const row = await KarigarReceipt.create({ ...base, outstanding_fine_after: issue.outstanding_fine }, { transaction: t });
      await t.commit();
      return res.status(201).json({ receipt: row, issue, accepted: false });
    }

    // ---- 1. finished pieces
    const pieces = Array.isArray(b.pieces) ? b.pieces : [];
    const priced = [];
    for (const [i, p] of pieces.entries()) {
      const product = await ProductMaster.findOne({ where: { id: p.product_master_id, tenant_id: issue.tenant_id }, transaction: t });
      if (!product) throw new AppError(`Piece ${i + 1}: design not found`, 404);
      const gross_w = r3(p.gross_weight);
      const stone = r3(p.stone_weight || 0);
      const qty = Number(p.pieces || 1);
      if (!(gross_w > 0) || stone < 0 || stone >= gross_w) throw new AppError(`Piece ${i + 1}: weights are invalid (gross must exceed stone weight)`, 400);
      if (!Number.isInteger(qty) || qty < 1) throw new AppError(`Piece ${i + 1}: pieces must be a whole number`, 400);
      const code = p.purity || product.default_purity;
      const pct = await resolvePurityPercent({ tenant_id: issue.tenant_id, metal_type: product.metal_type, purity_code: code, explicit: p.purity_percent, transaction: t });
      if (pct === null) throw new AppError(`Piece ${i + 1}: purity percentage is unknown for ${code}. Enter purity_percent.`, 400);
      const net = r3(gross_w - stone);
      priced.push({ p, product, gross_w, stone, qty, code, pct, net, fine: fineWeight(net, pct) });
    }
    const finished_gross = sumWeights(priced.map((x) => x.gross_w));
    const finished_net = sumWeights(priced.map((x) => x.net));
    const finished_fine = sumWeights(priced.map((x) => x.fine));

    // ---- 2. recoverable scrap
    const scrap = b.scrap || null;
    const scrap_gross = scrap ? r3(scrap.gross_weight) : 0;
    let scrap_fine = 0;
    if (scrap_gross > 0) {
      const spct = Number(scrap.purity_percent);
      if (!(spct > 0 && spct <= 100)) throw new AppError('scrap.purity_percent must be between 0 and 100', 400);
      scrap_fine = fineWeight(scrap_gross, spct);
    }

    // ---- 3. physical loss: tolerated up to the karigar's limit, anything above needs a manager's approval
    const loss = r3(b.approved_loss_fine || 0);
    if (loss < 0) throw new AppError('approved_loss_fine cannot be negative', 400);
    let loss_approved_by = null;
    if (loss > 0) {
      if (!b.loss_reason || !String(b.loss_reason).trim()) throw new AppError('A reason is required for approved loss', 400);
      const tolerated = (Number(issue.fine_weight) * Number(karigar.max_loss_percent)) / 100;
      const alreadyLost = Number((await KarigarReceipt.sum('approved_loss_fine', { where: { issue_id: issue.id }, transaction: t })) || 0);
      if (alreadyLost + loss > tolerated + 0.0005) {
        if (!b.approve_over_tolerance) throw new AppError(`Loss of ${loss.toFixed(3)} g fine exceeds the ${tolerated.toFixed(3)} g tolerated for this karigar. A manager must approve it.`, 409);
        if (!APPROVER_ROLES.includes(req.user.role)) throw new AppError('Only a manager or admin can approve loss above the tolerance', 403);
      }
      loss_approved_by = req.user.id;
    }

    const accounted = sumWeights([finished_fine, scrap_fine, loss]);
    if (!(accounted > 0) && !(Number(b.alloy_added_gross) > 0)) throw new AppError('Nothing to receive: add finished pieces, scrap or approved loss', 400);
    if (accounted > Number(issue.outstanding_fine) + 0.0005) {
      throw new AppError(`This receipt accounts for ${accounted.toFixed(3)} g fine but only ${Number(issue.outstanding_fine).toFixed(3)} g is outstanding on ${issue.challan_number}. Check the weights/purity (alloy is not fine metal).`, 409);
    }
    const out_after = Math.max(0, sumWeights([issue.outstanding_fine, -accounted]));
    const closing = out_after <= 0.0005;

    // ---- 4. metal ledger: release the matching metal from the karigar's holding
    const pct = Number(issue.purity_percent);
    const release = closing ? Number(issue.outstanding_gross) : Math.min(Number(issue.outstanding_gross), r3((accounted * 100) / pct));
    const scrap_equiv = Math.min(release, r3((scrap_fine * 100) / pct));
    const consumed = r3(release - scrap_equiv);
    const held = bucket('WITH_KARIGAR', null, 'KARIGAR', holderRef(issue.karigar_id));
    if (consumed > 0) {
      await postMovement({
        tenant_id: issue.tenant_id, branch_id: issue.branch_id, lot_id: issue.metal_lot_id, movement_type: 'CONSUMPTION', from: held, gross_weight: consumed,
        doc_type: 'KARIGAR_RECEIPT', doc_id: issue.id, idempotency_key: `KR:${receiptNo}:consume`, reason: `Finished goods / approved loss, ${receiptNo}`, user_id: req.user.id, transaction: t,
      });
    }
    let scrap_lot_id = null;
    if (scrap_gross > 0) {
      if (scrap_equiv > 0) {
        await postMovement({
          tenant_id: issue.tenant_id, branch_id: issue.branch_id, lot_id: issue.metal_lot_id, movement_type: 'CONSUMPTION', from: held, gross_weight: scrap_equiv,
          doc_type: 'KARIGAR_RECEIPT', doc_id: issue.id, idempotency_key: `KR:${receiptNo}:scrap-out`, reason: `Scrap returned, ${receiptNo}`, user_id: req.user.id, transaction: t,
        });
      }
      const scrapLoc = await assertLocation(req, scrap.location_id, issue.branch_id, t);
      const lot = await MetalLot.create({
        tenant_id: issue.tenant_id, branch_id: issue.branch_id, metal_type: (await MetalLot.findByPk(issue.metal_lot_id, { transaction: t })).metal_type, material_class: 'SCRAP',
        lot_no: await nextDocumentNumber({ tenant_id: issue.tenant_id, doc_type: 'METAL_LOT', prefix: 'LOT', transaction: t }),
        purity_code: scrap.purity_code || `${Number(scrap.purity_percent)}%`, purity_percent: scrap.purity_percent, cost_per_gram: 0,
        source_type: 'KARIGAR_RECEIPT', source_id: issue.id, remarks: `Scrap from ${issue.challan_number}`,
      }, { transaction: t });
      await postMovement({
        tenant_id: issue.tenant_id, branch_id: issue.branch_id, lot_id: lot.id, movement_type: 'RECEIPT', to: bucket('AVAILABLE', scrapLoc), gross_weight: scrap_gross,
        doc_type: 'KARIGAR_RECEIPT', doc_id: issue.id, idempotency_key: `KR:${receiptNo}:scrap-in`, reason: `Scrap from ${issue.challan_number}`, user_id: req.user.id, transaction: t,
      });
      scrap_lot_id = lot.id;
    }

    // ---- 5. finished stock (tagged items), one per piece line
    const createdItems = [];
    for (const x of priced) {
      const location_id = await assertLocation(req, x.p.location_id || b.location_id, issue.branch_id, t);
      if (!location_id) throw new AppError('location_id is required to place finished pieces', 400);
      const item = await createItemInternal({
        tenant_id: issue.tenant_id, branch_id: issue.branch_id, location_id, product_master_id: x.product.id,
        mode: x.qty > 1 ? 'BULK' : 'PIECE', huid_code: x.p.huid_code || null,
        total_pieces: x.qty, total_gross_weight: x.gross_w, total_net_weight: x.net, gross_weight: x.gross_w, less_weight: x.stone || undefined,
        purity: x.code, source_type: 'MANUFACTURING', source_reference_id: issue.id, channel: b.channel || 'RETAIL',
      }, { transaction: t, userId: req.user.id });
      createdItems.push(item);
    }

    // ---- 6. commercial wastage + labour (money/metal owed TO the karigar; no stock effect)
    const wastage = b.charge_wastage ? r3((finished_fine * Number(issue.agreed_wastage_percent)) / 100) : 0;
    const rate = Number(issue.agreed_labour_rate);
    let labour = 0;
    if (finished_gross > 0) {
      if (issue.agreed_labour_type === 'PER_GRAM') labour = roundMoney(rate * finished_net);
      else if (issue.agreed_labour_type === 'PER_PIECE') labour = roundMoney(rate * priced.reduce((a, x) => a + x.qty, 0));
      else labour = roundMoney(rate);
    }

    const receipt = await KarigarReceipt.create({
      ...base, pieces: priced.map((x) => ({ product_master_id: x.product.id, design_code: x.product.design_code, gross_weight: x.gross_w, stone_weight: x.stone, net_weight: x.net, pieces: x.qty, purity: x.code, purity_percent: x.pct, fine_weight: x.fine })),
      finished_gross, finished_net, finished_fine, scrap_gross, scrap_fine, scrap_lot_id, alloy_added_gross: r3(b.alloy_added_gross || 0),
      approved_loss_fine: loss, loss_reason: loss > 0 ? String(b.loss_reason).trim() : null, loss_approved_by,
      commercial_wastage_fine: wastage, labour_amount: labour, outstanding_fine_after: out_after,
    }, { transaction: t });

    const common = { tenant_id: issue.tenant_id, branch_id: issue.branch_id, karigar_id: issue.karigar_id, doc_type: 'KARIGAR_RECEIPT', doc_id: receipt.id, user_id: req.user.id, transaction: t };
    const returned = sumWeights([finished_fine, scrap_fine]);
    if (returned > 0) await postKarigarEntry({ ...common, entry_type: 'METAL_RETURN', fine_metal: -returned, reason: `${receiptNo}: finished goods and scrap`, idempotency_key: `KR:${receiptNo}:return` });
    if (loss > 0) await postKarigarEntry({ ...common, entry_type: 'LOSS_WRITEOFF', fine_metal: -loss, reason: `${receiptNo}: ${String(b.loss_reason).trim()}`, idempotency_key: `KR:${receiptNo}:loss` });
    if (wastage > 0) await postKarigarEntry({ ...common, entry_type: 'WASTAGE_CHARGE', fine_metal: -wastage, reason: `${receiptNo}: agreed wastage ${Number(issue.agreed_wastage_percent)}%`, idempotency_key: `KR:${receiptNo}:wastage` });
    if (labour > 0) await postKarigarEntry({ ...common, entry_type: 'LABOUR', money: labour, reason: `${receiptNo}: labour`, idempotency_key: `KR:${receiptNo}:labour` });

    issue.outstanding_fine = out_after;
    issue.outstanding_gross = r3(Number(issue.outstanding_gross) - release);
    issue.status = closing ? 'CLOSED' : (issue.status === 'SHORTAGE_APPROVED' ? 'SHORTAGE_APPROVED' : 'PARTIAL');
    await issue.save({ transaction: t });

    await t.commit();
    res.status(201).json({ receipt, issue, items: createdItems, accepted: true, outstanding_fine: out_after });
  } catch (err) { await t.rollback(); next(err); }
};

// Closing a challan that still has metal outstanding needs an explicit, reasoned approval.
// The outstanding fine stays on the karigar's account as a liability (nothing is written off here).
export const closeIssue = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const issue = await KarigarIssue.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!issue) throw new AppError('Challan not found', 404);
    if (issue.status === 'CLOSED') throw new AppError('This challan is already closed', 409);
    if (Number(issue.outstanding_fine) > 0.0005) {
      if (!req.body.approve_shortage) throw new AppError(`${Number(issue.outstanding_fine).toFixed(3)} g fine is still outstanding. Receive it, or approve the shortage with a reason.`, 409);
      if (!APPROVER_ROLES.includes(req.user.role)) throw new AppError('Only a manager or admin can approve a shortage', 403);
      if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to approve a shortage', 400);
      issue.status = 'SHORTAGE_APPROVED';
    } else {
      issue.status = 'CLOSED';
    }
    issue.closure_note = req.body.reason ? String(req.body.reason).trim() : issue.closure_note;
    await issue.save({ transaction: t });
    await t.commit();
    res.json(issue);
  } catch (err) { await t.rollback(); next(err); }
};

// ---------------------------------------------------------------- settlement + ledger
export const addPayment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const k = await loadKarigar(req, req.params.id, t);
    const type = req.body.type || 'PAYMENT';
    if (!['PAYMENT', 'ADVANCE', 'RECOVERY'].includes(type)) throw new AppError('type must be PAYMENT, ADVANCE or RECOVERY', 400);
    const amount = roundMoney(req.body.amount);
    if (!(amount > 0)) throw new AppError('amount must be greater than 0', 400);
    if (type === 'PAYMENT') {
      const bal = await karigarBalance({ karigar_id: k.id, transaction: t });
      if (amount > bal.money + 0.004) throw new AppError(`Payment of ${amount.toFixed(2)} is more than the ${Math.max(bal.money, 0).toFixed(2)} owed. Record the extra as an advance.`, 409);
    }
    const { entry, replayed } = await postKarigarEntry({
      tenant_id: req.scope.tenant_id, branch_id: k.branch_id, karigar_id: k.id, entry_type: type, money: -amount, payment_mode: req.body.payment_mode || null,
      reason: req.body.reason || type, entry_date: req.body.paid_on || null, idempotency_key: reqKey(req, `KPAY:${k.id}`), user_id: req.user.id, transaction: t,
    });
    const balance = await karigarBalance({ karigar_id: k.id, transaction: t });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ entry, replayed, balance });
  } catch (err) { await t.rollback(); next(err); }
};

// Ledger-only correction (no stock effect). MONEY: CREDIT = we owe more, DEBIT = we owe less.
// METAL: DEBIT = karigar owes more fine metal, CREDIT = less. A reason is always required.
export const addAdjustment = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const k = await loadKarigar(req, req.params.id, t);
    const { kind, direction } = req.body;
    if (!['MONEY', 'METAL'].includes(kind)) throw new AppError('kind must be MONEY or METAL', 400);
    if (!['CREDIT', 'DEBIT'].includes(direction)) throw new AppError('direction must be CREDIT or DEBIT', 400);
    if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required for an adjustment', 400);
    const amount = kind === 'MONEY' ? roundMoney(req.body.amount) : r3(req.body.fine_weight);
    if (!(amount > 0)) throw new AppError('The amount must be greater than 0', 400);
    const { entry, replayed } = await postKarigarEntry({
      tenant_id: req.scope.tenant_id, branch_id: k.branch_id, karigar_id: k.id, entry_type: 'ADJUSTMENT',
      money: kind === 'MONEY' ? (direction === 'CREDIT' ? amount : -amount) : 0,
      fine_metal: kind === 'METAL' ? (direction === 'DEBIT' ? amount : -amount) : 0,
      reason: String(req.body.reason).trim(), idempotency_key: reqKey(req, `KADJ:${k.id}`), user_id: req.user.id, transaction: t,
    });
    const balance = await karigarBalance({ karigar_id: k.id, transaction: t });
    await t.commit();
    res.status(replayed ? 200 : 201).json({ entry, replayed, balance });
  } catch (err) { await t.rollback(); next(err); }
};

export const karigarLedger = async (req, res, next) => {
  try {
    const k = await loadKarigar(req, req.params.id);
    const entries = await KarigarLedgerEntry.findAll({ where: { karigar_id: k.id }, order: [['id', 'ASC']] });
    let money = Math.round(Number(k.opening_balance || 0) * 100);
    let fine = Math.round(Number(k.opening_metal_balance_fine || 0) * 1000);
    const lines = entries.map((e) => {
      money += Math.round(Number(e.money_amount) * 100); fine += Math.round(Number(e.fine_metal) * 1000);
      return { ...e.toJSON(), running_money: money / 100, running_fine_metal: fine / 1000 };
    });
    res.json({
      karigar: { id: k.id, code: k.code, name: k.name }, opening: { money: Number(k.opening_balance), fine_metal: Number(k.opening_metal_balance_fine) },
      balance: { money: money / 100, fine_metal: fine / 1000 }, entries: lines,
    });
  } catch (err) { next(err); }
};

// Karigar-wise metal report from the metal ledger, cross-checked against the open challans.
export const metalReport = async (req, res, next) => {
  try {
    const branch_id = req.scope.branch_id || req.query.branch_id || null;
    const rows = (await bucketRows({ tenant_id: req.scope.tenant_id, branch_id })).filter((r) => r.state === 'WITH_KARIGAR' && r.holder_type === 'KARIGAR');
    const karigars = await Karigar.findAll({ where: scopeWhere(req) });
    const issues = await KarigarIssue.findAll({ where: scopeWhere(req) });
    const out = karigars.map((k) => {
      const mine = rows.filter((r) => r.holder_ref === holderRef(k.id));
      const open = issues.filter((i) => i.karigar_id === k.id && i.status !== 'CLOSED');
      const ledgerFine = sumWeights(mine.map((r) => r.fine));
      const challanFine = sumWeights(open.map((i) => i.outstanding_fine));
      return {
        karigar_id: k.id, code: k.code, name: k.name, held_gross: sumWeights(mine.map((r) => r.gross)), held_fine: ledgerFine,
        open_challan_fine: challanFine, difference_fine: sumWeights([ledgerFine, -challanFine]), open_challans: open.length,
      };
    }).filter((r) => r.held_gross !== 0 || r.open_challans > 0);
    res.json({ rows: out, ok: out.every((r) => Math.abs(r.difference_fine) <= 0.002) });
  } catch (err) { next(err); }
};

// ---------------------------------------------------------------- piece-wise issue (repair, polishing...)
export const createPieceIssue = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const b = req.body;
    const karigar = await loadKarigar(req, b.karigar_id, t);
    if (!['REPAIR', 'POLISHING', 'RESIZING', 'STONE_SETTING', 'FINISHING', 'REWORK'].includes(b.purpose)) throw new AppError('purpose is invalid', 400);
    const item = await Item.findOne({ where: { id: b.item_id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!item) throw new AppError('Item not found in this branch', 404);
    if (item.status !== 'IN_STOCK') throw new AppError(`Only items that are in stock can be sent out (this one is ${item.status})`, 409);
    const row = await KarigarPieceIssue.create({
      tenant_id: req.scope.tenant_id, branch_id, karigar_id: karigar.id, item_id: item.id, purpose: b.purpose,
      challan_number: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'KARIGAR_PIECE_ISSUE', prefix: 'KP', transaction: t }),
      issue_date: b.issue_date || new Date().toISOString().slice(0, 10), expected_return_date: b.expected_return_date || null,
      weight_out: b.weight_out ?? null, condition_out: b.condition_out || null, created_by: req.user.id,
    }, { transaction: t });
    item.status = 'IN_REPAIR';
    await item.save({ transaction: t, userId: req.user.id });
    await t.commit();
    res.status(201).json(row);
  } catch (err) { await t.rollback(); next(err); }
};

export const returnPieceIssue = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const row = await KarigarPieceIssue.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!row) throw new AppError('Piece challan not found', 404);
    if (row.status === 'RETURNED') throw new AppError('This piece has already been returned', 409);
    const item = await Item.findOne({ where: { id: row.item_id, tenant_id: row.tenant_id }, transaction: t, lock: t.LOCK.UPDATE });
    if (!item || item.status !== 'IN_REPAIR') throw new AppError('The item is not marked as with the karigar', 409);
    const labour = roundMoney(req.body.labour_amount || 0);
    if (labour < 0) throw new AppError('labour_amount cannot be negative', 400);
    row.status = 'RETURNED';
    row.returned_on = req.body.returned_on || new Date().toISOString().slice(0, 10);
    row.weight_in = req.body.weight_in ?? null;
    row.condition_in = req.body.condition_in || null;
    row.labour_amount = labour;
    await row.save({ transaction: t });
    item.status = 'IN_STOCK';
    await item.save({ transaction: t, userId: req.user.id });
    if (labour > 0) {
      await postKarigarEntry({
        tenant_id: row.tenant_id, branch_id: row.branch_id, karigar_id: row.karigar_id, entry_type: 'LABOUR', money: labour, doc_type: 'KARIGAR_PIECE_ISSUE', doc_id: row.id,
        reason: `${row.challan_number}: ${row.purpose}`, idempotency_key: `KP:${row.id}:labour`, user_id: req.user.id, transaction: t,
      });
    }
    await t.commit();
    res.json(row);
  } catch (err) { await t.rollback(); next(err); }
};

export const listPieceIssues = async (req, res, next) => {
  try {
    const where = scopeWhere(req);
    if (!req.scope.branch_id && req.query.branch_id) where.branch_id = req.query.branch_id;
    if (req.query.status) where.status = req.query.status;
    if (req.query.karigar_id) where.karigar_id = req.query.karigar_id;
    res.json(await KarigarPieceIssue.findAll({ where, order: [['id', 'DESC']] }));
  } catch (err) { next(err); }
};
