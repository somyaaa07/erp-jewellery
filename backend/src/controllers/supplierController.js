// controllers/supplierController.js (redesigned from vendorController.js)
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';

import { nextDocumentNumber } from '../utils/documentNumber.js';
import { syncSupplierCache, supplierBalance } from '../utils/supplierLedger.js';

const { Supplier, SupplierLedger, sequelize } = db;

export const DEFAULT_SUPPLIER_TYPES = ['BULLION', 'RAW_GOLD', 'RAW_SILVER', 'READY_MADE_WHOLESALER', 'MANUFACTURER', 'JOB_WORK', 'MIXED'];

function cleanTypes(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new AppError('supplier_types must be a list', 400);
  const out = [...new Set(value.map((v) => String(v).trim().toUpperCase().replace(/\s+/g, '_')).filter(Boolean))];
  if (out.some((v) => v.length > 40)) throw new AppError('A supplier type is too long', 400);
  return out;
}

function cleanOpening(body) {
  const money = Number(body.opening_balance || 0);
  const metal = Number(body.opening_metal_balance_fine || 0);
  if (!Number.isFinite(money) || !Number.isFinite(metal)) throw new AppError('Opening balances must be numbers', 400);
  return { money, metal };
}

// GSTIN: 15 chars; PAN: 10 chars. Format only - we do not call any registry.
function checkIds(body) {
  if (body.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(String(body.gstin).trim().toUpperCase())) {
    throw new AppError('GSTIN format is invalid', 400);
  }
  if (body.pan_number && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(body.pan_number).trim().toUpperCase())) {
    throw new AppError('PAN format is invalid', 400);
  }
}

export const listSupplierTypes = (req, res) => res.json(DEFAULT_SUPPLIER_TYPES);

export const createSupplier = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const branch_id = req.scope.branch_id || req.body.branch_id;
    if (!branch_id) throw new AppError('branch_id is required', 400);
    if (!req.body.name || !String(req.body.name).trim()) throw new AppError('name is required', 400);
    checkIds(req.body);
    const opening = cleanOpening(req.body);

    let code = req.body.code ? String(req.body.code).trim().toUpperCase() : null;
    if (code) {
      const dup = await Supplier.findOne({ where: { tenant_id: req.scope.tenant_id, code }, transaction: t });
      if (dup) throw new AppError(`Supplier code ${code} is already used`, 409);
    } else {
      code = await nextDocumentNumber({ tenant_id: req.scope.tenant_id, doc_type: 'SUPPLIER', prefix: 'SUP', transaction: t });
    }

    const supplier = await Supplier.create({
      tenant_id: req.scope.tenant_id, branch_id, code,
      name: String(req.body.name).trim(), business_name: req.body.business_name, gstin: req.body.gstin ? String(req.body.gstin).trim().toUpperCase() : null,
      phone: req.body.phone, email: req.body.email, address: req.body.address,
      opening_balance: opening.money, opening_metal_balance_fine: opening.metal,
      contact_person: req.body.contact_person, city: req.body.city, state: req.body.state,
      pincode: req.body.pincode, pan_number: req.body.pan_number ? String(req.body.pan_number).trim().toUpperCase() : null,
      bank_name: req.body.bank_name, bank_account_number: req.body.bank_account_number, bank_ifsc: req.body.bank_ifsc,
      supplier_types: cleanTypes(req.body.supplier_types) || [], payment_terms: req.body.payment_terms, notes: req.body.notes,
    }, { transaction: t, userId: req.user.id });

    await syncSupplierCache({ supplier_id: supplier.id, transaction: t });
    await t.commit();
    res.status(201).json(supplier);
  } catch (err) { await t.rollback(); next(err); }
};

export const listSuppliers = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id;

    const suppliers = await Supplier.findAll({ where, include: [SupplierLedger], order: [['name', 'ASC']] });
    res.json(suppliers);
  } catch (err) { next(err); }
};

export const getSupplier = async (req, res, next) => {
  try {
    const supplier = await Supplier.findOne({
      where: { id: req.params.id, tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}) },
      include: [SupplierLedger],
    });
    if (!supplier) throw new AppError('Supplier not found', 404);
    const balance = await supplierBalance({ supplier_id: supplier.id });
    res.json({ ...supplier.toJSON(), balance });
  } catch (err) { next(err); }
};

// Opening balances are fixed history once posted and are NOT editable here (they would silently
// change the account); correct a mistake with a debit/credit adjustment.
export const updateSupplier = async (req, res, next) => {
  try {
    const supplier = await Supplier.findOne({
      where: { id: req.params.id, tenant_id: req.scope.tenant_id, ...(req.scope.branch_id ? { branch_id: req.scope.branch_id } : {}) },
    });
    if (!supplier) throw new AppError('Supplier not found', 404);
    checkIds(req.body);

    if (req.body.code !== undefined && String(req.body.code).trim().toUpperCase() !== supplier.code) {
      const code = String(req.body.code).trim().toUpperCase();
      if (!code) throw new AppError('code cannot be empty', 400);
      const dup = await Supplier.findOne({ where: { tenant_id: req.scope.tenant_id, code } });
      if (dup) throw new AppError(`Supplier code ${code} is already used`, 409);
      supplier.code = code;
    }
    if (req.body.supplier_types !== undefined) supplier.supplier_types = cleanTypes(req.body.supplier_types) || [];
    ['name', 'business_name', 'gstin', 'phone', 'email', 'address', 'is_active', 'payment_terms', 'notes',
      'contact_person', 'city', 'state', 'pincode', 'pan_number', 'bank_name', 'bank_account_number', 'bank_ifsc'].forEach((f) => {
      if (req.body[f] !== undefined) supplier[f] = req.body[f];
    });
    if (supplier.gstin) supplier.gstin = String(supplier.gstin).trim().toUpperCase();
    if (supplier.pan_number) supplier.pan_number = String(supplier.pan_number).trim().toUpperCase();
    await supplier.save({ userId: req.user.id });
    res.json(supplier);
  } catch (err) { next(err); }
};
