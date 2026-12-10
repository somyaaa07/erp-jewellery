// controllers/saleController.js
// Customer -> Sale -> Sale Items -> Inventory.
// Every SaleItem also freezes a PriceSnapshot, so even if the gold rate changes tomorrow the
// amount on an old invoice never changes.
//
// IMPORTANT (changed): storage is single (wholesale) now, with the display tray as a separate
// physical bucket stock is moved into. A sale can draw from EITHER bucket, chosen per line via
// `source`:
//   source: 'TRAY'      (default) - sells out of the display tray, priced at the RETAIL profile.
//                          For BULK items this needs a piece `quantity`.
//   source: 'WHOLESALE' - sells directly out of the wholesale box, priced at the WHOLESALE
//                          profile. For BULK items this can be a piece `quantity` OR a manually
//                          entered `weight_removed` in grams (how much was physically taken out
//                          of the box) - whichever the counter actually measured.
// The sale's own sale_type is WHOLESALE only if every line drew from the wholesale bucket;
// otherwise it is RETAIL (this replaces the old channel-based rule).
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { releaseTrayPieceForSale } from './displayTrayController.js';
import { computeItemPrice } from '../utils/pricingEngine.js';
import { nextDocumentNumber } from '../utils/documentNumber.js';
import { applyCreditToSale } from '../utils/oldGoldCredit.js';
import { postSaleConfirmed } from '../utils/accounting.js';

const SALE_SOURCES = ['TRAY', 'WHOLESALE'];

// Same trick as itemController.computeBucketPricing: hand computeItemPrice a stand-in whose
// BulkItem numbers represent only the bucket (tray or wholesale) this sale line is drawing from.
function bucketView(item, pieces, gross, net) {
  return {
    tenant_id: item.tenant_id,
    branch_id: item.branch_id,
    mode: item.mode,
    override_price: item.override_price,
    ProductMaster: item.ProductMaster,
    MetalDetail: item.MetalDetail,
    StoneDetails: item.StoneDetails,
    BulkItem: { total_pieces: pieces, total_gross_weight: gross, total_net_weight: net },
  };
}

const {
  sequelize, Sale, SaleItem, Invoice, Customer, Item, BulkItem, MetalDetail,
  StoneDetail, ProductMaster, Category, PriceSnapshot, StockMovement, Branch, Tenant,
  TaxRule, SalePayment, CustomerAdvanceEntry,
} = db;


function round2(n) { return Math.round(n * 100) / 100; }

