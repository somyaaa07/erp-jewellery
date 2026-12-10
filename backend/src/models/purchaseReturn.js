// models/purchaseReturn.js - weight-wise return of purchased metal to the supplier.
export default (sequelize, DataTypes) => {
  const PurchaseReturn = sequelize.define('PurchaseReturn', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    purchase_id: { type: DataTypes.INTEGER, allowNull: false },
    supplier_id: { type: DataTypes.INTEGER, allowNull: false },
    return_number: { type: DataTypes.STRING(40), allowNull: false },
    gross_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false },
    fine_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: true },
    credit_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    reason: { type: DataTypes.STRING, allowNull: false },
    metal_movement_id: { type: DataTypes.INTEGER, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'purchase_returns',
    indexes: [
      { name: 'uq_purchase_returns_number', unique: true, fields: ['tenant_id', 'return_number'] },
      { name: 'ix_purchase_returns_purchase', fields: ['purchase_id'] },
    ],
  });
  return PurchaseReturn;
};
