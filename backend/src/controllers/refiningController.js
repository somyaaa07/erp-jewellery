// controllers/refiningController.js - old gold / scrap / any lot sent to a refiner and what comes back.
//
// Fine-metal reconciliation per job:  outstanding = issued fine - refined fine - recoverable scrap fine - approved loss.
// Process loss, recoverable scrap and the refiner's charge are three different things and are posted separately.
// Cost traceability: the refined/scrap lots inherit the cost of the source lots consumed plus the refiner's charge.
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { fineWeight, roundMoney, sumWeights } from '../utils/decimal.js';
import { bucket, postMovement } from '../utils/metalLedger.js';
import { postSupplierEntry } from '../utils/supplierLedger.js';

const {
  sequelize, RefiningJob, RefiningJobLine, RefiningReceipt, MetalLot, Supplier, Location,
} = db;
const APPROVER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const scopeWhere = (req, extra = {}) => ({
  tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}), ...extra,
});
const branchOf = (req) => {
  const b = req.scope.branch_id || req.body?.branch_id || req.query?.branch_id;
  if (!b) throw new AppError('branch_id is required', 400);
  return Number(b);
};
const holder = (jobId) => `R${jobId}`;
async function loc(req, id, branch_id, t) {
  if (!id) return null;
  const l = await Location.findOne({ where: { id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t });
  if (!l) throw new AppError('Location not found in this branch', 404);
  return l.id;
}

export const createJob = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = branchOf(req);
    const b = req.body;
    if (!b.refiner_name || !String(b.refiner_name).trim()) throw new AppError('refiner_name is required', 400);
    if (!Array.isArray(b.lines) || b.lines.length === 0) throw new AppError('Add at least one lot to send for refining', 400);
    if (b.supplier_id) {
      const s = await Supplier.findOne({ where: { id: b.supplier_id, tenant_id: req.scope.tenant_id }, transaction: t });
      if (!s) throw new AppError('Supplier not found', 404);
    }
    const seen = new Set();
    let metal = null;
    const prepared = [];
    for (const [i, l] of b.lines.entries()) {
      if (seen.has(Number(l.lot_id))) throw new AppError(`Line ${i + 1}: the same lot is listed twice`, 400);
      seen.add(Number(l.lot_id));
      const lot = await MetalLot.findOne({ where: { id: l.lot_id, tenant_id: req.scope.tenant_id, branch_id }, transaction: t });
      if (!lot) throw new AppError(`Line ${i + 1}: lot not found in this branch`, 404);
      if (lot.purity_percent === null) throw new AppError(`Line ${i + 1}: lot ${lot.lot_no} has no purity percentage`, 409);
      if (metal && lot.metal_type !== metal) throw new AppError('A refining job cannot mix different metals', 400);
      metal = lot.metal_type;
      const gross = r3(l.gross_weight);
      if (!(gross > 0)) throw new AppError(`Line ${i + 1}: gross_weight must be greater than 0`, 400);
      prepared.push({ lot, gross, fine: fineWeight(gross, lot.purity_percent), from: await loc(req, l.from_location_id, branch_id, t) });
    }
    const job = await RefiningJob.create({
      tenant_id: req.scope.tenant_id, branch_id, refiner_name: String(b.refiner_name).trim(), supplier_id: b.supplier_id || null,
      job_number: await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'REFINING', prefix: 'RF', transaction: t }),
      issue_date: b.issue_date || new Date().toISOString().slice(0, 10),
      issued_gross: sumWeights(prepared.map((x) => x.gross)), issued_fine: sumWeights(prepared.map((x) => x.fine)),
      outstanding_fine: sumWeights(prepared.map((x) => x.fine)), notes: b.notes || null, created_by: req.user.id,
    }, { transaction: t });
    for (const [i, x] of prepared.entries()) {
      await RefiningJobLine.create({
        tenant_id: req.scope.tenant_id, job_id: job.id, lot_id: x.lot.id, purity_percent: x.lot.purity_percent, gross_weight: x.gross, fine_weight: x.fine,
        outstanding_gross: x.gross, outstanding_fine: x.fine,
      }, { transaction: t });
      await postMovement({
        tenant_id: req.scope.tenant_id, branch_id, lot_id: x.lot.id, movement_type: 'ISSUE', from: bucket('AVAILABLE', x.from),
        to: bucket('UNDER_REFINING', null, 'REFINER', holder(job.id)), gross_weight: x.gross, doc_type: 'REFINING_JOB', doc_id: job.id,
        idempotency_key: `RF:${job.id}:${i}:issue`, reason: `Sent to ${job.refiner_name} (${job.job_number})`, user_id: req.user.id, transaction: t,
      });
    }
    await t.commit();
    res.status(201).json(job);
  } catch (err) { await t.rollback(); next(err); }
};