// items: [{ item_id, quantity (pieces for BULK, always 1 for PIECE) }]
// Prices ONE bill line (and validates its stock) WITHOUT changing anything. Shared by the live sale and by
// estimates, so a quote and the final bill can never be priced by two different pieces of code.
export async function priceLine(item, line) {
  // Which bucket is this line actually being sold out of - the display tray, or straight
      // out of the wholesale box? This decides both the price profile and which bucket gets
      // debited, independent of the item's own `channel` field.
      const source = SALE_SOURCES.includes(String(line.source || '').toUpperCase())
        ? String(line.source).toUpperCase()
        : 'TRAY';
      const profileType = source === 'TRAY' ? 'RETAIL' : 'WHOLESALE';

      let quantity;          // pieces actually sold (BULK) or 1 (PIECE)
      let priceResult;
      let manualWeightRemoved = null;
      // computeItemPrice quotes BULK stock PER PIECE, so a line's real amounts are that unit
      // price x scale. A manual-gram line is priced as one weight-based unit, so its scale is 1.
      let scale = 1;
      let grossRemoved = 0;  // physical weight leaving the bucket for this line
      let netRemoved = 0;

      if (item.mode === 'PIECE') {
        if (source === 'TRAY' && !item.is_tray_display) {
          throw new AppError(`Item ${item.id} is not on the tray - it is still in the wholesale store`, 409);
        }
        if (source === 'WHOLESALE' && item.is_tray_display) {
          throw new AppError(`Item ${item.id} is on the tray, not in the wholesale store - sell it as a TRAY line`, 409);
        }
        quantity = 1;
        priceResult = await computeItemPrice(item, profileType, {});
      } else {
        // BULK item - drawing from whichever bucket `source` points at.
        const bucketPieces = source === 'TRAY' ? Number(item.BulkItem.tray_pieces) : Number(item.BulkItem.total_pieces);
        const bucketGross = source === 'TRAY' ? Number(item.BulkItem.tray_gross_weight) : Number(item.BulkItem.total_gross_weight);
        const bucketNet = source === 'TRAY' ? Number(item.BulkItem.tray_net_weight) : Number(item.BulkItem.total_net_weight);

        // Wholesale is weight-wise, so stock is "available" while it has weight, even when no
        // piece count is tracked. The legacy tray bucket is still counted in pieces.
        const hasStock = source === 'WHOLESALE' ? bucketGross > 0 : bucketPieces > 0;
        if (!hasStock) {
          throw new AppError(`Item ${item.id} has no stock in the ${source === 'TRAY' ? 'display tray' : 'wholesale store'} to sell from`, 409);
        }
        if (source === 'WHOLESALE' && bucketPieces <= 0 && !line.weight_removed) {
          throw new AppError(`Item ${item.id} is tracked by weight only - enter the weight (grams) to sell`, 400);
        }

        if (source === 'WHOLESALE' && line.weight_removed) {
          // Manual gram entry: the counter just weighed out however many grams were taken from
          // the wholesale box, without counting exact pieces. Price and deduct by that weight.
          manualWeightRemoved = Number(line.weight_removed);
          if (manualWeightRemoved <= 0 || manualWeightRemoved > bucketGross) {
            throw new AppError(`weight_removed for item ${item.id} must be between 0 and ${bucketGross}g (available in wholesale)`, 400);
          }
          const avgNetPerGram = bucketNet / bucketGross;
          netRemoved = Number((manualWeightRemoved * avgNetPerGram).toFixed(3));
          grossRemoved = manualWeightRemoved;
          quantity = 1; // priced as a single weight-based line, not per piece
          scale = 1;
          priceResult = await computeItemPrice(bucketView(item, 1, manualWeightRemoved, netRemoved), profileType, {});
        } else {
          quantity = Number(line.quantity || 1);
          if (quantity <= 0 || quantity > bucketPieces) {
            throw new AppError(`Requested quantity for item ${item.id} exceeds the ${bucketPieces} piece(s) available in the ${source === 'TRAY' ? 'display tray' : 'wholesale store'}`, 400);
          }
          const perPieceGross = bucketGross / bucketPieces;
          const perPieceNet = bucketNet / bucketPieces;
          scale = quantity;
          grossRemoved = Number((perPieceGross * quantity).toFixed(3));
          netRemoved = Number((perPieceNet * quantity).toFixed(3));
          priceResult = await computeItemPrice(
            bucketView(item, quantity, perPieceGross * quantity, perPieceNet * quantity),
            profileType, {}
          );
        }
      }

      const unit = priceResult.breakdown || {};
      const b = {
        ...unit,
        gold_value: (unit.gold_value || 0) * scale,
        making_charge: (unit.making_charge || 0) * scale,
        wastage_amount: (unit.wastage_amount || 0) * scale,
        stone_value: (unit.stone_value || 0) * scale,
        other_charges: (unit.other_charges || 0) * scale,
        gst_amount: (unit.gst_amount || 0) * scale,
        net_weight: (unit.net_weight || 0) * scale,
      };
      const lineFinalPrice = round2(priceResult.final_price * scale);

      return { source, profileType, quantity, manualWeightRemoved, scale, grossRemoved, netRemoved, priceResult, b, lineFinalPrice };
}


// The GST rule in force on `date` for this metal/HSN: the most specific active rule, then the latest start date.
// Returns null when the shop has no rule - the pricing profile's gst_percent then applies unchanged.
export async function findTaxRule({ tenant_id, metal_type, hsn, date, transaction }) {
  const rules = await TaxRule.findAll({ where: { tenant_id, is_active: true }, transaction });
  const hits = rules.filter((r) => r.effective_from <= date && (!r.effective_to || r.effective_to >= date)
    && (!r.metal_type || r.metal_type === metal_type) && (!r.hsn_code || r.hsn_code === hsn));
  hits.sort((x, y) => ((y.hsn_code ? 2 : 0) + (y.metal_type ? 1 : 0)) - ((x.hsn_code ? 2 : 0) + (x.metal_type ? 1 : 0)) || (x.effective_from < y.effective_from ? 1 : -1));
  return hits[0] || null;
}

