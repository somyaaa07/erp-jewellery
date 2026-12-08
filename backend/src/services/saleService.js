// services/saleService.js
// Production-grade sales checkout and invoice generation engine.
// Executes inside a single atomic Sequelize transaction with row-level locks.

import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { releaseTrayPieceForSale } from '../controllers/displayTrayController.js';
import {
  calculateItemPrice,
  evaluateOldGold,
  getTenantTaxConfig,
} from './pricingService.js';
import {
  round2,
  round3,
  addMoney,
  subMoney,
  mulMoney,
} from '../utils/decimal.js';

const {
  sequelize,
  Sale,
  SaleItem,
  SalePayment,
  OldGoldEntry,
  Invoice,
  InvoiceSequence,
  Customer,
  Item,
  BulkItem,
  MetalDetail,
  StoneDetail,
  ProductMaster,
  Category,
  PriceSnapshot,
  StockMovement,
  Branch,
  Tenant,
  User,
} = db;

/**
 * Computes Indian financial year string (e.g., "26-27" for Oct 2026).
 * Financial year boundary: April 1 to March 31.
 */
export function getFinancialYear(date = new Date()) {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = d.getMonth() + 1; // 1-12
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  const s2 = String(startYear).slice(-2);
  const e2 = String(endYear).slice(-2);
  return `${s2}-${e2}`;
}

/**
 * Generates an atomic, collision-free invoice number using row locking.
 */