export const listJobs = async (req, res, next) => {
  try {
    const where = scopeWhere(req);
    if (!req.scope.branch_id && req.query.branch_id) where.branch_id = req.query.branch_id;
    if (req.query.status) where.status = req.query.status;
    res.json(await RefiningJob.findAll({ where, order: [['id', 'DESC']] }));
  } catch (err) { next(err); }
};

export const getJob = async (req, res, next) => {
  try {
    const job = await RefiningJob.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!job) throw new AppError('Refining job not found', 404);
    res.json({
      job, lines: await RefiningJobLine.findAll({ where: { job_id: job.id }, order: [['id', 'ASC']] }),
      receipts: await RefiningReceipt.findAll({ where: { job_id: job.id }, order: [['id', 'ASC']] }),
    });
  } catch (err) { next(err); }
};

export const createReceipt = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const b = req.body;
    const job = await RefiningJob.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!job) throw new AppError('Refining job not found', 404);
    if (job.status === 'CLOSED') throw new AppError('This refining job is already closed', 409);
    const lines = await RefiningJobLine.findAll({ where: { job_id: job.id }, order: [['id', 'ASC']], transaction: t });
    const metalType = (await MetalLot.findByPk(lines[0].lot_id, { transaction: t })).metal_type;

    const refined = b.refined || null; const scrap = b.scrap || null;
    const refined_gross = refined ? r3(refined.gross_weight) : 0;
    const scrap_gross = scrap ? r3(scrap.gross_weight) : 0;
    const pct = (o, label) => {
      const p = Number(o.purity_percent);
      if (!(p > 0 && p <= 100)) throw new AppError(`${label}.purity_percent is required and must be between 0 and 100`, 400);
      return p;
    };
    const refined_fine = refined_gross > 0 ? fineWeight(refined_gross, pct(refined, 'refined')) : 0;
    const scrap_fine = scrap_gross > 0 ? fineWeight(scrap_gross, pct(scrap, 'scrap')) : 0;
    const loss = r3(b.process_loss_fine || 0);
    if (loss < 0) throw new AppError('process_loss_fine cannot be negative', 400);
    if (loss > 0) {
      if (!b.loss_reason || !String(b.loss_reason).trim()) throw new AppError('A reason is required for process loss', 400);
      if (!APPROVER_ROLES.includes(req.user.role)) throw new AppError('Only a manager or admin can approve refining loss', 403);
    }
    const charges = roundMoney(b.charges || 0);
    if (charges < 0) throw new AppError('charges cannot be negative', 400);

    const accounted = sumWeights([refined_fine, scrap_fine, loss]);
    if (!(accounted > 0)) throw new AppError('Nothing to receive: add refined metal, scrap or approved loss', 400);
    if (accounted > Number(job.outstanding_fine) + 0.0005) {
      throw new AppError(`This receipt accounts for ${accounted.toFixed(3)} g fine but only ${Number(job.outstanding_fine).toFixed(3)} g is outstanding on ${job.job_number}`, 409);
    }
    const out_after = Math.max(0, sumWeights([job.outstanding_fine, -accounted]));
    const closing = out_after <= 0.0005;
    const receiptNo = await nextDocumentNumber({ tenant_id: job.tenant_id, doc_type: 'REFINING_RECEIPT', prefix: 'RR', transaction: t });

    // Release the matching metal from each source lot, pro rata to what is still at the refiner.
    let sourceCost = 0; let allocated = 0;
    for (const [i, line] of lines.entries()) {
      if (Number(line.outstanding_gross) <= 0) continue;
      const last = i === lines.length - 1;
      const share = closing ? Number(line.outstanding_fine)
        : (last ? r3(accounted - allocated) : r3((accounted * Number(line.outstanding_fine)) / Number(job.outstanding_fine)));
      const fineRelease = Math.min(Number(line.outstanding_fine), Math.max(0, share));
      allocated = r3(allocated + fineRelease);
      const gross = closing ? Number(line.outstanding_gross) : Math.min(Number(line.outstanding_gross), r3((fineRelease * 100) / Number(line.purity_percent)));
      if (gross > 0) {
        const srcLot = await MetalLot.findByPk(line.lot_id, { transaction: t });
        await postMovement({
          tenant_id: job.tenant_id, branch_id: job.branch_id, lot_id: line.lot_id, movement_type: 'CONSUMPTION',
          from: bucket('UNDER_REFINING', null, 'REFINER', holder(job.id)), gross_weight: gross, doc_type: 'REFINING_RECEIPT', doc_id: job.id,
          idempotency_key: `RF:${receiptNo}:consume:${line.id}`, reason: `Refined, ${receiptNo}`, user_id: req.user.id, transaction: t,
        });
        sourceCost += gross * Number(srcLot.cost_per_gram);
      }
      line.outstanding_gross = closing ? 0 : r3(Number(line.outstanding_gross) - gross);
      line.outstanding_fine = closing ? 0 : r3(Number(line.outstanding_fine) - fineRelease);
      await line.save({ transaction: t });
    }

    // Outputs carry the consumed source cost + the refiner's charge, shared by fine content (loss cost stays in the outputs).
    const totalCost = sourceCost + charges;
    const outFine = sumWeights([refined_fine, scrap_fine]);
    const mkLot = async (cls, gross, spec, share) => {
      const rec = await MetalLot.create({
        tenant_id: job.tenant_id, branch_id: job.branch_id, metal_type: metalType, material_class: cls,
        lot_no: await nextDocumentNumber({ tenant_id: job.tenant_id, doc_type: 'METAL_LOT', prefix: 'LOT', transaction: t }),
        purity_code: spec.purity_code || `${Number(spec.purity_percent)}%`, purity_percent: spec.purity_percent,
        cost_per_gram: Math.round(((totalCost * share) / gross) * 10000) / 10000, source_type: 'REFINING', source_id: job.id,
        remarks: `From ${job.job_number}`,
      }, { transaction: t });
      await postMovement({
        tenant_id: job.tenant_id, branch_id: job.branch_id, lot_id: rec.id, movement_type: 'RECEIPT', to: bucket('AVAILABLE', await loc(req, spec.location_id, job.branch_id, t)),
        gross_weight: gross, doc_type: 'REFINING_RECEIPT', doc_id: job.id, idempotency_key: `RF:${receiptNo}:in:${cls}`, reason: `From ${job.job_number}`, user_id: req.user.id, transaction: t,
      });
      return rec;
    };
    const refinedLot = refined_gross > 0 ? await mkLot('REFINED', refined_gross, refined, outFine > 0 ? refined_fine / outFine : 1) : null;
    const scrapLot = scrap_gross > 0 ? await mkLot('SCRAP', scrap_gross, scrap, outFine > 0 ? scrap_fine / outFine : 1) : null;

    const receipt = await RefiningReceipt.create({
      tenant_id: job.tenant_id, branch_id: job.branch_id, job_id: job.id, receipt_number: receiptNo, received_date: b.received_date || new Date().toISOString().slice(0, 10),
      refined_gross, refined_fine, refined_lot_id: refinedLot ? refinedLot.id : null, scrap_gross, scrap_fine, scrap_lot_id: scrapLot ? scrapLot.id : null,
      process_loss_fine: loss, loss_reason: loss > 0 ? String(b.loss_reason).trim() : null, charges, outstanding_fine_after: out_after, created_by: req.user.id,
    }, { transaction: t });

    if (charges > 0 && job.supplier_id) {
      await postSupplierEntry({
        tenant_id: job.tenant_id, branch_id: job.branch_id, supplier_id: job.supplier_id, entry_type: 'CREDIT_NOTE', money: charges, doc_type: 'REFINING_RECEIPT', doc_id: receipt.id,
        reason: `Refining charges ${receiptNo}`, idempotency_key: `RF:${receiptNo}:charges`, user_id: req.user.id, transaction: t,
      });
    }
    job.outstanding_fine = out_after;
    job.charges_total = roundMoney(Number(job.charges_total) + charges);
    job.status = closing ? 'CLOSED' : (job.status === 'SHORTAGE_APPROVED' ? 'SHORTAGE_APPROVED' : 'PARTIAL');
    await job.save({ transaction: t });
    await t.commit();
    res.status(201).json({ receipt, job, refined_lot: refinedLot, scrap_lot: scrapLot });
  } catch (err) { await t.rollback(); next(err); }
};