const PAY_MODES_LIST = ['CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'];

export async function advanceBalance({ tenant_id, customer_id, transaction }) {
  const rows = await CustomerAdvanceEntry.findAll({ where: { tenant_id, customer_id }, attributes: ['amount'], transaction, raw: true });
  return rows.reduce((a, r) => a + Math.round(Number(r.amount) * 100), 0) / 100;
}

// Records payments / advance / exchange credit for a brand-new sale and sets paid_amount, the applied amounts and
// payment_status FROM THOSE RECORDS (never from a client-supplied status).
async function settleNewSale({ sale, customer, body, payment_status, user, tenant_id, branch_id, t }) {
  const total = Number(sale.total_amount);
  let payments;
  const hasNewStyle = Array.isArray(body.payments) || Number(body.advance_amount || 0) > 0 || Array.isArray(body.exchange_credits);
  if (Array.isArray(body.payments)) {
    payments = body.payments;
  } else if (hasNewStyle) {
    payments = [];
  } else {
    // Legacy POS call (only payment_status). PAID (the default) is recorded as ONE receipt for the bill total.
    const status = payment_status || 'PAID';
    if (status === 'PAID') payments = [{ mode: body.payment_mode || 'CASH', amount: total }];
    else if (status === 'PARTIAL') {
      const part = round2(body.paid_amount);
      if (!(part > 0 && part < total)) throw new AppError('A partial payment needs paid_amount greater than 0 and less than the bill total', 400);
      payments = [{ mode: body.payment_mode || 'CASH', amount: part }];
    } else payments = [];
  }

  let receipts = 0;
  for (const [i, p] of payments.entries()) {
    const amount = round2(p.amount);
    if (!PAY_MODES_LIST.includes(p.mode)) throw new AppError(`Payment ${i + 1}: mode must be one of ${PAY_MODES_LIST.join(', ')}`, 400);
    if (!(amount > 0)) throw new AppError(`Payment ${i + 1}: amount must be greater than 0`, 400);
    await SalePayment.create({
      tenant_id, branch_id, sale_id: sale.id, customer_id: sale.customer_id, kind: 'RECEIPT', mode: p.mode, amount, reference: p.reference || null,
      paid_on: sale.sale_date, idempotency_key: `SALE:${sale.id}:PAY:${i}`, user_id: user.id,
    }, { transaction: t });
    receipts = round2(receipts + amount);
  }

  let advance = 0;
  if (Number(body.advance_amount || 0) > 0) {
    advance = round2(body.advance_amount);
    if (!sale.customer_id) throw new AppError('A customer is required to apply an advance', 400);
    await Customer.findOne({ where: { id: sale.customer_id, tenant_id }, transaction: t, lock: t.LOCK.UPDATE });
    const bal = await advanceBalance({ tenant_id, customer_id: sale.customer_id, transaction: t });
    if (advance > bal + 0.004) throw new AppError(`Only ${bal.toFixed(2)} of advance is available for this customer`, 409);
    await CustomerAdvanceEntry.create({
      tenant_id, branch_id, customer_id: sale.customer_id, entry_type: 'APPLIED', amount: -advance, sale_id: sale.id, entry_date: sale.sale_date,
      note: `Applied to ${sale.sale_number}`, idempotency_key: `SALE:${sale.id}:ADV`, user_id: user.id,
    }, { transaction: t });
  }

  let exchange = 0;
  for (const c of (Array.isArray(body.exchange_credits) ? body.exchange_credits : [])) {
    exchange = round2(exchange + await applyCreditToSale({
      tenant_id, voucher_id: c.old_gold_id, amount: c.amount, sale, customer, userId: user.id,
      idempotency_key: `SALE:${sale.id}:OGC:${c.old_gold_id}`, transaction: t,
    }));
  }

  // "Collect whatever is left by <mode>": the POS does not know the GST-inclusive total, so after advance and exchange credit are
  // applied the server takes the balance in one receipt.
  if (body.collect_balance_mode) {
    if (!PAY_MODES_LIST.includes(body.collect_balance_mode)) throw new AppError(`collect_balance_mode must be one of ${PAY_MODES_LIST.join(', ')}`, 400);
    const balance = round2(total - receipts - advance - exchange);
    if (balance > 0.004) {
      await SalePayment.create({
        tenant_id, branch_id, sale_id: sale.id, customer_id: sale.customer_id, kind: 'RECEIPT', mode: body.collect_balance_mode, amount: balance,
        paid_on: sale.sale_date, idempotency_key: `SALE:${sale.id}:PAY:balance`, user_id: user.id,
      }, { transaction: t });
      receipts = round2(receipts + balance);
    }
  }

  const settled = round2(receipts + advance + exchange);
  if (settled > total + 0.004) throw new AppError(`Payments, advance and exchange credit (${settled.toFixed(2)}) are more than the bill total (${total.toFixed(2)})`, 409);
  sale.paid_amount = receipts; sale.advance_applied = advance; sale.exchange_applied = exchange;
  sale.payment_status = settled + 0.004 >= total ? 'PAID' : (settled > 0 ? 'PARTIAL' : 'UNPAID');
  await sale.save({ transaction: t });
}