export async function generateNextInvoiceNumber({ tenant_id, branch_id, series = 'INV', transaction }) {
  const fy = getFinancialYear();

  let branchCode = 'BR';
  if (branch_id) {
    const branch = await Branch.findByPk(branch_id, { transaction });
    if (branch?.name) {
      branchCode = branch.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase();
    }
  }

  // Row lock on sequence table to guarantee concurrency safety
  let seq = await InvoiceSequence.findOne({
    where: { tenant_id, branch_id, financial_year: fy, series },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!seq) {
    seq = await InvoiceSequence.create(
      {
        tenant_id,
        branch_id,
        financial_year: fy,
        series,
        prefix: `${branchCode}/${series}/${fy}`,
        current_number: 0,
        padding: 4,
      },
      { transaction }
    );
  }

  seq.current_number += 1;
  await seq.save({ transaction });

  const paddedNum = String(seq.current_number).padStart(seq.padding || 4, '0');
  return `${seq.prefix}/${paddedNum}`;
}

/**
 * Single transactional sale checkout.
 */
export async function checkoutSale({
  tenant_id,
  branch_id,
  user_id,
  customer_id,
  items = [],
  old_gold = [],
  payments = [],
  discount_amount = 0,
  notes,
  sale_date,
  transaction: externalTransaction = null,
}) {
  if (!branch_id) throw new AppError('Branch is required for checkout.', 400);
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('Add at least one item to checkout.', 400);
  }

  const isManagedTransaction = !externalTransaction;
  const t = externalTransaction || await sequelize.transaction();

  try {
    // 1. Verify Customer if supplied
    let customer = null;
    if (customer_id) {
      customer = await Customer.findOne({
        where: { id: customer_id, tenant_id },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!customer) throw new AppError('Customer not found for this tenant.', 404);
      if (!customer.is_active) throw new AppError('Customer is inactive.', 400);
    }

    const effectiveDate = sale_date || new Date().toISOString().slice(0, 10);
    const taxConfig = await getTenantTaxConfig(tenant_id, { transaction: t });

    // 2. Lock & Validate Inventory Items
    let subtotalAmount = 0;
    let gstTotalAmount = 0;
    const processedLines = [];
    const sourcesSeen = new Set();
    const itemIdsSeen = new Set();

    for (const line of items) {
      if (!line.item_id) throw new AppError('Each line item must contain item_id.', 400);

      // Prevent duplicate line submission of the same unique item in one sale
      if (itemIdsSeen.has(line.item_id)) {
        throw new AppError(`Duplicate item #${line.item_id} found in checkout payload.`, 400);
      }
      itemIdsSeen.add(line.item_id);

      const item = await Item.findOne({
        where: { id: line.item_id, tenant_id },
        include: [
          { model: ProductMaster, include: [Category] },
          MetalDetail,
          StoneDetail,
          BulkItem,
        ],
        transaction: t,
        lock: t.LOCK.UPDATE, // Row-level lock prevents race conditions
      });

      if (!item) throw new AppError(`Item #${line.item_id} not found.`, 404);
      if (item.status !== 'IN_STOCK') {
        throw new AppError(`Item #${item.id} is not in stock (current status: ${item.status}).`, 409);
      }
      if (item.branch_id !== branch_id) {
        throw new AppError(`Item #${item.id} belongs to a different branch.`, 403);
      }

      const source = String(line.source || 'TRAY').toUpperCase();
      sourcesSeen.add(source);
      const profileType = source === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL';

      let quantity = 1;
      let grossRemoved = 0;
      let netRemoved = 0;
      let manualWeightRemoved = null;
      let scale = 1;

      if (item.mode === 'PIECE') {
        if (source === 'TRAY' && !item.is_tray_display) {
          throw new AppError(`Item #${item.id} is stored in wholesale, not on display tray.`, 409);
        }
        if (source === 'WHOLESALE' && item.is_tray_display) {
          throw new AppError(`Item #${item.id} is on display tray. Sell as TRAY source.`, 409);
        }
        quantity = 1;
        grossRemoved = Number(item.MetalDetail?.gross_weight || 0);
        netRemoved = Number(item.MetalDetail?.net_weight || grossRemoved);
      } else {
        // BULK item
        const bucketPieces = source === 'TRAY'
          ? Number(item.BulkItem?.tray_pieces || 0)
          : Number(item.BulkItem?.total_pieces || 0);
        const bucketGross = source === 'TRAY'
          ? Number(item.BulkItem?.tray_gross_weight || 0)
          : Number(item.BulkItem?.total_gross_weight || 0);
        const bucketNet = source === 'TRAY'
          ? Number(item.BulkItem?.tray_net_weight || 0)
          : Number(item.BulkItem?.total_net_weight || 0);

        if (source === 'WHOLESALE' && line.manual_weight_removed) {
          manualWeightRemoved = Number(line.manual_weight_removed);
          if (manualWeightRemoved <= 0 || manualWeightRemoved > bucketGross) {
            throw new AppError(
              `Manual weight ${manualWeightRemoved}g exceeds available wholesale gross ${bucketGross}g for item #${item.id}.`,
              400
            );
          }
          const ratio = bucketGross > 0 ? bucketNet / bucketGross : 1;
          grossRemoved = round3(manualWeightRemoved);
          netRemoved = round3(grossRemoved * ratio);
          quantity = 1;
          scale = 1;
        } else {
          quantity = Number(line.quantity || 1);
          if (quantity <= 0 || quantity > bucketPieces) {
            throw new AppError(
              `Requested ${quantity} pieces exceeds available ${bucketPieces} in ${source} for item #${item.id}.`,
              400
            );
          }
          const perPieceGross = bucketPieces > 0 ? bucketGross / bucketPieces : 0;
          const perPieceNet = bucketPieces > 0 ? bucketNet / bucketPieces : 0;
          grossRemoved = round3(perPieceGross * quantity);
          netRemoved = round3(perPieceNet * quantity);
          scale = quantity;
        }
      }

      // Calculate authoritative server price (unit calculation)
      const priceResult = await calculateItemPrice(item, profileType, {
        asOfDate: effectiveDate,
        manualWeightRemoved,
        piecesCount: 1,
        transaction: t,
      });

      const lineFinalPrice = round2(priceResult.final_price * scale);
      const lineSubtotal = round2(priceResult.breakdown.subtotal * scale);
      const lineGst = round2(priceResult.breakdown.gst_amount * scale);

      if (!priceResult || lineFinalPrice <= 0 || lineSubtotal <= 0) {
        throw new AppError(
          `Item #${item.id} (${item.ProductMaster?.product_name || 'Item'}) has invalid or zero pricing. Authoritative price must be greater than zero to complete sale.`,
          400
        );
      }

      subtotalAmount = addMoney(subtotalAmount, lineSubtotal);
      gstTotalAmount = addMoney(gstTotalAmount, lineGst);

      processedLines.push({
        item,
        source,
        manualWeightRemoved,
        quantity,
        scale,
        grossRemoved,
        netRemoved,
        priceResult,
        lineFinalPrice,
        lineSubtotal,
        lineGst,
      });
    }

    // 3. Process Old Gold Entries
    let totalOldGoldCredit = 0;
    const evaluatedOldGold = [];
    for (const og of old_gold) {
      const evaluation = await evaluateOldGold({
        tenant_id,
        branch_id,
        metal_type: og.metal_type || 'GOLD',
        purity: og.purity,
        gross_weight: og.gross_weight,
        stone_weight: og.stone_weight || 0,
        melting_loss_percent: og.melting_loss_percent || 0,
        custom_rate_per_gram: og.rate_per_gram || og.custom_rate,
        transaction: t,
      });
      totalOldGoldCredit = addMoney(totalOldGoldCredit, evaluation.final_credit_amount);
      evaluatedOldGold.push({ ...og, evaluation });
    }

    // 4. Calculate Final Totals
    const grossTotal = addMoney(subtotalAmount, gstTotalAmount);
    const discount = round2(discount_amount || 0);

    if (subtotalAmount <= 0) {
      throw new AppError('Authoritative sale subtotal must be greater than zero.', 400);
    }
    if (grossTotal <= 0) {
      throw new AppError('Authoritative sale grand total must be greater than zero.', 400);
    }
    if (discount >= grossTotal) {
      throw new AppError('Discount cannot equal or exceed total sale value. Net payable must be greater than zero.', 400);
    }

    const afterDiscount = Math.max(0, subMoney(grossTotal, discount));
    const netBeforeRound = Math.max(0, subMoney(afterDiscount, totalOldGoldCredit));

    if (netBeforeRound <= 0 && totalOldGoldCredit <= 0) {
      throw new AppError('Net payable cannot be zero. A valid sale requires payable amount or legitimate old gold exchange credit.', 400);
    }

    let netPayable = netBeforeRound;
    let roundOff = 0;
    if (taxConfig.round_off_mode === 'NEAREST_RUPEE') {
      netPayable = Math.round(netBeforeRound);
      roundOff = round2(netPayable - netBeforeRound);
    }

    if (netPayable <= 0 && totalOldGoldCredit <= 0) {
      throw new AppError('Net payable cannot be zero. A valid sale requires payable amount or legitimate old gold exchange credit.', 400);
    }

    // 5. Validate & Reconcile Payments
    let totalPaymentsProvided = 0;
    for (const p of payments) {
      const amt = round2(p.amount);
      if (amt <= 0) throw new AppError('Payment amounts must be positive.', 400);
      totalPaymentsProvided = addMoney(totalPaymentsProvided, amt);

      if (p.payment_method === 'ADVANCE') {
        if (!customer) throw new AppError('Customer is required to use advance balance.', 400);
        const availableAdvance = Math.max(0, -Number(customer.current_balance || 0));
        if (amt > availableAdvance) {
          throw new AppError(
            `Requested advance ₹${amt} exceeds available advance balance of ₹${availableAdvance}.`,
            400
          );
        }
      }

      if (p.payment_method === 'CREDIT') {
        if (!customer) throw new AppError('Customer is required to record a credit sale.', 400);
        const currentBal = Number(customer.current_balance || 0);
        const limit = Number(customer.credit_limit || 0);
        if (limit > 0 && currentBal + amt > limit) {
          throw new AppError(
            `Credit ₹${amt} exceeds remaining credit limit of ₹${limit - currentBal}.`,
            400
          );
        }
      }
    }

    if (Math.abs(subMoney(totalPaymentsProvided, netPayable)) > 0.01) {
      throw new AppError(
        `Payment total (₹${totalPaymentsProvided}) does not match net payable total (₹${netPayable}). Total tender including any recorded credit must reconcile exactly.`,
        400
      );
    }

    // 6. Generate Unique Consecutive Invoice Number
    const invoiceNumber = await generateNextInvoiceNumber({
      tenant_id,
      branch_id,
      series: 'INV',
      transaction: t,
    });

    const isFullyWholesale = sourcesSeen.size === 1 && sourcesSeen.has('WHOLESALE');
    const paymentStatus =
      totalPaymentsProvided >= netPayable
        ? 'PAID'
        : totalPaymentsProvided > 0
        ? 'PARTIAL'
        : 'UNPAID';

    // 7. Create Master Sale Record
    const sale = await Sale.create(
      {
        tenant_id,
        branch_id,
        customer_id: customer ? customer.id : null,
        sale_number: invoiceNumber,
        invoice_number: invoiceNumber,
        sale_date: effectiveDate,
        sale_type: isFullyWholesale ? 'WHOLESALE' : 'RETAIL',
        subtotal_amount: subtotalAmount,
        discount_amount: discount,
        gst_amount: gstTotalAmount,
        total_amount: grossTotal,
        old_gold_amount: totalOldGoldCredit,
        round_off_amount: roundOff,
        net_payable_amount: netPayable,
        paid_amount: totalPaymentsProvided,
        balance_amount: Math.max(0, subMoney(netPayable, totalPaymentsProvided)),
        payment_status: paymentStatus,
        status: 'CONFIRMED',
        tax_snapshot: {
          gst_enabled: taxConfig.gst_enabled,
          default_gst_percent: taxConfig.default_gst_percent,
          cgst_percent: taxConfig.cgst_percent,
          sgst_percent: taxConfig.sgst_percent,
          igst_percent: taxConfig.igst_percent,
          subtotal: subtotalAmount,
          gst_total: gstTotalAmount,
        },
        notes: notes || null,
        created_by: user_id || null,
      },
      { transaction: t }
    );

    // 8. Create Sale Items, Price Snapshots, and Update Inventory
    for (const line of processedLines) {
      const b = line.priceResult.breakdown;
      const saleItem = await SaleItem.create(
        {
          sale_id: sale.id,
          item_id: line.item.id,
          sale_source: line.source,
          manual_weight_removed: line.manualWeightRemoved,
          gold_rate_used: b.gold_rate_used,
          purity: b.purity,
          net_weight_used: round3(b.net_weight * line.scale),
          gold_value: round2(b.gold_value * line.scale),
          making_charge_amount: round2(b.making_charge * line.scale),
          wastage_amount: round2(b.wastage_amount * line.scale),
          stone_value: round2(b.stone_value * line.scale),
          gst_amount: line.lineGst,
          final_price: line.lineFinalPrice,
        },
        { transaction: t }
      );

      // Immutable price snapshot
      await PriceSnapshot.create(
        {
          tenant_id,
          item_id: line.item.id,
          sale_item_id: saleItem.id,
          profile_type: line.source === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL',
          gold_rate_used: b.gold_rate_used,
          purity: b.purity,
          net_weight_used: round3(b.net_weight * line.scale),
          gold_value: round2(b.gold_value * line.scale),
          making_charge_amount: round2(b.making_charge * line.scale),
          wastage_amount: round2(b.wastage_amount * line.scale),
          stone_value: round2(b.stone_value * line.scale),
          other_charges: round2(b.other_charges * line.scale),
          gst_amount: line.lineGst,
          final_price: line.lineFinalPrice,
        },
        { transaction: t }
      );

      // Stock updates:
      if (line.item.mode === 'BULK') {
        const bi = line.item.BulkItem;
        if (line.source === 'TRAY') {
          bi.tray_pieces = Number(bi.tray_pieces || 0) - line.quantity;
          bi.tray_gross_weight = Number(bi.tray_gross_weight || 0) - line.grossRemoved;
          bi.tray_net_weight = Number(bi.tray_net_weight || 0) - line.netRemoved;
        } else {
          if (!line.manualWeightRemoved) {
            bi.total_pieces = Number(bi.total_pieces || 0) - line.quantity;
          }
          bi.total_gross_weight = Number(bi.total_gross_weight || 0) - line.grossRemoved;
          bi.total_net_weight = Number(bi.total_net_weight || 0) - line.netRemoved;
        }
        await bi.save({ transaction: t });

        // Check if bulk lot is exhausted
        const remainingPieces = Number(bi.total_pieces || 0) + Number(bi.tray_pieces || 0);
        const remainingGross = Number(bi.total_gross_weight || 0) + Number(bi.tray_gross_weight || 0);
        if (remainingPieces <= 0 && remainingGross <= 0.001) {
          line.item.status = 'SOLD';
          await line.item.save({ transaction: t });
        }
      } else {
        // PIECE item sold
        line.item.status = 'SOLD';
        await line.item.save({ transaction: t });
        await releaseTrayPieceForSale(line.item.id, sale.id, user_id, t);
      }

      // Stock movement ledger entry
      await StockMovement.create(
        {
          tenant_id,
          branch_id,
          item_id: line.item.id,
          movement_type: 'SALE',
          bucket: line.item.mode === 'BULK' ? line.source : line.item.is_tray_display ? 'TRAY' : 'WHOLESALE',
          quantity_change: -line.quantity,
          weight_change: -line.grossRemoved,
          reference_type: 'SALE',
          reference_id: sale.id,
          notes: `Sold via Invoice ${invoiceNumber}`,
          created_by: user_id,
        },
        { transaction: t }
      );
    }

    // 9. Save Old Gold Receipts
    for (let i = 0; i < evaluatedOldGold.length; i++) {
      const og = evaluatedOldGold[i];
      const ev = og.evaluation;
      const receiptNo = `OG-${invoiceNumber.replace(/[^A-Za-z0-9]/g, '-')}-${i + 1}`;

      await OldGoldEntry.create(
        {
          tenant_id,
          branch_id,
          sale_id: sale.id,
          customer_id: customer ? customer.id : null,
          receipt_number: receiptNo,
          entry_date: effectiveDate,
          metal_type: ev.metal_type,
          description: og.description || `Old ${ev.purity} ${ev.metal_type} ornament`,
          gross_weight: ev.gross_weight,
          purity: ev.purity,
          stone_weight: ev.stone_weight,
          net_weight: ev.net_weight,
          melting_loss_percent: ev.melting_loss_percent,
          melting_loss_weight: ev.melting_loss_weight,
          pure_weight: ev.pure_weight,
          rate_per_gram: ev.rate_per_gram,
          calculated_value: ev.calculated_value,
          deduction_amount: ev.deduction_amount,
          final_credit_amount: ev.final_credit_amount,
          status: 'CREDITED_TO_SALE',
          customer_acknowledgement: true,
          notes: og.notes || `Credited to invoice ${invoiceNumber}`,
          created_by: user_id,
        },
        { transaction: t }
      );
    }

    // 10. Record Split Payments
    for (const p of payments) {
      await SalePayment.create(
        {
          tenant_id,
          branch_id,
          sale_id: sale.id,
          payment_method: p.payment_method,
          amount: round2(p.amount),
          payment_date: effectiveDate,
          reference_number: p.reference_number || null,
          card_network: p.card_network || null,
          card_last4: p.card_last4 || null,
          upi_vpa: p.upi_vpa || null,
          bank_name: p.bank_name || null,
          notes: p.notes || null,
          created_by: user_id,
        },
        { transaction: t }
      );

      // Customer Ledger updates
      if (customer) {
        if (p.payment_method === 'ADVANCE') {
          customer.current_balance = round2(Number(customer.current_balance || 0) + Number(p.amount));
        } else if (p.payment_method === 'CREDIT') {
          customer.current_balance = round2(Number(customer.current_balance || 0) + Number(p.amount));
        }
      }
    }

    if (customer) {
      await customer.save({ transaction: t });
    }

    // 11. Legacy Invoice Record
    await Invoice.create(
      {
        tenant_id,
        branch_id,
        sale_id: sale.id,
        invoice_number: invoiceNumber,
        total_amount: sale.total_amount,
      },
      { transaction: t }
    );

    if (isManagedTransaction) {
      await t.commit();
    }

    return getPrintableSaleInvoice(sale.id, tenant_id, { transaction: isManagedTransaction ? null : t });
  } catch (err) {
    if (isManagedTransaction) {
      await t.rollback();
    }
    throw err;
  }
}

/**
 * Builds the complete, immutable printable invoice representation.
 */
export async function getPrintableSaleInvoice(saleId, tenantId, { transaction } = {}) {
  const sale = await Sale.findOne({
    where: { id: saleId, tenant_id: tenantId },
    include: [
      Customer,
      Invoice,
      {
        model: SaleItem,
        include: [
          {
            model: Item,
            include: [{ model: ProductMaster, include: [Category] }, MetalDetail, StoneDetail],
          },
        ],
      },
      SalePayment,
      OldGoldEntry,
      {
        model: db.SaleReturn,
        include: [db.SaleReturnItem],
      },
    ],
    transaction,
  });

  if (!sale) return null;

  const [branch, tenant, salesman] = await Promise.all([
    Branch.findByPk(sale.branch_id, { transaction }),
    Tenant.findByPk(tenantId, { transaction }),
    sale.created_by ? User.findByPk(sale.created_by, { transaction }) : null,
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
      metal_type: product?.metal_type || item?.MetalDetail?.metal_type || 'GOLD',
      purity: si.purity,
      huid_code: item?.huid_code || '',
      barcode_value: item?.barcode_value || '',
      sale_source: si.sale_source,
      manual_weight_removed: si.manual_weight_removed != null ? Number(si.manual_weight_removed) : null,
      hsn_code: product?.hsn_code || '7113',
      gold_rate_used: Number(si.gold_rate_used),
      net_weight: Number(si.net_weight_used),
      gold_value: Number(si.gold_value),
      making_charge: Number(si.making_charge_amount),
      wastage_amount: Number(si.wastage_amount),
      stone_value: Number(si.stone_value),
      gst_amount: Number(si.gst_amount),
      line_total: Number(si.final_price),
    };
  });

  const payments = (sale.SalePayments || []).map((p) => ({
    id: p.id,
    payment_method: p.payment_method,
    amount: Number(p.amount),
    payment_date: p.payment_date,
    reference_number: p.reference_number,
    card_last4: p.card_last4,
  }));

  const oldGolds = (sale.OldGoldEntries || []).map((og) => ({
    id: og.id,
    receipt_number: og.receipt_number,
    metal_type: og.metal_type,
    description: og.description,
    gross_weight: Number(og.gross_weight),
    purity: og.purity,
    net_weight: Number(og.net_weight),
    melting_loss_percent: Number(og.melting_loss_percent),
    pure_weight: Number(og.pure_weight),
    rate_per_gram: Number(og.rate_per_gram),
    credit_amount: Number(og.final_credit_amount),
  }));

  const returns = (sale.SaleReturns || []).map((sr) => ({
    id: sr.id,
    return_number: sr.return_number,
    return_date: sr.return_date,
    total_refund_amount: Number(sr.total_refund_amount),
    refund_method: sr.refund_method,
    reason: sr.reason,
  }));

  return {
    id: sale.id,
    sale_number: sale.sale_number,
    invoice_number: sale.invoice_number || sale.Invoice?.invoice_number || sale.sale_number,
    invoice_date: sale.sale_date,
    sale_type: sale.sale_type,
    status: sale.status,
    payment_status: sale.payment_status,
    salesman: salesman ? { id: salesman.id, name: salesman.name } : null,
    shop: {
      name: tenant?.name || 'Jewellery Store',
      branch_name: branch?.name || '',
      address: branch?.address || '',
      gstin: branch?.gstin || '',
      phone: tenant?.owner_phone || '',
    },
    customer: sale.Customer
      ? {
          id: sale.Customer.id,
          name: sale.Customer.name,
          phone: sale.Customer.phone,
          address: sale.Customer.address,
          gstin: sale.Customer.gstin,
          pan_number: sale.Customer.pan_number,
        }
      : { name: 'Walk-in Customer', phone: '', address: '', gstin: '', pan_number: '' },
    lines,
    payments,
    old_gold: oldGolds,
    returns,
    tax_snapshot: sale.tax_snapshot || {},
    total_amount: Number(sale.total_amount),
    old_gold_amount: Number(sale.old_gold_amount),
    net_payable_amount: Number(sale.net_payable_amount || sale.total_amount),
    totals: {
      subtotal: Number(sale.subtotal_amount),
      gst_total: Number(sale.gst_amount),
      gross_total: Number(sale.total_amount),
      discount: Number(sale.discount_amount),
      old_gold: Number(sale.old_gold_amount),
      round_off: Number(sale.round_off_amount),
      net_payable: Number(sale.net_payable_amount || sale.total_amount),
      paid_amount: Number(sale.paid_amount || sale.total_amount),
      balance_amount: Number(sale.balance_amount || 0),
    },
    notes: sale.notes || '',
  };
}
