// services/pricingService.js
// Authoritative pricing calculations for the Sales / POS module.
// All financial math uses deterministic decimal arithmetic from utils/decimal.js.

import { Op } from 'sequelize';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import {
  round2,
  round3,
  addMoney,
  subMoney,
  mulMoney,
  divMoney,
  calcPercent,
  addWeight,
  subWeight,
} from '../utils/decimal.js';

const { GoldRate, PricingProfile, TenantTaxSettings, ProductMaster, MetalDetail, StoneDetail, BulkItem } = db;

/**
 * Normalizes common purity notation (e.g. 22KT, 916, 22 K -> 22K).
 */
export function normalizePurityCode(purity) {
  if (!purity) return '';
  const compact = String(purity).trim().toUpperCase().replace(/[\s\-_]+/g, '');
  if (['22KT', '22K', '916'].includes(compact)) return '22K';
  if (['24KT', '24K', '999'].includes(compact)) return '24K';
  if (['18KT', '18K', '750'].includes(compact)) return '18K';
  if (['14KT', '14K', '585'].includes(compact)) return '14K';
  return String(purity).trim().toUpperCase();
}

/**
 * Retrieves the latest applicable daily metal rate for a tenant/branch/metal/purity.
 * Branch rate takes priority over tenant-wide (branch_id = null) rate.
 */
export async function getApplicableRate({ tenant_id, branch_id, metal_type, purity, asOfDate, transaction }) {
  const dateFilter = asOfDate ? { [Op.lte]: asOfDate } : { [Op.lte]: new Date().toISOString().slice(0, 10) };
  const branchCondition = branch_id
    ? [{ branch_id }, { branch_id: null }]
    : [{ branch_id: null }];

  const normalized = normalizePurityCode(purity);
  const purityList = Array.from(new Set([purity, normalized].filter(Boolean)));
  const purityCondition = purityList.length === 1 ? purityList[0] : { [Op.in]: purityList };

  const rate = await GoldRate.findOne({
    where: {
      tenant_id,
      metal_type,
      purity: purityCondition,
      rate_date: dateFilter,
      [Op.or]: branchCondition,
    },
    order: [
      ['rate_date', 'DESC'],
      ['branch_id', 'DESC'],
      ['id', 'DESC'],
    ],
    limit: 1,
    transaction,
  });

  return rate;
}

/**
 * Retrieves or initializes default tenant tax settings.
 */
export async function getTenantTaxConfig(tenant_id, { transaction } = {}) {
  let settings = await TenantTaxSettings.findOne({ where: { tenant_id }, transaction });
  if (!settings) {
    settings = {
      tenant_id,
      gst_enabled: true,
      tax_type: 'AUTO_BY_STATE',
      default_gst_percent: 3.0,
      cgst_percent: 1.5,
      sgst_percent: 1.5,
      igst_percent: 3.0,
      making_charge_gst_percent: 3.0,
      price_is_tax_inclusive: false,
      default_hsn_code: '7113',
      old_gold_hsn_code: '7113',
      round_off_mode: 'NEAREST_RUPEE',
      pan_mandatory_threshold: 200000.0,
      invoice_notes: 'Goods once sold are subject to store return policy.',
    };
  }
  return settings;
}

/**
 * Resolves the most specific pricing profile:
 * branch+category > branch only > category only > tenant default.
 * If no custom profile is configured, returns an authoritative default fallback.
 */
export async function resolvePricingRule({ tenant_id, branch_id, category_id, profile_type, transaction }) {
  const candidates = await PricingProfile.findAll({
    where: { tenant_id, profile_type, is_active: true },
    transaction,
  });

  const score = (p) =>
    (p.branch_id === branch_id ? 2 : p.branch_id === null ? 0 : -1) +
    (p.category_id === category_id ? 2 : p.category_id === null ? 0 : -1);

  const valid = candidates.filter(
    (p) =>
      (p.branch_id === branch_id || p.branch_id === null) &&
      (p.category_id === category_id || p.category_id === null)
  );

  if (valid.length > 0) {
    valid.sort((a, b) => score(b) - score(a));
    return valid[0];
  }

  // Authoritative default fallback pricing profile if tenant has not set custom rules
  const taxConfig = await getTenantTaxConfig(tenant_id, { transaction });
  return {
    tenant_id,
    branch_id: null,
    category_id: null,
    profile_type,
    making_charge_type: 'PERCENT_OF_GOLD',
    making_charge_value: 0,
    wastage_percent: 0,
    gst_percent: taxConfig.default_gst_percent ?? 3.0,
    other_charges_flat: 0,
    is_active: true,
    is_default_fallback: true,
  };
}

