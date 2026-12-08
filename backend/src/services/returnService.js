// services/returnService.js
// Production-grade sales returns, credit note, and exchange processing service.
// Operates strictly within single atomic transactions with prior return quantity auditing.

import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { generateNextInvoiceNumber } from './saleService.js';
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
  SaleReturn,
  SaleReturnItem,
  Customer,
  Item,
  BulkItem,
  StockMovement,
  User,
} = db;

/**
 * Calculates currently remaining returnable quantities and weights for each item in a sale.
 */
export async function getReturnableSaleItems(sale_id, tenant_id, { transaction } = {}) {
  const sale = await Sale.findOne({
    where: { id: sale_id, tenant_id },
    include: [
      {
        model: SaleItem,
        include: [{ model: Item, include: [db.ProductMaster, BulkItem] }],
      },
      {
        model: SaleReturn,
        include: [SaleReturnItem],
      },
    ],
    transaction,
  });

  if (!sale) throw new AppError('Sale not found.', 404);

  // Aggregate already returned quantities/weights per sale_item_id
  const returnedMap = {};
  for (const sr of sale.SaleReturns || []) {
    if (sr.status === 'CANCELLED') continue;
    for (const sri of sr.SaleReturnItems || []) {
      if (!returnedMap[sri.sale_item_id]) {
        returnedMap[sri.sale_item_id] = { qty: 0, weight: 0 };
      }
      returnedMap[sri.sale_item_id].qty += Number(sri.return_quantity || 0);
      returnedMap[sri.sale_item_id].weight = round3(
        returnedMap[sri.sale_item_id].weight + Number(sri.return_weight || 0)
      );
    }
  }

  const itemsWithReturnLimits = (sale.SaleItems || []).map((si) => {
    const item = si.Item;
    const mode = item?.mode || 'PIECE';
    const originalQty = mode === 'BULK' ? (si.manual_weight_removed ? 1 : 1) : 1;
    const originalWeight = Number(si.net_weight_used || 0);

    const prevReturnedQty = returnedMap[si.id]?.qty || 0;
    const prevReturnedWeight = returnedMap[si.id]?.weight || 0;

    const returnableQty = Math.max(0, originalQty - prevReturnedQty);
    const returnableWeight = Math.max(0, round3(originalWeight - prevReturnedWeight));

    return {
      sale_item_id: si.id,
      item_id: si.item_id,
      product_name: item?.ProductMaster?.product_name || `Item #${si.item_id}`,
      design_code: item?.ProductMaster?.design_code || '',
      mode,
      purity: si.purity,
      original_gold_rate: Number(si.gold_rate_used),
      original_weight: originalWeight,
      original_price: Number(si.final_price),
      prev_returned_qty: prevReturnedQty,
      prev_returned_weight: prevReturnedWeight,
      returnable_quantity: returnableQty,
      returnable_weight: returnableWeight,
      can_return: returnableWeight > 0.001,
    };
  });

  return {
    sale_id: sale.id,
    invoice_number: sale.invoice_number || sale.sale_number,
    sale_date: sale.sale_date,
    customer_id: sale.customer_id,
    customer: sale.Customer,
    items: itemsWithReturnLimits,
  };
}

/**
 * Processes a return or return-and-exchange for a past sale.
 */
