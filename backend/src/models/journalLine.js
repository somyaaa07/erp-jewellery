// models/journalLine.js - one debit OR credit line of a journal entry, optionally tagged with the party (sub-ledger).
export default (sequelize, DataTypes) => {
  const JournalLine = sequelize.define('JournalLine', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    tenant_id: { type: DataTypes.INTEGER, allowNull: false },
    entry_id: { type: DataTypes.INTEGER, allowNull: false },
    account_id: { type: DataTypes.INTEGER, allowNull: false },
    debit: { type: DataTypes.DECIMAL(16, 2), allowNull: false, defaultValue: 0 },
    credit: { type: DataTypes.DECIMAL(16, 2), allowNull: false, defaultValue: 0 },
    party_type: { type: DataTypes.ENUM('CUSTOMER', 'SUPPLIER', 'KARIGAR'), allowNull: true },
    party_id: { type: DataTypes.INTEGER, allowNull: true },
    narration: { type: DataTypes.STRING, allowNull: true },
  }, {
    tableName: 'journal_lines',
    updatedAt: false,
    indexes: [
      { name: 'ix_journal_lines_entry', fields: ['entry_id'] },
      { name: 'ix_journal_lines_account', fields: ['tenant_id', 'account_id'] },
      { name: 'ix_journal_lines_party', fields: ['tenant_id', 'party_type', 'party_id'] },
    ],
    hooks: {
      beforeUpdate: () => { throw new Error('Journal lines are append-only.'); },
      beforeDestroy: () => { throw new Error('Journal lines are append-only.'); },
      beforeBulkUpdate: () => { throw new Error('Journal lines are append-only.'); },
      beforeBulkDestroy: () => { throw new Error('Journal lines are append-only.'); },
    },
  });
  return JournalLine;
};
