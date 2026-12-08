// models/saleReturn.js
// Immutable return/credit-note record linked to an original sale.
// Supports partial/full returns and linked exchanges.

export default (sequelize, DataTypes) => {
  const SaleReturn = sequelize.define(
    'SaleReturn',
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      sale_id: { type: DataTypes.INTEGER, allowNull: false },
      customer_id: { type: DataTypes.INTEGER, allowNull: true },
      return_number: { type: DataTypes.STRING, allowNull: false },
      return_date: {
        type: DataTypes.DATEONLY,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      return_type: {
        type: DataTypes.ENUM('RETURN_REFUND', 'EXCHANGE'),
        allowNull: false,
        defaultValue: 'RETURN_REFUND',
      },
      replacement_sale_id: { type: DataTypes.INTEGER, allowNull: true }, // Linked new sale if EXCHANGE
      subtotal_refund: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
      tax_refund: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
      total_refund_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
      refund_method: {
        type: DataTypes.ENUM('CASH', 'UPI', 'BANK_TRANSFER', 'STORE_CREDIT', 'EXCHANGE_CREDIT'),
        allowNull: false,
        defaultValue: 'STORE_CREDIT',
      },
      reason: { type: DataTypes.STRING, allowNull: false },
      status: {
        type: DataTypes.ENUM('DRAFT', 'COMPLETED', 'CANCELLED'),
        allowNull: false,
        defaultValue: 'COMPLETED',
      },
      notes: { type: DataTypes.STRING, allowNull: true },
      created_by: { type: DataTypes.INTEGER, allowNull: true },
    },
    {
      tableName: 'sale_returns',
      indexes: [
        { unique: true, fields: ['tenant_id', 'return_number'] },
        { fields: ['tenant_id', 'sale_id'] },
        { fields: ['tenant_id', 'customer_id'] },
        { fields: ['tenant_id', 'branch_id', 'return_date'] },
      ],
    }
  );

  SaleReturn.associate = (models) => {
    SaleReturn.belongsTo(models.Sale, { foreignKey: 'sale_id' });
    SaleReturn.belongsTo(models.Sale, { foreignKey: 'replacement_sale_id', as: 'replacementSale' });
    SaleReturn.belongsTo(models.Customer, { foreignKey: 'customer_id' });
    SaleReturn.hasMany(models.SaleReturnItem, { foreignKey: 'sale_return_id' });
    SaleReturn.belongsTo(models.User, { foreignKey: 'created_by', as: 'processedBy' });
  };

  return SaleReturn;
};
