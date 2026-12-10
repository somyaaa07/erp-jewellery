// models/karigarIssue.js - bulk metal issue challan to a karigar.
export default (sequelize, DataTypes) => {
  const KarigarIssue = sequelize.define('KarigarIssue', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    karigar_id: { type: DataTypes.INTEGER, allowNull: false },
    challan_number: { type: DataTypes.STRING(40), allowNull: false },
    issue_date: { type: DataTypes.DATEONLY, allowNull: false },
    metal_lot_id: { type: DataTypes.INTEGER, allowNull: false },
    purity_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    gross_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    fine_weight: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    expected_designs: { type: DataTypes.STRING, allowNull: true },
    expected_pieces: { type: DataTypes.INTEGER, allowNull: true },
    expected_return_date: { type: DataTypes.DATEONLY, allowNull: true },
    // Terms agreed on the day, copied from the karigar master so later rate changes do not rewrite history.
    agreed_labour_rate: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    agreed_labour_type: { type: DataTypes.ENUM('PER_GRAM', 'PER_PIECE', 'FIXED'), allowNull: false, defaultValue: 'PER_GRAM' },
    agreed_wastage_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    // Fine metal / gross (at the lot's purity) still held by the karigar for this challan.
    outstanding_fine: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    outstanding_gross: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
    status: { type: DataTypes.ENUM('OPEN', 'PARTIAL', 'SHORTAGE_APPROVED', 'CLOSED'), allowNull: false, defaultValue: 'OPEN' },
    closure_note: { type: DataTypes.STRING, allowNull: true },
    notes: { type: DataTypes.STRING, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'karigar_issues',
    indexes: [
      { name: 'uq_karigar_issues_number', unique: true, fields: ['tenant_id', 'challan_number'] },
      { name: 'ix_karigar_issues_karigar', fields: ['karigar_id'] },
    ],
  });
  return KarigarIssue;
};