/**
 * Computes the total stone valuation for an item.
 */
export function computeStonesTotal(stones = []) {
  if (!Array.isArray(stones)) return 0;
  return stones.reduce((sum, s) => {
    if (!s) return sum;
    if (s.price != null && !isNaN(Number(s.price))) return addMoney(sum, Number(s.price));
    if (s.stone_price != null && !isNaN(Number(s.stone_price))) return addMoney(sum, Number(s.stone_price));
    if (s.stone_rate != null) {
      const stoneVal = mulMoney(Number(s.stone_rate || 0), Number(s.stone_weight_carat || 0));
      return addMoney(sum, stoneVal);
    }
    return sum;
  }, 0);
}

/**
 * Authoritatively calculates price breakdown for a single item line.
 * Guaranteed decimal-safe.
 */
export async function calculateItemPrice(item, profileType = 'RETAIL', options = {}) {
  const { asOfDate, manualWeightRemoved, piecesCount = 1, transaction } = options;

  if (item.override_price != null) {
    return {
      profile_type: profileType,
      is_override: true,
      final_price: round2(item.override_price),
      breakdown: {
        note: 'Price set via manual item override; formulas bypassed.',
        subtotal: round2(item.override_price),
        gst_amount: 0,
      },
    };
  }

  const product = item.ProductMaster;
  const metal = item.MetalDetail;
  if (!product || !metal) {
    throw new AppError(
      `Item #${item.id} is missing linked product master or metal specifications.`,
      400
    );
  }

  const purity = metal.purity || product.default_purity;
  const metalType = product.metal_type || metal.metal_type || 'GOLD';

  // Derive weights:
  let grossWeight = Number(metal.gross_weight || 0);
  let netWeight = Number(metal.net_weight ?? grossWeight - Number(metal.less_weight || 0));

  if (item.mode === 'BULK') {
    if (manualWeightRemoved != null && Number(manualWeightRemoved) > 0) {
      grossWeight = Number(manualWeightRemoved);
      const totalBulkGross = Number(item.BulkItem?.total_gross_weight || grossWeight);
      const totalBulkNet = Number(item.BulkItem?.total_net_weight || netWeight);
      const ratio = totalBulkGross > 0 ? totalBulkNet / totalBulkGross : 1;
      netWeight = round3(grossWeight * ratio);
    } else if (item.BulkItem && Number(item.BulkItem.total_pieces) > 0) {
      const totalPieces = Number(item.BulkItem.total_pieces);
      const perPieceGross = Number(item.BulkItem.total_gross_weight) / totalPieces;
      const perPieceNet = Number(item.BulkItem.total_net_weight) / totalPieces;
      grossWeight = round3(perPieceGross * Number(piecesCount));
      netWeight = round3(perPieceNet * Number(piecesCount));
    }
  }

  grossWeight = round3(grossWeight);
  netWeight = round3(netWeight);

  // Metal Rate Lookup:
  const rateRecord = await getApplicableRate({
    tenant_id: item.tenant_id,
    branch_id: item.branch_id,
    metal_type: metalType,
    purity,
    asOfDate,
    transaction,
  });

  if (!rateRecord) {
    throw new AppError(
      `No daily rate has been set for ${purity} ${metalType}. Daily rate must be entered before billing.`,
      400
    );
  }

  const ratePerGram = round2(rateRecord.rate_per_gram);

  // Pricing Profile & Tax Settings:
  const profile = await resolvePricingRule({
    tenant_id: item.tenant_id,
    branch_id: item.branch_id,
    category_id: product.category_id,
    profile_type: profileType,
    transaction,
  });

  if (!profile) {
    throw new AppError(
      `No ${profileType} pricing profile is configured for this category/branch. Configure pricing rules first.`,
      400
    );
  }

  const taxConfig = await getTenantTaxConfig(item.tenant_id, { transaction });

  // Making charges & wastage
  const makingType = product.making_charge_type || profile.making_charge_type || 'PERCENT_OF_GOLD';
  const makingValue = Number(
    product.making_charge_value != null ? product.making_charge_value : profile.making_charge_value || 0
  );
  const wastagePercent = Number(
    product.wastage_percent_override != null ? product.wastage_percent_override : profile.wastage_percent || 0
  );

  const goldValue = mulMoney(netWeight, ratePerGram);

  let makingCharge = 0;
  if (makingType === 'PER_GRAM') {
    makingCharge = mulMoney(netWeight, makingValue);
  } else if (makingType === 'PERCENT_OF_GOLD') {
    makingCharge = calcPercent(goldValue, makingValue);
  } else {
    // FLAT
    makingCharge = round2(makingValue);
  }

  const wastageAmount = mulMoney(calcPercent(grossWeight, wastagePercent), ratePerGram);
  const stoneValue = computeStonesTotal(item.StoneDetails || []);
  const otherCharges = round2(Number(profile.other_charges_flat || 0));

  const subtotal = addMoney(goldValue, makingCharge, wastageAmount, stoneValue, otherCharges);

  const effectiveGstPercent = taxConfig.gst_enabled
    ? Number(profile.gst_percent ?? taxConfig.default_gst_percent ?? 3.0)
    : 0;
  const gstAmount = calcPercent(subtotal, effectiveGstPercent);
  const finalPrice = addMoney(subtotal, gstAmount);

  return {
    profile_type: profileType,
    is_override: false,
    final_price: finalPrice,
    breakdown: {
      metal_type: metalType,
      purity,
      rate_record_id: rateRecord.id,
      gold_rate_used: ratePerGram,
      rate_date: rateRecord.rate_date,
      gross_weight: grossWeight,
      net_weight: netWeight,
      gold_value: goldValue,
      making_charge: makingCharge,
      making_charge_type: makingType,
      making_charge_value: makingValue,
      wastage_percent: wastagePercent,
      wastage_amount: wastageAmount,
      stone_value: stoneValue,
      other_charges: otherCharges,
      subtotal,
      gst_percent: effectiveGstPercent,
      gst_amount: gstAmount,
      hsn_code: product.hsn_code || taxConfig.default_hsn_code || '7113',
    },
  };
}

