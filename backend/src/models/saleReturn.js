// models/saleReturn.js - credit note for goods returned (or a whole sale cancelled). The original sale and its
// invoice are never edited or deleted; this document reverses them.
export default (sequelize, DataTypes) => {
  const SaleReturn = sequelize.define('SaleReturn', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    sale_id: { type: DataTypes.INTEGER, allowNull: false },
    credit_note_number: { type: DataTypes.STRING(40), allowNull: false },
    kind: { type: DataTypes.ENUM('RETURN', 'CANCELLATION'), allowNull: false, defaultValue: 'RETURN' },
    credit_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    gst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    cgst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    sgst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    igst_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
    reason: { type: DataTypes.STRING, allowNull: false },
    request_key: { type: DataTypes.STRING(120), allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'sale_returns',
    indexes: [{ name: 'uq_sale_returns_number', unique: true, fields: ['tenant_id', 'credit_note_number'] }, { name: 'uq_sale_returns_request', unique: true, fields: ['tenant_id', 'request_key'] }],
  });
  return SaleReturn;
};
