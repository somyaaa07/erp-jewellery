// Migration 007: double-entry accounting (accounts, journal entries/lines, settings) + POS request idempotency.
// Creates tables / a nullable column only. NOTHING is back-posted: transactions that happened before the books were switched
// on are not in the journal - enter opening balances with a manual journal dated at the go-live day.
export const name = '007_accounting';

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes: T } = Sequelize;
  const d = await qi.describeTable('sales');
  if (!d.request_key) await qi.addColumn('sales', 'request_key', { type: T.STRING(120), allowNull: true });
  const sIdx = await qi.showIndex('sales');
  if (!sIdx.some((i) => i.name === 'uq_sales_request')) await qi.addIndex('sales', ['tenant_id', 'request_key'], { unique: true, name: 'uq_sales_request' });

  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
  const id = { type: T.INTEGER, primaryKey: true, autoIncrement: true };
  const int = (n = false) => ({ type: T.INTEGER, allowNull: n });
  const str = (len, n = true) => ({ type: T.STRING(len), allowNull: n });
  const dec = (d0 = 0) => ({ type: T.DECIMAL(16, 2), allowNull: false, defaultValue: d0 });
  const ts = { created_at: { type: T.DATE, allowNull: false }, updated_at: { type: T.DATE, allowNull: false } };
  const created = { created_at: { type: T.DATE, allowNull: false } };
  const create = async (table, cols, indexes) => {
    if (tables.includes(table)) return;
    await qi.createTable(table, cols);
    for (const ix of indexes) await qi.addIndex(table, ix.fields, { name: ix.name, unique: !!ix.unique });
  };
  await create('accounts', {
    id, tenant_id: int(), code: str(20, false), name: { type: T.STRING, allowNull: false }, type: { type: T.ENUM('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'), allowNull: false },
    debit_normal: { type: T.BOOLEAN, allowNull: false }, system_key: str(40), is_active: { type: T.BOOLEAN, allowNull: false, defaultValue: true }, ...ts,
  }, [{ name: 'uq_accounts_tenant_code', fields: ['tenant_id', 'code'], unique: true }, { name: 'uq_accounts_tenant_key', fields: ['tenant_id', 'system_key'], unique: true }]);
  await create('journal_entries', {
    id, tenant_id: int(), branch_id: int(true), entry_number: str(40, false), entry_date: { type: T.DATEONLY, allowNull: false }, source_type: str(40, false), source_id: int(true),
    memo: str(255), idempotency_key: str(160, false), reverses_id: int(true), created_by: int(true), ...created,
  }, [{ name: 'uq_journal_entries_number', fields: ['tenant_id', 'entry_number'], unique: true }, { name: 'uq_journal_entries_idem', fields: ['tenant_id', 'idempotency_key'], unique: true },
    { name: 'ix_journal_entries_source', fields: ['tenant_id', 'source_type', 'source_id'] }, { name: 'ix_journal_entries_date', fields: ['tenant_id', 'entry_date'] }]);
  await create('journal_lines', {
    id, tenant_id: int(), entry_id: int(), account_id: int(), debit: dec(), credit: dec(), party_type: { type: T.ENUM('CUSTOMER', 'SUPPLIER', 'KARIGAR'), allowNull: true }, party_id: int(true), narration: str(255), ...created,
  }, [{ name: 'ix_journal_lines_entry', fields: ['entry_id'] }, { name: 'ix_journal_lines_account', fields: ['tenant_id', 'account_id'] }, { name: 'ix_journal_lines_party', fields: ['tenant_id', 'party_type', 'party_id'] }]);
  await create('accounting_settings', {
    id, tenant_id: int(), claim_input_gst: { type: T.BOOLEAN, allowNull: false, defaultValue: false }, lock_date: { type: T.DATEONLY, allowNull: true }, ...ts,
  }, [{ name: 'uq_accounting_settings_tenant', fields: ['tenant_id'], unique: true }]);
}

export async function down() {
  throw new Error('Migration 007 is not reversible automatically: the journal is the financial record. Restore from backup if required.');
}
