// models/karigarReceipt.js - one return of finished goods / scrap / loss against an issue challan.
export default (sequelize, DataTypes) => {
  const KarigarReceipt = sequelize.define('KarigarReceipt', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    issue_id: { type: DataTypes.INTEGER, allowNull: false },
    karigar_id: { type: DataTypes.INTEGER, allowNull: false },
    receipt_number: { type: DataTypes.STRING(40), allowNull: false },
    received_date: { type: DataTypes.DATEONLY, allowNull: false },
    pieces: { type: DataTypes.JSON, allowNull: true },
    finished_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    finished_net: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    finished_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    scrap_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    scrap_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    scrap_lot_id: { type: DataTypes.INTEGER, allowNull: true },
    alloy_added_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    approved_loss_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    loss_reason: { type: DataTypes.STRING, allowNull: true },
    loss_approved_by: { type: DataTypes.INTEGER, allowNull: true },
    commercial_wastage_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    labour_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    quality_result: { type: DataTypes.ENUM('PASSED', 'REWORK', 'REJECTED'), allowNull: false, defaultValue: 'PASSED' },
    outstanding_fine_after: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    notes: { type: DataTypes.STRING, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'karigar_receipts',
    indexes: [
      { name: 'uq_karigar_receipts_number', unique: true, fields: ['tenant_id', 'receipt_number'] },
      { name: 'ix_karigar_receipts_issue', fields: ['issue_id'] },
    ],
  });
  return KarigarReceipt;
};
