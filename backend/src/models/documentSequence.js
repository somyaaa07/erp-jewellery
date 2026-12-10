// models/documentSequence.js
// One row per (tenant, document type) holding the last number handed out. Document numbers used
// to be built from the last 8 digits of Date.now(), which collides when two requests land in the
// same millisecond window and fails the (tenant_id, number) unique index with a 500.
export default (sequelize, DataTypes) => {
  const DocumentSequence = sequelize.define('DocumentSequence', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    doc_type: { type: DataTypes.STRING(40), allowNull: false }, // 'PURCHASE', 'SALE', 'INVOICE', 'MANUFACTURING'
    last_number: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  }, {
    tableName: 'document_sequences',
    indexes: [{ name: 'uq_document_sequences_tenant_type', unique: true, fields: ['tenant_id', 'doc_type'] }],
  });
  return DocumentSequence;
};
