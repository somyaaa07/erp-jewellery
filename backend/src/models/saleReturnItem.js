// models/saleReturnItem.js
// Individual line items returned in a SaleReturn.
// Tracks returned quantity, weight, refunded amount, and inventory disposition.

export default (sequelize, DataTypes) => {
  const SaleReturnItem = sequelize.define(
    'SaleReturnItem',
    {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      sale_return_id: { type: DataTypes.INTEGER, allowNull: false },
      sale_item_id: { type: DataTypes.INTEGER, allowNull: false },
      item_id: { type: DataTypes.INTEGER, allowNull: false },
      return_quantity: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      return_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false },
      refund_rate_per_gram: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
      refund_gold_value: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      refund_making_charge: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      refund_stone_value: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      refund_tax_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      refund_line_total: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      disposition: {
        type: DataTypes.ENUM('RESTOCK', 'DAMAGED', 'SCRAP'),
        allowNull: false,
        defaultValue: 'RESTOCK',
      },
      return_reason: { type: DataTypes.STRING, allowNull: true },
    },
    {
      tableName: 'sale_return_items',
      indexes: [
        { fields: ['sale_return_id'] },
        { fields: ['sale_item_id'] },
        { fields: ['item_id'] },
      ],
    }
  );

  SaleReturnItem.associate = (models) => {
    SaleReturnItem.belongsTo(models.SaleReturn, { foreignKey: 'sale_return_id' });
    SaleReturnItem.belongsTo(models.SaleItem, { foreignKey: 'sale_item_id' });
    SaleReturnItem.belongsTo(models.Item, { foreignKey: 'item_id' });
  };

  return SaleReturnItem;
};
