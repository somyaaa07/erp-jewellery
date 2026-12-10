// models/sale.js
export default (sequelize, DataTypes) => {
  const Sale = sequelize.define('Sale', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    customer_id: { type: DataTypes.INTEGER, allowNull: true },
    sale_number: { type: DataTypes.STRING, allowNull: false },
    sale_date: { type: DataTypes.DATEONLY, allowNull: false, defaultValue: DataTypes.NOW },
    sale_type: { type: DataTypes.ENUM('RETAIL', 'WHOLESALE'), allowNull: false, defaultValue: 'RETAIL' },
    subtotal_amount: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    discount_amount: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    gst_amount: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    total_amount: { type: DataTypes.DECIMAL(14, 2), defaultValue: 0 },
    payment_status: { type: DataTypes.ENUM('PAID', 'PARTIAL', 'UNPAID'), defaultValue: 'UNPAID' },
    status: { type: DataTypes.ENUM('DRAFT', 'CONFIRMED', 'CANCELLED'), defaultValue: 'DRAFT' },
    // TAX_INVOICE (default, how every existing sale is treated) or BILL_OF_SUPPLY (no GST charged).
    document_type: { type: DataTypes.ENUM('TAX_INVOICE', 'BILL_OF_SUPPLY'), allowNull: false, defaultValue: 'TAX_INVOICE' },
    // GST split of gst_amount. NULL when the shop has no state configured (legacy: only the total is shown).
    tax_type: { type: DataTypes.ENUM('INTRA_STATE', 'INTER_STATE'), allowNull: true },
    cgst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    sgst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    igst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    place_of_supply: { type: DataTypes.STRING(2), allowNull: true },
    shop_gstin: { type: DataTypes.STRING(20), allowNull: true },
    customer_gstin: { type: DataTypes.STRING(20), allowNull: true },
    // How the bill was settled. None of these change the taxable value.
    paid_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    advance_applied: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    exchange_applied: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    returned_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    estimate_id: { type: DataTypes.INTEGER, allowNull: true },
    // Client-supplied id for a POS submit: sending the same one twice returns the first bill instead of selling twice.
    request_key: { type: DataTypes.STRING(120), allowNull: true },
    cancel_reason: { type: DataTypes.STRING, allowNull: true },
    cancelled_at: { type: DataTypes.DATE, allowNull: true },
  }, {
    tableName: 'sales',
    indexes: [{ unique: true, fields: ['tenant_id', 'sale_number'] }],
  });

  Sale.associate = (models) => {
    Sale.belongsTo(models.Customer, { foreignKey: 'customer_id' });
    Sale.hasMany(models.SaleItem, { foreignKey: 'sale_id' });
    Sale.hasOne(models.Invoice, { foreignKey: 'sale_id' });
  };

  return Sale;
};
