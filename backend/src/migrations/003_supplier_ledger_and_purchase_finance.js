// Migration 003: supplier code/types/terms, append-only supplier ledger, purchase payment + metal-lot
// link, purchase returns. Back-fills one PURCHASE ledger entry per already-verified purchase so the
// derived balance (opening + sum of entries) equals the balance the old cached ledger holds.
// Nothing is deleted; re-running is safe.
export const name = '003_supplier_ledger_and_purchase_finance';

const TYPES = ['PURCHASE', 'PAYMENT', 'ADVANCE', 'PURCHASE_RETURN', 'DEBIT_NOTE', 'CREDIT_NOTE', 'REVERSAL'];
const MODES = ['CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'];

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes } = Sequelize;
  const sq = qi.sequelize;
  const addCol = async (table, col, def) => {
    const d = await qi.describeTable(table);
    if (!d[col]) await qi.addColumn(table, col, def);
  };

  await addCol('suppliers', 'code', { type: DataTypes.STRING(30), allowNull: true });
  await addCol('suppliers', 'business_name', { type: DataTypes.STRING, allowNull: true });
  await addCol('suppliers', 'supplier_types', { type: DataTypes.JSON, allowNull: true });
  await addCol('suppliers', 'payment_terms', { type: DataTypes.STRING, allowNull: true });
  await addCol('suppliers', 'notes', { type: DataTypes.TEXT, allowNull: true });
  await addCol('suppliers', 'opening_metal_balance_fine', { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 });
  // Legacy suppliers get a stable code from their id (ids are unique, so codes are too).
  // NB: string concatenation differs per database ('||' is logical OR in MySQL), so branch on dialect.
  await sq.query(sq.getDialect() === 'mysql' || sq.getDialect() === 'mariadb'
    ? "UPDATE suppliers SET code = CONCAT('SUP-', LPAD(id, 6, '0')) WHERE code IS NULL"
    : "UPDATE suppliers SET code = 'SUP-' || substr('000000' || id, -6, 6) WHERE code IS NULL");
  const idx = await qi.showIndex('suppliers');
  if (!idx.some((i) => i.name === 'uq_suppliers_tenant_code')) {
    await qi.addIndex('suppliers', ['tenant_id', 'code'], { unique: true, name: 'uq_suppliers_tenant_code' });
  }

  await addCol('purchases', 'supplier_invoice_number', { type: DataTypes.STRING(60), allowNull: true });
  await addCol('purchases', 'invoice_date', { type: DataTypes.DATEONLY, allowNull: true });
  await addCol('purchases', 'purchase_kind', { type: DataTypes.ENUM('RAW_METAL', 'READY_JEWELLERY'), allowNull: false, defaultValue: 'RAW_METAL' });
  await addCol('purchases', 'paid_amount', { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 });
  await addCol('purchases', 'payment_status', { type: DataTypes.ENUM('UNPAID', 'PARTIAL', 'PAID'), allowNull: false, defaultValue: 'UNPAID' });
  await addCol('purchases', 'metal_lot_id', { type: DataTypes.INTEGER, allowNull: true });

  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
  if (!tables.includes('supplier_ledger_entries')) {
    await qi.createTable('supplier_ledger_entries', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      supplier_id: { type: DataTypes.INTEGER, allowNull: false },
      entry_type: { type: DataTypes.ENUM(...TYPES), allowNull: false },
      money_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
      fine_metal: { type: DataTypes.DECIMAL(12, 3), allowNull: false, defaultValue: 0 },
      doc_type: { type: DataTypes.STRING(40), allowNull: true },
      doc_id: { type: DataTypes.INTEGER, allowNull: true },
      payment_mode: { type: DataTypes.ENUM(...MODES), allowNull: true },
      reference: { type: DataTypes.STRING(120), allowNull: true },
      reason: { type: DataTypes.STRING, allowNull: true },
      entry_date: { type: DataTypes.DATEONLY, allowNull: false },
      idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
      reverses_id: { type: DataTypes.INTEGER, allowNull: true },
      user_id: { type: DataTypes.INTEGER, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
    await qi.addIndex('supplier_ledger_entries', ['tenant_id', 'idempotency_key'], { unique: true, name: 'uq_supplier_entries_idem' });
    await qi.addIndex('supplier_ledger_entries', ['supplier_id'], { name: 'ix_supplier_entries_supplier' });
    await qi.addIndex('supplier_ledger_entries', ['tenant_id', 'doc_type', 'doc_id'], { name: 'ix_supplier_entries_doc' });
  }
  if (!tables.includes('purchase_returns')) {
    await qi.createTable('purchase_returns', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      purchase_id: { type: DataTypes.INTEGER, allowNull: false },
      supplier_id: { type: DataTypes.INTEGER, allowNull: false },
      return_number: { type: DataTypes.STRING(40), allowNull: false },
      gross_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: false },
      fine_weight: { type: DataTypes.DECIMAL(10, 3), allowNull: true },
      credit_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
      reason: { type: DataTypes.STRING, allowNull: false },
      metal_movement_id: { type: DataTypes.INTEGER, allowNull: true },
      created_by: { type: DataTypes.INTEGER, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await qi.addIndex('purchase_returns', ['tenant_id', 'return_number'], { unique: true, name: 'uq_purchase_returns_number' });
    await qi.addIndex('purchase_returns', ['purchase_id'], { name: 'ix_purchase_returns_purchase' });
  }

  // Back-fill: every verified purchase was already added to the cached supplier ledger.
  const now = new Date();
  const [verified] = await sq.query("SELECT id, tenant_id, branch_id, supplier_id, purchase_date, total_amount, pure_weight_24k_equivalent FROM purchases WHERE verification_status = 'VERIFIED'");
  for (const p of verified) {
    const key = `PUR:${p.id}`;
    const [[dup]] = await sq.query('SELECT id FROM supplier_ledger_entries WHERE tenant_id = ? AND idempotency_key = ?', { replacements: [p.tenant_id, key] });
    if (dup) continue;
    await sq.query(
      `INSERT INTO supplier_ledger_entries (tenant_id, branch_id, supplier_id, entry_type, money_amount, fine_metal, doc_type, doc_id,
        reason, entry_date, idempotency_key, created_at) VALUES (?, ?, ?, 'PURCHASE', ?, ?, 'PURCHASE', ?, 'Back-filled from existing ledger', ?, ?, ?)`,
      { replacements: [p.tenant_id, p.branch_id, p.supplier_id, p.total_amount || 0, p.pure_weight_24k_equivalent || 0, p.id, p.purchase_date, key, now] },
    );
  }
}

export async function down() {
  throw new Error('Migration 003 is not reversible automatically: the supplier ledger is financial history. Restore from backup if required.');
}
