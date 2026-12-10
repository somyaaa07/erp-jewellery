// models/karigarLedgerEntry.js - append-only karigar account (money AND fine metal).
//   money_amount > 0  we owe the karigar (labour, wastage charge, adjustment) / < 0 payment, advance, recovery
//   fine_metal   > 0  the karigar owes us fine metal (issued to him) / < 0 returned, in finished goods, scrap,
//                     approved loss, or commercial wastage owed to him
export const KARIGAR_ENTRY_TYPES = ['METAL_ISSUE', 'METAL_RETURN', 'LOSS_WRITEOFF', 'WASTAGE_CHARGE', 'LABOUR', 'PAYMENT', 'ADVANCE', 'RECOVERY', 'ADJUSTMENT'];

export default (sequelize, DataTypes) => {
  const KarigarLedgerEntry = sequelize.define('KarigarLedgerEntry', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: false },
    karigar_id: { type: DataTypes.INTEGER, allowNull: false },
    entry_type: { type: DataTypes.ENUM(...KARIGAR_ENTRY_TYPES), allowNull: false },
    money_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    fine_metal: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
    doc_type: { type: DataTypes.STRING(40), allowNull: true },
    doc_id: { type: DataTypes.INTEGER, allowNull: true },
    payment_mode: { type: DataTypes.STRING(20), allowNull: true },
    reason: { type: DataTypes.STRING, allowNull: true },
    entry_date: { type: DataTypes.DATEONLY, allowNull: false },
    idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'karigar_ledger_entries',
    updatedAt: false,
    indexes: [
      { name: 'uq_karigar_entries_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] },
      { name: 'ix_karigar_entries_karigar', fields: ['karigar_id'] },
    ],
    hooks: {
      beforeUpdate: () => { throw new Error('Karigar ledger entries are append-only. Post an adjustment instead.'); },
      beforeDestroy: () => { throw new Error('Karigar ledger entries are append-only. Post an adjustment instead.'); },
      beforeBulkUpdate: () => { throw new Error('Karigar ledger entries are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Karigar ledger entries are append-only.'); },
    },
  });
  return KarigarLedgerEntry;
};