// Loads an item with everything priceLine needs.
export function loadItemForPricing(tenant_id, item_id, transaction, lock = false) {
  return Item.findOne({
    where: { id: item_id, tenant_id },
    include: [{ model: ProductMaster, include: [Category] }, MetalDetail, StoneDetail, BulkItem],
    transaction, ...(lock ? { lock: true } : {}),
  });
}

// Price + tax for one line WITHOUT changing anything. Estimates quote with this; postSale applies the very same rules.
export async function quoteLine({ item, line, tenant_id, date, docType = 'TAX_INVOICE', transaction }) {
  const pl = await priceLine(item, line);
  const { b } = pl;
  let { lineFinalPrice } = pl;
  const rule = await findTaxRule({ tenant_id, metal_type: item.ProductMaster?.metal_type, hsn: item.ProductMaster?.hsn_code, date, transaction });
  const taxable = round2(lineFinalPrice - (b.gst_amount || 0));
  if (docType === 'BILL_OF_SUPPLY') { b.gst_amount = 0; lineFinalPrice = taxable; } else if (rule) {
    b.gst_amount = round2((taxable * Number(rule.rate_percent)) / 100); lineFinalPrice = round2(taxable + b.gst_amount);
  }
  return { ...pl, b, lineFinalPrice, taxable, gst: b.gst_amount || 0 };
}

