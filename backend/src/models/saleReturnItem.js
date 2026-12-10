export default (sequelize, DataTypes) => {
  const SaleReturnItem = sequelize.define('SaleReturnItem', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    return_id: { type: DataTypes.INTEGER, allowNull: false },
    sale_item_id: { type: DataTypes.INTEGER, allowNull: false },
    item_id: { type: DataTypes.INTEGER, allowNull: false },
    quantity: { type: DataTypes.INTEGER, allowNull: false },
    gross_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: true },
    net_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: true },
    credit_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    gst_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  }, { tableName: 'sale_return_items', indexes: [{ name: 'ix_sale_return_items_return', fields: ['return_id'] }] });
  return SaleReturnItem;
};
