// controllers/saleController.js
// Production POS Billing Controller.
// Reuses models, connects pricingService, saleService, and returnService.

import { Op } from 'sequelize';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import {
  buildCartPricingQuote,
  calculateItemPrice,
} from '../services/pricingService.js';
import {
  checkoutSale,
  getPrintableSaleInvoice,
} from '../services/saleService.js';
import {
  processSaleReturn,
  getReturnableSaleItems,
} from '../services/returnService.js';

const {
  Sale,
  SaleItem,
  SalePayment,
  OldGoldEntry,
  SaleReturn,
  SaleReturnItem,
  Customer,
  Item,
  BulkItem,
  ProductMaster,
  Category,
  MetalDetail,
  StoneDetail,
  DisplayTrayItem,
  Invoice,
  Branch,
  User,
} = db;

/**
 * Resolves an inventory item for POS billing using identifier fallback hierarchy:
 * 1. Exact Item.barcode_value
 * 2. Exact Item.huid_code
 * 3. DisplayTrayItem.item_code (linking to Item)
 * 4. ProductMaster.design_code (unique per tenant, mapped to branch items)
 * 5. Barcode prefix (e.g. SKU prefix before '|')
 * 6. Item ID ('ITEM-123' or numeric '123')
 *
 * Enforces tenant isolation, branch scoping, and guards against ambiguous multi-matches.
 */
export async function findInventoryItemByCode({
  code,
  tenant_id,
  branch_id = null,
  options = {},
}) {
  const rawCode = String(code || '').trim();
  if (!rawCode) return null;

  const baseWhere = { tenant_id };
  if (branch_id) baseWhere.branch_id = branch_id;

  const fullInclude = [
    { model: ProductMaster, include: [Category] },
    MetalDetail,
    StoneDetail,
    BulkItem,
  ];

  // 1. Exact match on Item.barcode_value
  let item = await Item.findOne({
    where: { ...baseWhere, barcode_value: rawCode },
    include: fullInclude,
    ...options,
  });
  if (item) return item;

  // 2. Exact match on Item.huid_code (BIS hallmark code)
  const huidItems = await Item.findAll({
    where: { ...baseWhere, huid_code: rawCode },
    include: fullInclude,
    ...options,
  });
  if (huidItems.length === 1) {
    return huidItems[0];
  }
  if (huidItems.length > 1) {
    const inStock = huidItems.filter((i) => i.status === 'IN_STOCK');
    if (inStock.length === 1) return inStock[0];
    if (inStock.length > 1) {
      throw new AppError(
        `Multiple in-stock items found matching HUID "${rawCode}". Please scan the specific item barcode.`,
        409
      );
    }
    return huidItems[0];
  }

  // 3. Exact match on DisplayTrayItem.item_code
  const trayWhere = { tenant_id, item_code: rawCode };
  if (branch_id) trayWhere.branch_id = branch_id;
  const trayPiece = await DisplayTrayItem.findOne({
    where: trayWhere,
    ...options,
  });
  if (trayPiece && trayPiece.item_id) {
    const pieceItem = await Item.findOne({
      where: { ...baseWhere, id: trayPiece.item_id },
      include: fullInclude,
      ...options,
    });
    if (pieceItem) return pieceItem;
  }

  // 4. Match on ProductMaster.design_code (e.g. MR002 shown in Find Stock)
  const product = await ProductMaster.findOne({
    where: { tenant_id, design_code: rawCode },
    ...options,
  });
  if (product) {
    const designItems = await Item.findAll({
      where: { ...baseWhere, product_master_id: product.id },
      include: fullInclude,
      ...options,
    });
    if (designItems.length === 1) {
      return designItems[0];
    }
    if (designItems.length > 1) {
      const inStock = designItems.filter((i) => i.status === 'IN_STOCK');
      if (inStock.length === 1) return inStock[0];
      if (inStock.length > 1) {
        throw new AppError(
          `Multiple in-stock inventory items found for design "${rawCode}". Please scan the specific item barcode or HUID.`,
          409
        );
      }
      return designItems[0];
    }
  }

  // 5. Match on barcode prefix (e.g. 'SKU|...' or barcode without weight/purity suffix)
  const prefixItems = await Item.findAll({
    where: {
      ...baseWhere,
      barcode_value: { [Op.like]: `${rawCode}|%` },
    },
    include: fullInclude,
    ...options,
  });
  if (prefixItems.length === 1) {
    return prefixItems[0];
  }
  if (prefixItems.length > 1) {
    const inStock = prefixItems.filter((i) => i.status === 'IN_STOCK');
    if (inStock.length === 1) return inStock[0];
    if (inStock.length > 1) {
      throw new AppError(
        `Multiple in-stock items found matching code prefix "${rawCode}". Please scan the full barcode.`,
        409
      );
    }
    return prefixItems[0];
  }

  // 6. Match on Item ID ('ITEM-123' or numeric '123')
  let parsedId = null;
  if (/^ITEM-\d+$/i.test(rawCode)) {
    parsedId = parseInt(rawCode.replace(/^ITEM-/i, ''), 10);
  } else if (/^\d+$/.test(rawCode)) {
    parsedId = parseInt(rawCode, 10);
  }
  if (parsedId) {
    const idItem = await Item.findOne({
      where: { ...baseWhere, id: parsedId },
      include: fullInclude,
      ...options,
    });
    if (idItem) return idItem;
  }

  return null;
}

