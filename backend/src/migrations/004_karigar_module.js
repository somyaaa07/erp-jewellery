// Migration 004: karigar master, append-only karigar ledger, issue challans, receipts, piece issues.
// Only creates tables (if missing). Existing manufacturing_orders keep working unchanged.
export const name = '004_karigar_module';

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes: T } = Sequelize;
  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
  const id = { type: T.INTEGER, primaryKey: true, autoIncrement: true };
  const int = (n = false) => ({ type: T.INTEGER, allowNull: n });
  const str = (len, n = true) => ({ type: T.STRING(len), allowNull: n });
  const dec = (p, s, d = 0) => ({ type: T.DECIMAL(p, s), allowNull: false, defaultValue: d });
  const ts = { created_at: { type: T.DATE, allowNull: false }, updated_at: { type: T.DATE, allowNull: false } };
  const create = async (table, cols, indexes) => {
    if (tables.includes(table)) return;
    await qi.createTable(table, cols);
    for (const ix of indexes) await qi.addIndex(table, ix.fields, { name: ix.name, unique: !!ix.unique });
  };

  await create('karigars', {
    id, tenant_id: int(), branch_id: int(), code: str(30, false), name: { type: T.STRING, allowNull: false },
    phone: str(255), email: str(255), address: str(255), specialization: str(255),
    labour_rate: dec(12, 2), labour_rate_type: { type: T.ENUM('PER_GRAM', 'PER_PIECE', 'FIXED'), allowNull: false, defaultValue: 'PER_GRAM' },
    wastage_percent: dec(5, 2), max_loss_percent: dec(5, 2), payment_terms: str(255),
    opening_balance: dec(14, 2), opening_metal_balance_fine: dec(12, 3),
    is_active: { type: T.BOOLEAN, allowNull: false, defaultValue: true }, notes: { type: T.TEXT, allowNull: true }, ...ts,
  }, [{ name: 'uq_karigars_tenant_code', fields: ['tenant_id', 'code'], unique: true }]);

  await create('karigar_ledger_entries', {
    id, tenant_id: int(), branch_id: int(), karigar_id: int(),
    entry_type: { type: T.ENUM('METAL_ISSUE', 'METAL_RETURN', 'LOSS_WRITEOFF', 'WASTAGE_CHARGE', 'LABOUR', 'PAYMENT', 'ADVANCE', 'RECOVERY', 'ADJUSTMENT'), allowNull: false },
    money_amount: dec(14, 2), fine_metal: dec(12, 3), doc_type: str(40), doc_id: int(true), payment_mode: str(20), reason: str(255),
    entry_date: { type: T.DATEONLY, allowNull: false }, idempotency_key: str(120, false), user_id: int(true),
    created_at: { type: T.DATE, allowNull: false },
  }, [{ name: 'uq_karigar_entries_idem', fields: ['tenant_id', 'idempotency_key'], unique: true }, { name: 'ix_karigar_entries_karigar', fields: ['karigar_id'] }]);

  await create('karigar_issues', {
    id, tenant_id: int(), branch_id: int(), karigar_id: int(), challan_number: str(40, false), issue_date: { type: T.DATEONLY, allowNull: false },
    metal_lot_id: int(), purity_percent: dec(5, 2), gross_weight: dec(12, 3), fine_weight: dec(12, 3),
    expected_designs: str(255), expected_pieces: int(true), expected_return_date: { type: T.DATEONLY, allowNull: true },
    agreed_labour_rate: dec(12, 2), agreed_labour_type: { type: T.ENUM('PER_GRAM', 'PER_PIECE', 'FIXED'), allowNull: false, defaultValue: 'PER_GRAM' },
    agreed_wastage_percent: dec(5, 2), outstanding_fine: dec(12, 3), outstanding_gross: dec(12, 3),
    status: { type: T.ENUM('OPEN', 'PARTIAL', 'SHORTAGE_APPROVED', 'CLOSED'), allowNull: false, defaultValue: 'OPEN' },
    closure_note: str(255), notes: str(255), created_by: int(true), ...ts,
  }, [{ name: 'uq_karigar_issues_number', fields: ['tenant_id', 'challan_number'], unique: true }, { name: 'ix_karigar_issues_karigar', fields: ['karigar_id'] }]);

  await create('karigar_receipts', {
    id, tenant_id: int(), branch_id: int(), issue_id: int(), karigar_id: int(), receipt_number: str(40, false), received_date: { type: T.DATEONLY, allowNull: false },
    pieces: { type: T.JSON, allowNull: true }, finished_gross: dec(12, 3), finished_net: dec(12, 3), finished_fine: dec(12, 3),
    scrap_gross: dec(12, 3), scrap_fine: dec(12, 3), scrap_lot_id: int(true), alloy_added_gross: dec(12, 3),
    approved_loss_fine: dec(12, 3), loss_reason: str(255), loss_approved_by: int(true), commercial_wastage_fine: dec(12, 3), labour_amount: dec(14, 2),
    quality_result: { type: T.ENUM('PASSED', 'REWORK', 'REJECTED'), allowNull: false, defaultValue: 'PASSED' },
    outstanding_fine_after: dec(12, 3), notes: str(255), created_by: int(true), ...ts,
  }, [{ name: 'uq_karigar_receipts_number', fields: ['tenant_id', 'receipt_number'], unique: true }, { name: 'ix_karigar_receipts_issue', fields: ['issue_id'] }]);

  await create('karigar_piece_issues', {
    id, tenant_id: int(), branch_id: int(), karigar_id: int(), item_id: int(), challan_number: str(40, false),
    purpose: { type: T.ENUM('REPAIR', 'POLISHING', 'RESIZING', 'STONE_SETTING', 'FINISHING', 'REWORK'), allowNull: false },
    issue_date: { type: T.DATEONLY, allowNull: false }, expected_return_date: { type: T.DATEONLY, allowNull: true },
    weight_out: { type: T.DECIMAL(12, 3), allowNull: true }, condition_out: str(255),
    status: { type: T.ENUM('OPEN', 'RETURNED'), allowNull: false, defaultValue: 'OPEN' },
    returned_on: { type: T.DATEONLY, allowNull: true }, weight_in: { type: T.DECIMAL(12, 3), allowNull: true }, condition_in: str(255),
    labour_amount: dec(14, 2), created_by: int(true), ...ts,
  }, [{ name: 'uq_karigar_piece_issues_number', fields: ['tenant_id', 'challan_number'], unique: true }, { name: 'ix_karigar_piece_issues_item', fields: ['item_id'] }]);
}

export async function down() {
  throw new Error('Migration 004 is not reversible automatically: karigar accounts are financial history. Restore from backup if required.');
}