// The whole sale, inside the caller's transaction: price + stock + GST + settlement + invoice. Used by the POS
// (createSale below) and by estimate conversion, so there is ONE place that deducts stock.
export async function postSale({ tenant_id, branch_id, user, body, estimate_id = null }, t) {
    const { customer_id, items, discount_amount, payment_status } = body;
    if (!Array.isArray(items) || items.length === 0) throw new AppError('Add at least one item to the bill', 400);
    if (Number(discount_amount || 0) < 0) throw new AppError('Discount cannot be negative', 400);
    if (payment_status !== undefined && !['PAID', 'PARTIAL', 'UNPAID'].includes(payment_status)) {
      throw new AppError('payment_status must be PAID, PARTIAL or UNPAID', 400);
    }

    let customer = null;
    if (customer_id) {
      customer = await Customer.findOne({ where: { id: customer_id, tenant_id }, transaction: t });
      if (!customer) throw new AppError('Customer not found', 404);
    }
    const docType = body.document_type || 'TAX_INVOICE';
    if (!['TAX_INVOICE', 'BILL_OF_SUPPLY'].includes(docType)) throw new AppError('document_type must be TAX_INVOICE or BILL_OF_SUPPLY', 400);
    // A bill of supply charges no GST. Whether the shop may issue one is a legal question, so only a manager/admin can.
    if (docType === 'BILL_OF_SUPPLY' && !['SUPER_ADMIN', 'ADMIN', 'MANAGER'].includes(user.role)) {
      throw new AppError('Only a manager or admin can issue a bill of supply', 403);
    }
    const saleDate = body.sale_date || new Date().toISOString().slice(0, 10);
    const taxRulesUsed = new Set();

    const sale = await Sale.create({
      tenant_id, branch_id, customer_id: customer_id || null,
      sale_number: await nextDocumentNumber({ tenant_id, doc_type: 'SALE', prefix: 'INV', transaction: t }), sale_date: saleDate, document_type: docType, estimate_id,
      request_key: body.request_id ? `REQ:${String(body.request_id).slice(0, 100)}` : null,
      sale_type: 'RETAIL', discount_amount: discount_amount || 0, status: 'DRAFT',
    }, { transaction: t });

    let subtotal = 0;
    let gstTotal = 0;
    const sourcesSeen = new Set();

    for (const line of items) {
      // A bill sells ONLY the stock of the branch it is raised in (previously any branch of the shop could be sold).
      const item = await Item.findOne({
        where: { id: line.item_id, tenant_id, branch_id },
        include: [{ model: ProductMaster, include: [Category] }, MetalDetail, StoneDetail, BulkItem],
        transaction: t, lock: true,
      });
      if (!item) throw new AppError(`Item ${line.item_id} not found`, 404);
      if (item.status !== 'IN_STOCK') throw new AppError(`Item ${line.item_id} is not available for sale (status: ${item.status})`, 409);

      const pl = await priceLine(item, line);
      const {
        source, profileType, quantity, manualWeightRemoved, grossRemoved, netRemoved, b,
      } = pl;
      let { lineFinalPrice } = pl;
      sourcesSeen.add(source);

      // ---- tax: an effective-dated TaxRule (if the shop has one) overrides the pricing-profile GST ----
      {
        const rule = await findTaxRule({ tenant_id, metal_type: item.ProductMaster?.metal_type, hsn: item.ProductMaster?.hsn_code, date: saleDate, transaction: t });
        const taxable = round2(lineFinalPrice - (b.gst_amount || 0));
        if (docType === 'BILL_OF_SUPPLY') {
          b.gst_amount = 0; lineFinalPrice = taxable;
        } else if (rule) {
          b.gst_amount = round2((taxable * Number(rule.rate_percent)) / 100); lineFinalPrice = round2(taxable + b.gst_amount);
          taxRulesUsed.add(rule.id);
        }
      }

      const saleItem = await SaleItem.create({
        sale_id: sale.id, item_id: item.id, sale_source: source, manual_weight_removed: manualWeightRemoved,
        gold_rate_used: b.gold_rate_used || 0, purity: b.purity || item.MetalDetail?.purity || '',
        net_weight_used: b.net_weight || 0,
        gold_value: b.gold_value || 0,
        making_charge_amount: b.making_charge || 0,
        wastage_amount: b.wastage_amount || 0,
        stone_value: b.stone_value || 0,
        gst_amount: b.gst_amount || 0,
        final_price: lineFinalPrice,
        quantity, gross_weight_removed: item.mode === 'BULK' ? grossRemoved : null,
      }, { transaction: t });

      await PriceSnapshot.create({
        tenant_id, item_id: item.id, sale_item_id: saleItem.id, profile_type: profileType,
        gold_rate_used: b.gold_rate_used || 0, purity: b.purity || '', net_weight_used: b.net_weight || 0,
        gold_value: b.gold_value || 0, making_charge_amount: b.making_charge || 0,
        wastage_amount: b.wastage_amount || 0, stone_value: b.stone_value || 0,
        other_charges: b.other_charges || 0, gst_amount: b.gst_amount || 0, final_price: lineFinalPrice,
      }, { transaction: t });

      subtotal += lineFinalPrice - (b.gst_amount || 0);
      gstTotal += (b.gst_amount || 0);

      // ---- Inventory update: sale reduces exactly the bucket it was sold from ----
      if (item.mode === 'BULK') {
        const piecesTrackedBefore = item.BulkItem.grandTotalPieces() > 0;
        if (source === 'TRAY') {
          item.BulkItem.tray_pieces = Number(item.BulkItem.tray_pieces) - quantity;
          item.BulkItem.tray_gross_weight = Number(item.BulkItem.tray_gross_weight) - grossRemoved;
          item.BulkItem.tray_net_weight = Number(item.BulkItem.tray_net_weight) - netRemoved;
        } else {
          item.BulkItem.total_pieces = manualWeightRemoved != null
            ? item.BulkItem.total_pieces // manual gram sale doesn't necessarily remove a whole piece
            : Number(item.BulkItem.total_pieces) - quantity;
          item.BulkItem.total_gross_weight = Number(item.BulkItem.total_gross_weight) - grossRemoved;
          item.BulkItem.total_net_weight = Number(item.BulkItem.total_net_weight) - netRemoved;
        }
        await item.BulkItem.save({ transaction: t });

        // A lot counted in pieces is sold out when its pieces run out; a weight-only lot is
        // sold out when its weight runs out.
        if ((piecesTrackedBefore && item.BulkItem.grandTotalPieces() <= 0) || item.BulkItem.grandTotalGrossWeight() <= 0.0005) {
          item.status = 'SOLD';
          await item.save({ transaction: t, userId: user.id });
        }
      } else {
        item.status = 'SOLD';
        await item.save({ transaction: t, userId: user.id });
        // If this piece sits in a display tray slot, free the slot and record the release date.
        await releaseTrayPieceForSale(item.id, sale.id, user.id, t);
      }

      await StockMovement.create({
        tenant_id, branch_id, item_id: item.id, movement_type: 'SALE',
        bucket: item.mode === 'BULK' ? source : (item.is_tray_display ? 'TRAY' : 'WHOLESALE'),
        quantity_change: -quantity, weight_change: -(item.mode === 'BULK' ? grossRemoved : (b.net_weight || 0)),
        reference_type: 'SALE', reference_id: sale.id, created_by: user.id,
      }, { transaction: t });
    }

    // A bill made purely of wholesale-sourced lines is a wholesale bill; anything else is retail.
    sale.sale_type = sourcesSeen.size === 1 && sourcesSeen.has('WHOLESALE') ? 'WHOLESALE' : 'RETAIL';
    if (Number(discount_amount || 0) > subtotal + gstTotal + 0.005) {
      throw new AppError('Discount cannot be more than the bill total', 400);
    }
    sale.subtotal_amount = round2(subtotal);
    sale.gst_amount = round2(gstTotal);
    sale.total_amount = round2(subtotal + gstTotal - Number(discount_amount || 0));
    // ---- GST split (shop state vs place of supply) and the parties' GSTINs, frozen on the sale ----
    const branch = await Branch.findByPk(branch_id, { transaction: t });
    sale.shop_gstin = branch?.gstin || null;
    sale.customer_gstin = customer?.gstin || null;
    if (branch?.state_code) {
      // Place of supply: an explicit override, else the customer's state, else the shop's own state
      // (a walk-in B2C buyer has no recorded address). Confirm this default with your accountant.
      const pos = String(body.place_of_supply || customer?.state_code || branch.state_code);
      sale.place_of_supply = pos;
      const gst = Number(sale.gst_amount);
      if (pos === branch.state_code) {
        sale.tax_type = 'INTRA_STATE'; sale.cgst_amount = round2(gst / 2); sale.sgst_amount = round2(gst - round2(gst / 2)); sale.igst_amount = 0;
      } else {
        sale.tax_type = 'INTER_STATE'; sale.cgst_amount = 0; sale.sgst_amount = 0; sale.igst_amount = gst;
      }
    }
    sale.status = 'CONFIRMED';
    await sale.save({ transaction: t });

    // ---- settlement: money, customer advance and exchange credit. None of it changes the taxable value ----
    await settleNewSale({ sale, customer, body, payment_status, user, tenant_id, branch_id, t });
    // ---- books: one balanced journal for the whole sale (receipts, advance, exchange credit, receivable, sales, output GST) ----
    await postSaleConfirmed(sale, t);

    await Invoice.create({
      tenant_id, branch_id, sale_id: sale.id,
      invoice_number: await nextDocumentNumber({ tenant_id, doc_type: docType === 'BILL_OF_SUPPLY' ? 'BILL_OF_SUPPLY' : 'INVOICE', prefix: docType === 'BILL_OF_SUPPLY' ? 'BOS' : 'BILL', transaction: t }), total_amount: sale.total_amount,
    }, { transaction: t });
    return sale;
}