export async function processSaleReturn({
  tenant_id,
  branch_id,
  user_id,
  sale_id,
  return_type = 'RETURN_REFUND', // 'RETURN_REFUND' or 'EXCHANGE'
  replacement_sale_id = null,
  return_items = [], // [{ sale_item_id, return_quantity, return_weight, disposition, reason }]
  items = [],
  refund_method = 'STORE_CREDIT', // CASH, UPI, BANK_TRANSFER, STORE_CREDIT, EXCHANGE_CREDIT
  reason,
  return_reason,
  notes,
  transaction: externalTransaction = null,
}) {
  const effectiveReason = reason || return_reason;
  const effectiveItems = (Array.isArray(return_items) && return_items.length > 0) ? return_items : items;

  if (!effectiveReason || !String(effectiveReason).trim()) {
    throw new AppError('A valid return reason is mandatory.', 400);
  }
  if (!Array.isArray(effectiveItems) || effectiveItems.length === 0) {
    throw new AppError('Select at least one item to return.', 400);
  }

  const isManagedTransaction = !externalTransaction;
  const t = externalTransaction || await sequelize.transaction();

  try {
    const sale = await Sale.findOne({
      where: { id: sale_id, tenant_id },
      include: [SaleItem, Customer],
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!sale) throw new AppError('Original sale record not found.', 404);
    if (sale.status === 'CANCELLED') throw new AppError('Cannot return items from a cancelled sale.', 400);

    // Verify remaining return limits for every requested line item
    const returnAudit = await getReturnableSaleItems(sale_id, tenant_id, { transaction: t });
    const limitsMap = {};
    for (const it of returnAudit.items) {
      limitsMap[it.sale_item_id] = it;
    }

    let totalSubtotalRefund = 0;
    let totalTaxRefund = 0;
    const processedReturnLines = [];

    for (const reqLine of effectiveItems) {
      const limitInfo = limitsMap[reqLine.sale_item_id];
      if (!limitInfo) {
        throw new AppError(`Line item #${reqLine.sale_item_id} does not belong to sale #${sale_id}.`, 400);
      }

      const returnQty = Number(reqLine.return_quantity || reqLine.quantity || 1);
      const returnWeight = round3(Number(reqLine.return_weight || reqLine.weight || limitInfo.returnable_weight));

      if (returnQty > limitInfo.returnable_quantity) {
        throw new AppError(
          `Requested return quantity (${returnQty}) exceeds remaining returnable quantity (${limitInfo.returnable_quantity}) for "${limitInfo.product_name}".`,
          400
        );
      }
      if (returnWeight <= 0 || returnWeight > limitInfo.returnable_weight + 0.001) {
        throw new AppError(
          `Requested return weight (${returnWeight}g) exceeds remaining returnable weight (${limitInfo.returnable_weight}g) for "${limitInfo.product_name}".`,
          400
        );
      }

      const originalSaleItem = (sale.SaleItems || []).find((si) => si.id === reqLine.sale_item_id);
      const originalLineTotal = Number(originalSaleItem.final_price);
      const originalNetWeight = Number(originalSaleItem.net_weight_used) || returnWeight;

      // Proportional refund calculation based on weight returned
      const refundRatio = originalNetWeight > 0 ? returnWeight / originalNetWeight : 1;
      const refundLineTotal = round2(originalLineTotal * refundRatio);
      const refundGst = round2(Number(originalSaleItem.gst_amount || 0) * refundRatio);
      const refundSubtotal = subMoney(refundLineTotal, refundGst);

      totalSubtotalRefund = addMoney(totalSubtotalRefund, refundSubtotal);
      totalTaxRefund = addMoney(totalTaxRefund, refundGst);

      processedReturnLines.push({
        sale_item_id: reqLine.sale_item_id,
        item_id: originalSaleItem.item_id,
        return_quantity: returnQty,
        return_weight: returnWeight,
        refund_rate_per_gram: Number(originalSaleItem.gold_rate_used),
        refund_gold_value: round2(Number(originalSaleItem.gold_value) * refundRatio),
        refund_making_charge: round2(Number(originalSaleItem.making_charge_amount || 0) * refundRatio),
        refund_stone_value: round2(Number(originalSaleItem.stone_value || 0) * refundRatio),
        refund_tax_amount: refundGst,
        refund_line_total: refundLineTotal,
        disposition: reqLine.disposition || 'RESTOCK', // RESTOCK, DAMAGED, SCRAP
        return_reason: reqLine.reason || reason,
      });
    }

    const totalRefundAmount = addMoney(totalSubtotalRefund, totalTaxRefund);

    // Generate Return Document Number
    const returnNumber = await generateNextInvoiceNumber({
      tenant_id,
      branch_id,
      series: 'RET',
      transaction: t,
    });

    const saleReturn = await SaleReturn.create(
      {
        tenant_id,
        branch_id,
        sale_id: sale.id,
        customer_id: sale.customer_id,
        return_number: returnNumber,
        return_date: new Date().toISOString().slice(0, 10),
        return_type,
        replacement_sale_id: replacement_sale_id || null,
        subtotal_refund: totalSubtotalRefund,
        tax_refund: totalTaxRefund,
        total_refund_amount: totalRefundAmount,
        refund_method,
        reason: effectiveReason,
        status: 'COMPLETED',
        notes: notes || null,
        created_by: user_id,
      },
      { transaction: t }
    );

    // Record line items and restore inventory according to disposition
    for (const rLine of processedReturnLines) {
      await SaleReturnItem.create(
        {
          sale_return_id: saleReturn.id,
          sale_item_id: rLine.sale_item_id,
          item_id: rLine.item_id,
          return_quantity: rLine.return_quantity,
          return_weight: rLine.return_weight,
          refund_rate_per_gram: rLine.refund_rate_per_gram,
          refund_gold_value: rLine.refund_gold_value,
          refund_making_charge: rLine.refund_making_charge,
          refund_stone_value: rLine.refund_stone_value,
          refund_tax_amount: rLine.refund_tax_amount,
          refund_line_total: rLine.refund_line_total,
          disposition: rLine.disposition,
          return_reason: rLine.return_reason,
        },
        { transaction: t }
      );

      // Inventory restoration logic
      const invItem = await Item.findOne({
        where: { id: rLine.item_id, tenant_id },
        include: [BulkItem],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });

      if (invItem) {
        if (rLine.disposition === 'RESTOCK') {
          if (invItem.mode === 'BULK') {
            const bi = invItem.BulkItem;
            bi.total_pieces = Number(bi.total_pieces || 0) + rLine.return_quantity;
            bi.total_gross_weight = round3(Number(bi.total_gross_weight || 0) + rLine.return_weight);
            bi.total_net_weight = round3(Number(bi.total_net_weight || 0) + rLine.return_weight);
            await bi.save({ transaction: t });
            invItem.status = 'IN_STOCK';
            await invItem.save({ transaction: t });
          } else {
            invItem.status = 'IN_STOCK';
            invItem.is_tray_display = false; // Restocked to wholesale shelf by default
            await invItem.save({ transaction: t });
          }
        } else if (rLine.disposition === 'DAMAGED') {
          invItem.status = 'DAMAGED';
          await invItem.save({ transaction: t });
        }

        // Ledger entry for return movement
        await StockMovement.create(
          {
            tenant_id,
            branch_id,
            item_id: invItem.id,
            movement_type: 'RETURN',
            bucket: 'WHOLESALE',
            quantity_change: rLine.disposition === 'RESTOCK' ? rLine.return_quantity : 0,
            weight_change: rLine.disposition === 'RESTOCK' ? rLine.return_weight : 0,
            reference_type: 'SALE_RETURN',
            reference_id: saleReturn.id,
            notes: `Return #${returnNumber} (Disposition: ${rLine.disposition})`,
            created_by: user_id,
          },
          { transaction: t }
        );
      }
    }

    // Customer ledger adjustment for Store Credit or Cash Refund
    if (sale.customer_id) {
      const customer = await Customer.findOne({
        where: { id: sale.customer_id, tenant_id },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (customer) {
        if (refund_method === 'STORE_CREDIT') {
          // Negative balance represents store credit/advance held by customer
          customer.current_balance = round2(Number(customer.current_balance || 0) - totalRefundAmount);
          await customer.save({ transaction: t });
        }
      }
    }

    if (isManagedTransaction) {
      await t.commit();
    }

    return {
      success: true,
      id: saleReturn.id,
      sale_return_id: saleReturn.id,
      return_number: saleReturn.return_number,
      total_refund_amount: totalRefundAmount,
      net_refund_amount: totalRefundAmount,
      tax_reversal_amount: totalTaxRefund,
      refund_method,
      items_returned_count: processedReturnLines.length,
    };
  } catch (err) {
    if (isManagedTransaction) {
      await t.rollback();
    }
    throw err;
  }
}