/**
 * Validates and resolves the authorized branch_id for the request.
 * - Non-admin users are strictly locked to their assigned req.scope.branch_id.
 * - Admin users (req.scope.branch_id === null) must specify an active branch belonging to the tenant.
 */
export async function resolveAuthorizedBranchId(req, requestedBranchId) {
  const tenant_id = req.scope?.tenant_id || req.user?.tenant_id;
  if (!tenant_id) {
    throw new AppError('Tenant context is required.', 401);
  }

  // Non-admin user with locked branch scope
  if (req.scope?.branch_id) {
    if (requestedBranchId && Number(requestedBranchId) !== Number(req.scope.branch_id)) {
      throw new AppError('You are not authorized to perform transactions for this branch.', 403);
    }
    return req.scope.branch_id;
  }

  // Admin user: check requested branch
  if (!requestedBranchId) {
    return null;
  }

  const branch = await Branch.findOne({
    where: {
      id: requestedBranchId,
      tenant_id,
      is_active: true,
    },
  });

  if (!branch) {
    throw new AppError('Invalid or unauthorized branch selected.', 400);
  }

  return branch.id;
}

/**
 * Barcode Scanner & Lookup Endpoint
 * GET /api/sales/item/barcode/:barcode
 * Validates tenant, branch, and IN_STOCK eligibility. Returns live pricing quote.
 */
