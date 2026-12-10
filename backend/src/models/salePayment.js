// models/salePayment.js - append-only money movements against a sale.
//   RECEIPT  money in    REFUND  money back to the customer    REVERSAL  cancels an earlier RECEIPT (e.g. bounced cheque)
export const PAY_MODES = ['CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'];
export default (sequelize, DataTypes) => {
  const SalePayment = sequelize.define('SalePayment', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    sale_id: { type: DataTypes.INTEGER, allowNull: false },
    customer_id: { type: DataTypes.INTEGER, allowNull: true },
    kind: { type: DataTypes.ENUM('RECEIPT', 'REFUND', 'REVERSAL'), allowNull: false },
    mode: { type: DataTypes.ENUM(...PAY_MODES), allowNull: false },
    amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    reference: { type: DataTypes.STRING(120), allowNull: true },
    reason: { type: DataTypes.STRING, allowNull: true },
    paid_on: { type: DataTypes.DATEONLY, allowNull: false },
    reverses_id: { type: DataTypes.INTEGER, allowNull: true },
    idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'sale_payments', updatedAt: false,
    indexes: [{ name: 'uq_sale_payments_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] }, { name: 'ix_sale_payments_sale', fields: ['sale_id'] }],
    hooks: {
      beforeUpdate: () => { throw new Error('Payments are append-only. Post a reversal instead.'); },
      beforeDestroy: () => { throw new Error('Payments are append-only. Post a reversal instead.'); },
      beforeBulkUpdate: () => { throw new Error('Payments are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Payments are append-only.'); },
    },
  });
  return SalePayment;
};
