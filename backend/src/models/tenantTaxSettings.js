// models/tenantTaxSettings.js
// Configurable GST and jurisdictional taxation policies per tenant.
// Avoids hardcoded tax rates and provides legal compliance defaults.

export default (sequelize, DataTypes) => {
  const TenantTaxSettings = sequelize.define(
    'TenantTaxSettings',
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false, unique: true },
      gst_enabled: { type: DataTypes.BOOLEAN, defaultValue: true },
      tax_type: {
        type: DataTypes.ENUM('CGST_SGST', 'IGST', 'AUTO_BY_STATE'),
        allowNull: false,
        defaultValue: 'AUTO_BY_STATE',
      },
      default_gst_percent: { type: DataTypes.DECIMAL(5, 2), defaultValue: 3.00 },
      cgst_percent: { type: DataTypes.DECIMAL(5, 2), defaultValue: 1.50 },
      sgst_percent: { type: DataTypes.DECIMAL(5, 2), defaultValue: 1.50 },
      igst_percent: { type: DataTypes.DECIMAL(5, 2), defaultValue: 3.00 },
      making_charge_gst_percent: { type: DataTypes.DECIMAL(5, 2), defaultValue: 3.00 },
      price_is_tax_inclusive: { type: DataTypes.BOOLEAN, defaultValue: false },
      default_hsn_code: { type: DataTypes.STRING, defaultValue: '7113' },
      old_gold_hsn_code: { type: DataTypes.STRING, defaultValue: '7113' },
      round_off_mode: {
        type: DataTypes.ENUM('NEAREST_RUPEE', 'EXACT'),
        defaultValue: 'NEAREST_RUPEE',
      },
      pan_mandatory_threshold: { type: DataTypes.DECIMAL(12, 2), defaultValue: 200000.00 },
      invoice_notes: { type: DataTypes.TEXT, allowNull: true },
    },
    {
      tableName: 'tenant_tax_settings',
    }
  );

  TenantTaxSettings.associate = (models) => {
    TenantTaxSettings.belongsTo(models.Tenant, { foreignKey: 'tenant_id' });
  };

  return TenantTaxSettings;
};