export const createSale = async (req, res, next) => {
  const tenant_id = req.scope.tenant_id;
  const request_key = req.body.request_id ? `REQ:${String(req.body.request_id).slice(0, 100)}` : null;
  const replay = async () => {
    const existing = await Sale.findOne({ where: { tenant_id, request_key } });
    if (!existing) return false;
    return buildInvoicePayload(existing.id, tenant_id);
  };
  // The same request_id twice (double click, retry after a timeout) returns the FIRST bill; it never sells again.
  if (request_key) {
    const first = await replay().catch(() => false);
    if (first) return res.status(200).json({ ...first, replayed: true });
  }
  const t = await sequelize.transaction();
  try {
    const branch_id = req.scope.branch_id || req.body.branch_id;
    if (!branch_id) throw new AppError('A branch is required to create a sale', 400);
    const sale = await postSale({ tenant_id, branch_id, user: req.user, body: req.body }, t);
    await t.commit();

    // Return the full printable invoice straight away, so the POS screen can show and print it.
    const printable = await buildInvoicePayload(sale.id, tenant_id);
    res.status(201).json(printable);
  } catch (err) {
    await t.rollback();
    // Two simultaneous submits with one request_id: the unique index lets one through; the other gets that bill.
    if (request_key && err?.name === 'SequelizeUniqueConstraintError') {
      const first = await replay().catch(() => false);
      if (first) return res.status(200).json({ ...first, replayed: true });
    }
    next(err);
  }
};