export const closeJob = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const job = await RefiningJob.findOne({ where: scopeWhere(req, { id: req.params.id }), transaction: t, lock: t.LOCK.UPDATE });
    if (!job) throw new AppError('Refining job not found', 404);
    if (job.status === 'CLOSED') throw new AppError('This refining job is already closed', 409);
    if (Number(job.outstanding_fine) > 0.0005) {
      if (!req.body.approve_shortage) throw new AppError(`${Number(job.outstanding_fine).toFixed(3)} g fine is still outstanding. Receive it, or approve the shortage with a reason.`, 409);
      if (!APPROVER_ROLES.includes(req.user.role)) throw new AppError('Only a manager or admin can approve a shortage', 403);
      if (!req.body.reason || !String(req.body.reason).trim()) throw new AppError('A reason is required to approve a shortage', 400);
      job.status = 'SHORTAGE_APPROVED';
    } else {
      job.status = 'CLOSED';
    }
    job.closure_note = req.body.reason ? String(req.body.reason).trim() : job.closure_note;
    await job.save({ transaction: t });
    await t.commit();
    res.json(job);
  } catch (err) { await t.rollback(); next(err); }
};

// Refined / scrap lots back to the source lots (and through them to old-gold vouchers).
export const traceJob = async (req, res, next) => {
  try {
    const job = await RefiningJob.findOne({ where: scopeWhere(req, { id: req.params.id }) });
    if (!job) throw new AppError('Refining job not found', 404);
    const lines = await RefiningJobLine.findAll({ where: { job_id: job.id } });
    const sources = [];
    for (const l of lines) {
      const lot = await MetalLot.findByPk(l.lot_id);
      sources.push({ lot_id: lot.id, lot_no: lot.lot_no, source_type: lot.source_type, source_id: lot.source_id, fine_weight: Number(l.fine_weight) });
    }
    const receipts = await RefiningReceipt.findAll({ where: { job_id: job.id } });
    res.json({
      job_number: job.job_number, sources,
      outputs: receipts.map((r) => ({ receipt_number: r.receipt_number, refined_lot_id: r.refined_lot_id, scrap_lot_id: r.scrap_lot_id, process_loss_fine: Number(r.process_loss_fine) })),
    });
  } catch (err) { next(err); }
};
