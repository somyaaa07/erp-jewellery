// models/refiningReceipt.js - one return from the refiner: refined metal, recoverable scrap, approved loss, charges.
export default (sequelize, DataTypes) => {
  const RefiningReceipt = sequelize.define('RefiningReceipt', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    job_id: { type: DataTypes.INTEGER, allowNull: false },
    receipt_number: { type: DataTypes.STRING(40), allowNull: false },
    received_date: { type: DataTypes.DATEONLY, allowNull: false },
    refined_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    refined_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    refined_lot_id: { type: DataTypes.INTEGER, allowNull: true },
    scrap_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    scrap_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    scrap_lot_id: { type: DataTypes.INTEGER, allowNull: true },
    process_loss_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    loss_reason: { type: DataTypes.STRING, allowNull: true },
    charges: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    outstanding_fine_after: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'refining_receipts',
    indexes: [{ name: 'uq_refining_receipt_number', unique: true, fields: ['tenant_id', 'receipt_number'] }],
  });
  return RefiningReceipt;
};
