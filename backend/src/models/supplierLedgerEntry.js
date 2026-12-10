// models/supplierLedgerEntry.js
// Append-only supplier account. The supplier's balance is opening balance + the sum of these rows;
// nothing the frontend sends is ever used as a balance.
//   money_amount  > 0  we owe the supplier more   (purchase, credit-side adjustment)
//   money_amount  < 0  we owe less / supplier owes us (payment, advance, return, debit note)
//   fine_metal    > 0  fine metal received from the supplier, < 0 returned to them
export const ENTRY_TYPES = ['PURCHASE', 'PAYMENT', 'ADVANCE', 'PURCHASE_RETURN', 'DEBIT_NOTE', 'CREDIT_NOTE', 'REVERSAL'];
export const PAYMENT_MODES = ['CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'];

export default (sequelize, DataTypes) => {
  const SupplierLedgerEntry = sequelize.define('SupplierLedgerEntry', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    supplier_id: { type: DataTypes.INTEGER, allowNull: false },
    entry_type: { type: DataTypes.ENUM(...ENTRY_TYPES), allowNull: false },
    money_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    fine_metal: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    doc_type: { type: DataTypes.STRING(40), allowNull: true },
    doc_id: { type: DataTypes.INTEGER, allowNull: true },
    payment_mode: { type: DataTypes.ENUM(...PAYMENT_MODES), allowNull: true },
    reference: { type: DataTypes.STRING(120), allowNull: true },
    reason: { type: DataTypes.STRING, allowNull: true },
    entry_date: { type: DataTypes.DATEONLY, allowNull: false },
    idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
    reverses_id: { type: DataTypes.INTEGER, allowNull: true },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'supplier_ledger_entries',
    updatedAt: false,
    indexes: [
      { name: 'uq_supplier_entries_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] },
      { name: 'ix_supplier_entries_supplier', fields: ['supplier_id'] },
      { name: 'ix_supplier_entries_doc', fields: ['tenant_id', 'doc_type', 'doc_id'] },
    ],
    hooks: {
      beforeUpdate: () => { throw new Error('Supplier ledger entries are append-only. Post a reversal instead.'); },
      beforeDestroy: () => { throw new Error('Supplier ledger entries are append-only. Post a reversal instead.'); },
      beforeBulkUpdate: () => { throw new Error('Supplier ledger entries are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Supplier ledger entries are append-only.'); },
    },
  });
  return SupplierLedgerEntry;
};