/**
 * Evaluates customer old gold scrap exchange.
 * Calculates net weight, pure weight, melting loss deduction, and credit amount.
 */
export async function evaluateOldGold({
  tenant_id,
  branch_id,
  metal_type = 'GOLD',
  purity,
  gross_weight,
  stone_weight = 0,
  melting_loss_percent = 0,
  custom_rate_per_gram = null,
  custom_rate = null,
  transaction = null,
}) {
  const gross = round3(gross_weight);
  const stones = round3(stone_weight);
  if (gross <= 0) throw new AppError('Old gold gross weight must be greater than zero.', 400);
  if (stones >= gross) throw new AppError('Stone weight cannot exceed or equal gross weight.', 400);

  const netWeight = subWeight(gross, stones);
  const meltingLossPct = Number(melting_loss_percent || 0);
  if (meltingLossPct < 0 || meltingLossPct > 50) {
    throw new AppError('Melting loss percentage must be between 0% and 50%.', 400);
  }

  const meltingLossWeight = round3((netWeight * meltingLossPct) / 100);
  const pureWeight = subWeight(netWeight, meltingLossWeight);

  const effectiveCustomRate = custom_rate_per_gram != null ? custom_rate_per_gram : custom_rate;
  let ratePerGram = effectiveCustomRate ? round2(effectiveCustomRate) : null;
  if (!ratePerGram) {
    const rateRecord = await getApplicableRate({
      tenant_id,
      branch_id,
      metal_type,
      purity,
      transaction,
    });
    if (!rateRecord) {
      throw new AppError(
        `No metal rate found for old gold (${purity} ${metal_type}). Please set today's rate or provide an agreed purchase rate.`,
        400
      );
    }
    ratePerGram = round2(rateRecord.rate_per_gram);
  }

  const calculatedValue = mulMoney(pureWeight, ratePerGram);
  const deductionAmount = 0.0; // Configurable handling/refining fee
  const finalCreditAmount = subMoney(calculatedValue, deductionAmount);

  return {
    metal_type,
    purity,
    gross_weight: gross,
    stone_weight: stones,
    net_weight: netWeight,
    melting_loss_percent: meltingLossPct,
    melting_loss_weight: meltingLossWeight,
    pure_weight: pureWeight,
    fine_weight: pureWeight,
    rate_per_gram: ratePerGram,
    calculated_value: calculatedValue,
    deduction_amount: deductionAmount,
    final_credit_amount: finalCreditAmount,
    net_value: finalCreditAmount,
    credit_amount: finalCreditAmount,
  };
}

/**
 * Builds a preview quote for the frontend POS checkout.
 * Backend-only calculation guarantees clients cannot tamper with prices.
 */