export const lookupBarcode = async (req, res, next) => {
  try {
    const { barcode } = req.params;
    const requestedBranch = req.query?.branch_id || req.headers?.['x-branch-id'] || null;
    let branch_id = null;
    if (requestedBranch || req.scope?.branch_id) {
      branch_id = await resolveAuthorizedBranchId(req, requestedBranch);
    }

    const item = await findInventoryItemByCode({
      code: barcode,
      tenant_id: req.scope.tenant_id,
      branch_id,
    });

    if (!item) {
      throw new AppError(`No inventory item found matching barcode "${barcode}".`, 404);
    }

    if (item.status !== 'IN_STOCK') {
      throw new AppError(
        `Item #${item.id} is not available for sale (current status: ${item.status}).`,
        409
      );
    }

    // Default to Retail tray price if on tray; wholesale if stored in wholesale
    const defaultSource = item.is_tray_display ? 'TRAY' : 'WHOLESALE';
    const profileType = defaultSource === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL';

    let pricingQuote = null;
    let pricingError = null;
    try {
      pricingQuote = await calculateItemPrice(item, profileType);
    } catch (err) {
      pricingError = err.message;
    }

    res.json({
      id: item.id,
      mode: item.mode,
      huid_code: item.huid_code || null,
      barcode_value: item.barcode_value,
      status: item.status,
      channel: item.channel,
      is_tray_display: item.is_tray_display,
      branch_id: item.branch_id,
      product: {
        id: item.ProductMaster?.id,
        name: item.ProductMaster?.product_name || `Item #${item.id}`,
        design_code: item.ProductMaster?.design_code || '',
        category: item.ProductMaster?.Category?.name || '',
        metal_type: item.ProductMaster?.metal_type || item.MetalDetail?.metal_type || 'GOLD',
        hsn_code: item.ProductMaster?.hsn_code || '7113',
      },
      metal: item.MetalDetail
        ? {
            purity: item.MetalDetail.purity,
            gross_weight: Number(item.MetalDetail.gross_weight),
            net_weight: Number(item.MetalDetail.net_weight),
            less_weight: Number(item.MetalDetail.less_weight || 0),
          }
        : null,
      bulk_stock: item.mode === 'BULK' && item.BulkItem
        ? {
            total_pieces: Number(item.BulkItem.total_pieces),
            total_gross_weight: Number(item.BulkItem.total_gross_weight),
            tray_pieces: Number(item.BulkItem.tray_pieces),
            tray_gross_weight: Number(item.BulkItem.tray_gross_weight),
          }
        : null,
      stones: (item.StoneDetails || []).map((s) => ({
        id: s.id,
        stone_type: s.stone_type,
        stone_weight_carat: Number(s.stone_weight_carat),
        stone_rate: Number(s.stone_rate),
      })),
      default_source: defaultSource,
      pricing: pricingQuote,
      pricing_error: pricingError,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Live Cart Pricing Preview
 * POST /api/sales/pricing-preview
 * Server calculates authoritative subtotal, taxes, discounts, old gold credit, and payable total.
 */
export const previewPricing = async (req, res, next) => {
  try {
    const requestedBranch = req.body?.branch_id || req.headers?.['x-branch-id'];
    const branch_id = await resolveAuthorizedBranchId(req, requestedBranch);
    if (!branch_id) {
      throw new AppError('A branch is required for pricing preview. Please select an active branch.', 400);
    }

    const { items = [], old_gold_entries = [], discount_amount = 0 } = req.body || {};

    const quote = await buildCartPricingQuote({
      tenant_id: req.scope.tenant_id,
      branch_id,
      items,
      old_gold_entries,
      discount_amount,
    });

    res.json(quote);
  } catch (err) {
    next(err);
  }
};

/**
 * Atomic Checkout & Invoice Creation
 * POST /api/sales/checkout or POST /api/sales
 */
export const createSale = async (req, res, next) => {
  try {
    const requestedBranch = req.body?.branch_id || req.headers?.['x-branch-id'];
    const branch_id = await resolveAuthorizedBranchId(req, requestedBranch);
    if (!branch_id) {
      throw new AppError('A branch is required to create a sale. Please select an active branch.', 400);
    }

    const {
      customer_id,
      items,
      old_gold,
      payments,
      discount_amount,
      notes,
      sale_date,
    } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new AppError('Sale must contain at least one item.', 400);
    }

    const printableInvoice = await checkoutSale({
      tenant_id: req.scope.tenant_id,
      branch_id,
      user_id: req.user.id,
      customer_id,
      items,
      old_gold: old_gold || [],
      payments: payments || [],
      discount_amount: discount_amount || 0,
      notes,
      sale_date,
    });

    res.status(201).json(printableInvoice);
  } catch (err) {
    next(err);
  }
};

/**
 * Paginated and Filtered Sales List
 * GET /api/sales
 */
export const listSales = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };

    const branch_id = req.query.branch_id || req.scope.branch_id;
    if (branch_id) where.branch_id = branch_id;

    if (req.query.sale_type) where.sale_type = req.query.sale_type;
    if (req.query.payment_status) where.payment_status = req.query.payment_status;
    if (req.query.status) where.status = req.query.status;

    if (req.query.start_date && req.query.end_date) {
      where.sale_date = { [Op.between]: [req.query.start_date, req.query.end_date] };
    } else if (req.query.start_date) {
      where.sale_date = { [Op.gte]: req.query.start_date };
    } else if (req.query.end_date) {
      where.sale_date = { [Op.lte]: req.query.end_date };
    }

    if (req.query.customer_id) {
      where.customer_id = req.query.customer_id;
    }

    if (req.query.search) {
      const q = String(req.query.search).trim();
      where[Op.or] = [
        { sale_number: { [Op.like]: `%${q}%` } },
        { invoice_number: { [Op.like]: `%${q}%` } },
        { '$Customer.name$': { [Op.like]: `%${q}%` } },
        { '$Customer.phone$': { [Op.like]: `%${q}%` } },
      ];
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = (page - 1) * limit;

    const { count, rows } = await Sale.findAndCountAll({
      where,
      include: [
        { model: Customer, attributes: ['id', 'name', 'phone', 'gstin'] },
        { model: Invoice, attributes: ['id', 'invoice_number'] },
        { model: SalePayment, attributes: ['id', 'payment_method', 'amount'] },
        { model: Branch, attributes: ['id', 'name'] },
      ],
      order: [['created_at', 'DESC']],
      limit,
      offset,
      distinct: true,
    });

    res.json({
      total: count,
      page,
      limit,
      pages: Math.ceil(count / limit),
      sales: rows,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Detailed Sale View
 * GET /api/sales/:id
 */
export const getSale = async (req, res, next) => {
  try {
    const payload = await getPrintableSaleInvoice(req.params.id, req.scope.tenant_id);
    if (!payload) throw new AppError('Sale not found.', 404);
    res.json(payload);
  } catch (err) {
    next(err);
  }
};

/**
 * Printable Invoice Payload
 * GET /api/sales/:id/invoice
 */
export const getInvoice = async (req, res, next) => {
  try {
    const payload = await getPrintableSaleInvoice(req.params.id, req.scope.tenant_id);
    if (!payload) throw new AppError('Invoice not found.', 404);
    res.json(payload);
  } catch (err) {
    next(err);
  }
};

/**
 * Returnable Line Items for a Sale
 * GET /api/sales/:id/returnable-items
 */
export const getReturnableItems = async (req, res, next) => {
  try {
    const data = await getReturnableSaleItems(req.params.id, req.scope.tenant_id);
    res.json(data);
  } catch (err) {
    next(err);
  }
};

/**
 * Process Sale Return & Reversal
 * POST /api/sales/:id/return
 */
export const processReturn = async (req, res, next) => {
  try {
    const branch_id = req.scope.branch_id || req.body.branch_id;
    if (!branch_id) throw new AppError('Branch is required for return processing.', 400);

    const {
      return_type,
      replacement_sale_id,
      return_items,
      refund_method,
      reason,
      notes,
    } = req.body;

    const result = await processSaleReturn({
      tenant_id: req.scope.tenant_id,
      branch_id,
      user_id: req.user.id,
      sale_id: req.params.id,
      return_type,
      replacement_sale_id,
      return_items,
      refund_method,
      reason,
      notes,
    });

    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
};

/**
 * List Returns for a Sale or Tenant
 * GET /api/sales/:id/returns
 */
export const getSaleReturns = async (req, res, next) => {
  try {
    const returns = await SaleReturn.findAll({
      where: { sale_id: req.params.id, tenant_id: req.scope.tenant_id },
      include: [
        { model: SaleReturnItem, include: [{ model: Item, include: [ProductMaster] }] },
        { model: User, as: 'processedBy', attributes: ['id', 'name'] },
      ],
      order: [['created_at', 'DESC']],
    });
    res.json(returns);
  } catch (err) {
    next(err);
  }
};
