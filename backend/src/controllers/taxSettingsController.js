// controllers/taxSettingsController.js
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';

const { TenantTaxSettings } = db;

export const getTaxSettings = async (req, res, next) => {
  try {
    let settings = await TenantTaxSettings.findOne({
      where: { tenant_id: req.scope.tenant_id },
    });

    if (!settings) {
      settings = await TenantTaxSettings.create({
        tenant_id: req.scope.tenant_id,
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
      });
    }

    res.json(settings);
  } catch (err) {
    next(err);
  }
};

export const updateTaxSettings = async (req, res, next) => {
  try {
    let settings = await TenantTaxSettings.findOne({
      where: { tenant_id: req.scope.tenant_id },
    });

    if (!settings) {
      settings = await TenantTaxSettings.create({
        tenant_id: req.scope.tenant_id,
        ...req.body,
      });
    } else {
      const allowedFields = [
        'gst_enabled',
        'tax_type',
        'default_gst_percent',
        'cgst_percent',
        'sgst_percent',
        'igst_percent',
        'making_charge_gst_percent',
        'price_is_tax_inclusive',
        'default_hsn_code',
        'old_gold_hsn_code',
        'round_off_mode',
        'pan_mandatory_threshold',
        'invoice_notes',
      ];

      allowedFields.forEach((field) => {
        if (req.body[field] !== undefined) settings[field] = req.body[field];
      });

      await settings.save();
    }

    res.json(settings);
  } catch (err) {
    next(err);
  }
};
