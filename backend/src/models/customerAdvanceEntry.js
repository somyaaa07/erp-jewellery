// models/customerAdvanceEntry.js - append-only customer advance account. balance = sum(amount).
//   RECEIVED +   APPLIED - (used on a sale)   REFUNDED - (paid back)   APPLIED_REVERSAL + (sale cancelled / returned to advance)
export default (sequelize, DataTypes) => {
  const CustomerAdvanceEntry = sequelize.define('CustomerAdvanceEntry', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    customer_id: { type: DataTypes.INTEGER, allowNull: false },
    entry_type: { type: DataTypes.ENUM('RECEIVED', 'APPLIED', 'REFUNDED', 'APPLIED_REVERSAL', 'RETURN_CREDIT'), allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    mode: { type: DataTypes.ENUM('CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'), allowNull: true },
    sale_id: { type: DataTypes.INTEGER, allowNull: true },
    reference: { type: DataTypes.STRING(120), allowNull: true },
    note: { type: DataTypes.STRING, allowNull: true },
    entry_date: { type: DataTypes.DATEONLY, allowNull: false },
    idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'customer_advance_entries', updatedAt: false,
    indexes: [{ name: 'uq_cust_advance_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] }, { name: 'ix_cust_advance_customer', fields: ['customer_id'] }],
    hooks: {
      beforeUpdate: () => { throw new Error('Advance entries are append-only.'); },
      beforeDestroy: () => { throw new Error('Advance entries are append-only.'); },
      beforeBulkUpdate: () => { throw new Error('Advance entries are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Advance entries are append-only.'); },
    },
  });
  return CustomerAdvanceEntry;
};