export const listSales = async (req, res, next) => {
  try {
    const where = { tenant_id: req.scope.tenant_id };
    if (req.scope.branch_id) where.branch_id = req.scope.branch_id;
    if (req.query.sale_type) where.sale_type = req.query.sale_type;

    const sales = await Sale.findAll({ where, include: [Customer, Invoice], order: [['created_at', 'DESC']], limit: 200 });
    res.json(sales);
  } catch (err) { next(err); }
};

export const getSale = async (req, res, next) => {
  try {
    const payload = await buildInvoicePayload(req.params.id, req.scope.tenant_id);
    if (!payload) throw new AppError('Sale not found', 404);
    res.json(payload);
  } catch (err) { next(err); }
};

// GET /sales/:id/invoice - everything the printable bill needs, in one response.
export const getInvoice = async (req, res, next) => {
  try {
    const payload = await buildInvoicePayload(req.params.id, req.scope.tenant_id);
    if (!payload) throw new AppError('Invoice not found', 404);
    res.json(payload);
  } catch (err) { next(err); }
};

/**
 * Builds a self-contained invoice object: shop header, customer, line items with their
 * design names and weights, and the totals. Nothing here is recalculated - it all comes from
 * the frozen sale records, so a reprint is always identical to the original bill.
 */
async function buildInvoicePayload(saleId, tenantId) {
  const sale = await Sale.findOne({
    where: { id: saleId, tenant_id: tenantId },
    include: [
      Customer,
      Invoice,
      {
        model: SaleItem,
        include: [{ model: Item, include: [{ model: ProductMaster, include: [Category] }, MetalDetail] }],
      },
    ],
  });
  if (!sale) return null;

  const [branch, tenant] = await Promise.all([
    Branch.findByPk(sale.branch_id),
    Tenant.findByPk(tenantId),
  ]);

  const lines = (sale.SaleItems || []).map((si) => {
    const item = si.Item;
    const product = item?.ProductMaster;
    return {
      sale_item_id: si.id,
      item_id: si.item_id,
      product_name: product?.product_name || `Item #${si.item_id}`,
      design_code: product?.design_code || '',
      category: product?.Category?.name || '',
      metal_type: product?.metal_type || item?.MetalDetail?.metal_type || '',
      purity: si.purity,
      channel: si.sale_source === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL',
      sale_source: si.sale_source,
      manual_weight_removed: si.manual_weight_removed != null ? Number(si.manual_weight_removed) : null,
      hsn_code: product?.hsn_code || '7113',
      huid_code: item?.huid_code || null,
      gold_rate_used: Number(si.gold_rate_used),
      net_weight: Number(si.net_weight_used),
      gold_value: Number(si.gold_value),
      making_charge: Number(si.making_charge_amount),
      wastage_amount: Number(si.wastage_amount),
      stone_value: Number(si.stone_value),
      gst_amount: Number(si.gst_amount),
      line_total: Number(si.final_price),
      quantity: si.quantity, returned_quantity: si.returned_quantity,
    };
  });

  return {
    id: sale.id,
    sale_number: sale.sale_number,
    invoice_number: sale.Invoice?.invoice_number || sale.sale_number,
    invoice_date: sale.sale_date,
    generated_at: sale.Invoice?.generated_at || sale.createdAt,
    sale_type: sale.sale_type,
    status: sale.status,
    payment_status: sale.payment_status,
    shop: {
      name: tenant?.name || 'Jewellery Store',
      branch_name: branch?.name || '',
      address: branch?.address || '',
      gstin: branch?.gstin || '',
      state_code: branch?.state_code || '',
      phone: tenant?.owner_phone || '',
    },
    customer: sale.Customer
      ? { id: sale.Customer.id, name: sale.Customer.name, phone: sale.Customer.phone, address: sale.Customer.address, gstin: sale.Customer.gstin }
      : { name: 'Walk-in Customer', phone: '', address: '', gstin: '' },
    lines,
    totals: {
      subtotal: Number(sale.subtotal_amount),
      gst: Number(sale.gst_amount),
      discount: Number(sale.discount_amount),
      grand_total: Number(sale.total_amount),
    },
    // ---- added for GST invoices / settlement (existing keys above are unchanged) ----
    document_type: sale.document_type,
    estimate_id: sale.estimate_id,
    tax: {
      type: sale.tax_type, place_of_supply: sale.place_of_supply,
      cgst: sale.cgst_amount === null ? null : Number(sale.cgst_amount), sgst: sale.sgst_amount === null ? null : Number(sale.sgst_amount),
      igst: sale.igst_amount === null ? null : Number(sale.igst_amount),
    },
    shop_gstin: sale.shop_gstin || branch?.gstin || '',
    customer_gstin: sale.customer_gstin || sale.Customer?.gstin || '',
    settlement: await settlementOf(sale),
    cancelled: sale.status === 'CANCELLED' ? { reason: sale.cancel_reason, at: sale.cancelled_at } : null,
  };
}

async function settlementOf(sale) {
  const payments = await SalePayment.findAll({ where: { sale_id: sale.id }, order: [['id', 'ASC']] });
  const returned = Number(sale.returned_amount);
  const net = Math.round((Number(sale.total_amount) - returned) * 100) / 100;
  const settled = Math.round((Number(sale.paid_amount) + Number(sale.advance_applied) + Number(sale.exchange_applied)) * 100) / 100;
  const notes = await db.SaleReturn.findAll({ where: { sale_id: sale.id }, order: [['id', 'ASC']] });
  return {
    paid: Number(sale.paid_amount), advance_applied: Number(sale.advance_applied), exchange_applied: Number(sale.exchange_applied),
    returned, net_total: net, due: Math.max(0, Math.round((net - settled) * 100) / 100), overpaid: Math.max(0, Math.round((settled - net) * 100) / 100),
    payments: payments.map((p) => ({ id: p.id, kind: p.kind, mode: p.mode, amount: Number(p.amount), reference: p.reference, paid_on: p.paid_on })),
    credit_notes: notes.map((n) => ({ credit_note_number: n.credit_note_number, kind: n.kind, credit_amount: Number(n.credit_amount), gst_amount: Number(n.gst_amount) })),
  };
}
