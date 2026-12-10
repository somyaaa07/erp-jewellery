// models/oldGoldCreditUse.js - append-only record of exchange credit applied against a sale (or refunded).
export default (sequelize, DataTypes) => {
  const OldGoldCreditUse = sequelize.define('OldGoldCreditUse', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    purchase_id: { type: DataTypes.INTEGER, allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    reference_type: { type: DataTypes.STRING(40), allowNull: true },
    reference_id: { type: DataTypes.INTEGER, allowNull: true },
    note: { type: DataTypes.STRING, allowNull: true },
    idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'old_gold_credit_uses',
    updatedAt: false,
    indexes: [{ name: 'uq_old_gold_credit_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] }],
    hooks: {
      beforeUpdate: () => { throw new Error('Credit uses are append-only.'); },
      beforeDestroy: () => { throw new Error('Credit uses are append-only.'); },
      beforeBulkUpdate: () => { throw new Error('Credit uses are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Credit uses are append-only.'); },
    },
  });
  return OldGoldCreditUse;
};
