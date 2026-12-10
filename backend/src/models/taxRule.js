// models/taxRule.js - effective-dated GST rate for a sale. Nothing here is a built-in rate: the shop (with its
// accountant) enters the rules. When NO rule matches a sale, the existing pricing-profile gst_percent is used
// exactly as before, so nothing changes until a rule is added.
export default (sequelize, DataTypes) => {
  const TaxRule = sequelize.define('TaxRule', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    name: { type: DataTypes.STRING, allowNull: false },
    metal_type: { type: DataTypes.ENUM('GOLD', 'SILVER', 'PLATINUM', 'OTHER'), allowNull: true }, // NULL = any metal
    hsn_code: { type: DataTypes.STRING(10), allowNull: true }, // NULL = any HSN
    rate_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    effective_from: { type: DataTypes.DATEONLY, allowNull: false },
    effective_to: { type: DataTypes.DATEONLY, allowNull: true }, // NULL = open ended
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    notes: { type: DataTypes.STRING, allowNull: true },
  }, { tableName: 'tax_rules', indexes: [{ name: 'ix_tax_rules_tenant', fields: ['tenant_id', 'effective_from'] }] });
  return TaxRule;
};