export async function buildCartPricingQuote({
  tenant_id,
  branch_id,
  items = [],
  old_gold_entries = [],
  discount_amount = 0,
}) {
  const taxConfig = await getTenantTaxConfig(tenant_id);

  let subtotal = 0;
  let totalGst = 0;
  const lineQuotes = [];

  for (const line of items) {
    const item = await db.Item.findOne({
      where: { id: line.item_id, tenant_id },
      include: [
        { model: ProductMaster, include: [db.Category] },
        MetalDetail,
        StoneDetail,
        BulkItem,
      ],
    });

    if (!item) {
      throw new AppError(`Item #${line.item_id} not found in inventory.`, 404);
    }

    if (branch_id && item.branch_id && String(item.branch_id) !== String(branch_id)) {
      throw new AppError(`Item #${item.id} belongs to a different branch.`, 403);
    }

    const source = String(line.source || 'TRAY').toUpperCase();
    const profileType = source === 'WHOLESALE' ? 'WHOLESALE' : 'RETAIL';
    const quantity = Number(line.quantity || 1);
    const manualWeightRemoved = line.manual_weight_removed ? Number(line.manual_weight_removed) : null;

    // Authoritative unit calculation (piecesCount = 1)
    const calc = await calculateItemPrice(item, profileType, {
      manualWeightRemoved,
      piecesCount: 1,
    });

    // If PIECE mode and quantity > 1 (rare), or BULK per piece
    const scale = item.mode === 'BULK' && !manualWeightRemoved ? Math.max(1, quantity) : 1;
    const lineTotal = round2(calc.final_price * scale);
    const lineSubtotal = round2(calc.breakdown.subtotal * scale);
    const lineGst = round2(calc.breakdown.gst_amount * scale);

    subtotal = addMoney(subtotal, lineSubtotal);
    totalGst = addMoney(totalGst, lineGst);

    lineQuotes.push({
      item_id: item.id,
      item_code: item.barcode_value || `ITEM-${item.id}`,
      product_name: item.ProductMaster?.product_name || `Item #${item.id}`,
      design_code: item.ProductMaster?.design_code || '',
      category: item.ProductMaster?.Category?.name || '',
      mode: item.mode,
      source,
      quantity,
      manual_weight_removed: manualWeightRemoved,
      gross_weight: round3(calc.breakdown.gross_weight * scale),
      net_weight: round3(calc.breakdown.net_weight * scale),
      breakdown: {
        ...calc.breakdown,
        gross_weight: round3(calc.breakdown.gross_weight * scale),
        net_weight: round3(calc.breakdown.net_weight * scale),
        gold_value: round2(calc.breakdown.gold_value * scale),
        making_charge: round2(calc.breakdown.making_charge * scale),
        wastage_amount: round2(calc.breakdown.wastage_amount * scale),
        stone_value: round2(calc.breakdown.stone_value * scale),
        other_charges: round2(calc.breakdown.other_charges * scale),
        subtotal: lineSubtotal,
        gst_amount: lineGst,
      },
      line_total: lineTotal,
    });
  }

  // Calculate Old Gold deduction
  let oldGoldTotalCredit = 0;
  const evaluatedOldGold = [];
  for (const og of old_gold_entries) {
    const evaluated = await evaluateOldGold({
      tenant_id,
      branch_id,
      metal_type: og.metal_type || 'GOLD',
      purity: og.purity,
      gross_weight: og.gross_weight,
      stone_weight: og.stone_weight || 0,
      melting_loss_percent: og.melting_loss_percent || 0,
      custom_rate_per_gram: og.rate_per_gram,
    });
    oldGoldTotalCredit = addMoney(oldGoldTotalCredit, evaluated.final_credit_amount);
    evaluatedOldGold.push(evaluated);
  }

  const grossTotal = addMoney(subtotal, totalGst);
  const discount = round2(discount_amount || 0);
  const afterDiscount = Math.max(0, subMoney(grossTotal, discount));
  const netPayableBeforeRound = Math.max(0, subMoney(afterDiscount, oldGoldTotalCredit));

  let finalPayable = netPayableBeforeRound;
  let roundOffAmount = 0;
  if (taxConfig.round_off_mode === 'NEAREST_RUPEE') {
    finalPayable = Math.round(netPayableBeforeRound);
    roundOffAmount = round2(finalPayable - netPayableBeforeRound);
  }

  return {
    subtotal,
    gst_total: totalGst,
    gross_total: grossTotal,
    discount_amount: discount,
    old_gold_amount: oldGoldTotalCredit,
    round_off_amount: roundOffAmount,
    net_payable_amount: finalPayable,
    lines: lineQuotes,
    old_gold: evaluatedOldGold,
    tax_config: {
      gst_enabled: taxConfig.gst_enabled,
      default_gst_percent: taxConfig.default_gst_percent,
      cgst_percent: taxConfig.cgst_percent,
      sgst_percent: taxConfig.sgst_percent,
      igst_percent: taxConfig.igst_percent,
      round_off_mode: taxConfig.round_off_mode,
    },
  };
}
