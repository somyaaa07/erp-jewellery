// models/journalEntry.js - one balanced posting. APPEND-ONLY: a posted entry is never edited or deleted; a mistake is
// corrected by a reversing entry (reverses_id) and a new correct entry.
export default (sequelize, DataTypes) => {
  const JournalEntry = sequelize.define('JournalEntry', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    branch_id: { type: DataTypes.INTEGER, allowNull: true },
    entry_number: { type: DataTypes.STRING(40), allowNull: false },
    entry_date: { type: DataTypes.DATEONLY, allowNull: false },
    source_type: { type: DataTypes.STRING(40), allowNull: false }, // PURCHASE, SALE, SALE_PAYMENT, MANUAL, ...
    source_id: { type: DataTypes.INTEGER, allowNull: true },
    memo: { type: DataTypes.STRING, allowNull: true },
    idempotency_key: { type: DataTypes.STRING(160), allowNull: false },
    reverses_id: { type: DataTypes.INTEGER, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
  }, {
    tableName: 'journal_entries',
    updatedAt: false,
    indexes: [
      { name: 'uq_journal_entries_number', unique: true, fields: ['tenant_id', 'entry_number'] },
      { name: 'uq_journal_entries_idem', unique: true, fields: ['tenant_id', 'idempotency_key'] },
      { name: 'ix_journal_entries_source', fields: ['tenant_id', 'source_type', 'source_id'] },
      { name: 'ix_journal_entries_date', fields: ['tenant_id', 'entry_date'] },
    ],
    hooks: {
      beforeUpdate: () => { throw new Error('Journal entries are append-only. Post a reversal instead.'); },
      beforeDestroy: () => { throw new Error('Journal entries are append-only. Post a reversal instead.'); },
      beforeBulkUpdate: () => { throw new Error('Journal entries are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Journal entries are append-only.'); },
    },
  });
  return JournalEntry;
};
