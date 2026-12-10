// models/karigarPieceIssue.js - an existing tagged piece sent to a karigar (repair, polish, resize...).
// The Item row keeps its identity; only its status changes. This table is the history.
export default (sequelize, DataTypes) => {
  const KarigarPieceIssue = sequelize.define('KarigarPieceIssue', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    karigar_id: { type: DataTypes.INTEGER, allowNull: false },
    item_id: { type: DataTypes.INTEGER, allowNull: false },
    challan_number: { type: DataTypes.STRING(40), allowNull: false },
    purpose: { type: DataTypes.ENUM('REPAIR', 'POLISHING', 'RESIZING', 'STONE_SETTING', 'FINISHING', 'REWORK'), allowNull: false },
    issue_date: { type: DataTypes.DATEONLY, allowNull: false },
    expected_return_date: { type: DataTypes.DATEONLY, allowNull: true },
    weight_out: { type: DataTypes.DECIMAL(12, 3), allowNull: true },
    condition_out: { type: DataTypes.STRING, allowNull: true },
    status: { type: DataTypes.ENUM('OPEN', 'RETURNED'), allowNull: false, defaultValue: 'OPEN' },
    returned_on: { type: DataTypes.DATEONLY, allowNull: true },
    weight_in: { type: DataTypes.DECIMAL(12, 3), allowNull: true },
    condition_in: { type: DataTypes.STRING, allowNull: true },
    labour_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'karigar_piece_issues',
    indexes: [
      { name: 'uq_karigar_piece_issues_number', unique: true, fields: ['tenant_id', 'challan_number'] },
      { name: 'ix_karigar_piece_issues_item', fields: ['item_id'] },
    ],
  });
  return KarigarPieceIssue;
};
