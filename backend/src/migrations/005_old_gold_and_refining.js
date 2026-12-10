// Migration 005: old-gold vouchers/items/credit uses and refining jobs/lines/receipts. Creates tables only.
export const name = '005_old_gold_and_refining';

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes: T } = Sequelize;
  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
  const id = { type: T.INTEGER, primaryKey: true, autoIncrement: true };
  const int = (n = false) => ({ type: T.INTEGER, allowNull: n });
  const str = (len, n = true) => ({ type: T.STRING(len), allowNull: n });
  const dec = (p, s, d = 0) => ({ type: T.DECIMAL(p, s), allowNull: false, defaultValue: d });
  const ts = { created_at: { type: T.DATE, allowNull: false }, updated_at: { type: T.DATE, allowNull: false } };
  const date = (n = false) => ({ type: T.DATEONLY, allowNull: n });
  const create = async (table, cols, indexes) => {
    if (tables.includes(table)) return;
    await qi.createTable(table, cols);
    for (const ix of indexes) await qi.addIndex(table, ix.fields, { name: ix.name, unique: !!ix.unique });
  };
  const METALS = T.ENUM('GOLD', 'SILVER', 'PLATINUM', 'OTHER');

  await create('old_gold_purchases', {
    id, tenant_id: int(), branch_id: int(), voucher_number: str(40, false), request_key: str(120), purchase_date: date(),
    kind: { type: T.ENUM('BUYBACK', 'EXCHANGE'), allowNull: false }, customer_id: int(true), customer_name: { type: T.STRING, allowNull: false }, customer_phone: str(255),
    total_gross_weight: dec(12, 3), total_assessed_weight: dec(12, 3), total_fine_weight: dec(12, 3),
    gross_valuation: dec(14, 2), agreed_deductions: dec(14, 2), final_amount: dec(14, 2),
    payment_mode: { type: T.ENUM('CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE'), allowNull: true }, paid_amount: dec(14, 2), credit_used: dec(14, 2),
    testing_remarks: str(255), id_document_type: str(40), id_document_ref: str(80),
    status: { type: T.ENUM('POSTED', 'CANCELLED'), allowNull: false, defaultValue: 'POSTED' }, cancel_reason: str(255), created_by: int(true), ...ts,
  }, [{ name: 'uq_old_gold_voucher', fields: ['tenant_id', 'voucher_number'], unique: true }, { name: 'uq_old_gold_request', fields: ['tenant_id', 'request_key'], unique: true }]);

  await create('old_gold_items', {
    id, tenant_id: int(), purchase_id: int(), description: { type: T.STRING, allowNull: false }, metal_type: { type: METALS, allowNull: false },
    gross_weight: dec(12, 3), deduction_weight: dec(12, 3), assessed_weight: dec(12, 3), tested_purity_percent: dec(5, 2), fine_weight: dec(12, 3),
    rate_basis: { type: T.ENUM('FINE_GRAM', 'ASSESSED_GRAM'), allowNull: false }, rate_per_gram: dec(12, 2), valuation: dec(14, 2), metal_lot_id: int(true), ...ts,
  }, [{ name: 'ix_old_gold_items_purchase', fields: ['purchase_id'] }]);

  await create('old_gold_credit_uses', {
    id, tenant_id: int(), purchase_id: int(), amount: dec(14, 2), reference_type: str(40), reference_id: int(true), note: str(255),
    idempotency_key: str(120, false), created_by: int(true), created_at: { type: T.DATE, allowNull: false },
  }, [{ name: 'uq_old_gold_credit_idem', fields: ['tenant_id', 'idempotency_key'], unique: true }]);

  await create('refining_jobs', {
    id, tenant_id: int(), branch_id: int(), job_number: str(40, false), refiner_name: { type: T.STRING, allowNull: false }, supplier_id: int(true), issue_date: date(),
    issued_gross: dec(12, 3), issued_fine: dec(12, 3), outstanding_fine: dec(12, 3), charges_total: dec(14, 2),
    status: { type: T.ENUM('ISSUED', 'PARTIAL', 'SHORTAGE_APPROVED', 'CLOSED'), allowNull: false, defaultValue: 'ISSUED' }, closure_note: str(255), notes: str(255), created_by: int(true), ...ts,
  }, [{ name: 'uq_refining_job_number', fields: ['tenant_id', 'job_number'], unique: true }]);

  await create('refining_job_lines', {
    id, tenant_id: int(), job_id: int(), lot_id: int(), purity_percent: dec(5, 2), gross_weight: dec(12, 3), fine_weight: dec(12, 3),
    outstanding_gross: dec(12, 3), outstanding_fine: dec(12, 3), ...ts,
  }, [{ name: 'ix_refining_lines_job', fields: ['job_id'] }]);

  await create('refining_receipts', {
    id, tenant_id: int(), branch_id: int(), job_id: int(), receipt_number: str(40, false), received_date: date(),
    refined_gross: dec(12, 3), refined_fine: dec(12, 3), refined_lot_id: int(true), scrap_gross: dec(12, 3), scrap_fine: dec(12, 3), scrap_lot_id: int(true),
    process_loss_fine: dec(12, 3), loss_reason: str(255), charges: dec(14, 2), outstanding_fine_after: dec(12, 3), created_by: int(true), ...ts,
  }, [{ name: 'uq_refining_receipt_number', fields: ['tenant_id', 'receipt_number'], unique: true }]);
}

export async function down() {
  throw new Error('Migration 005 is not reversible automatically: old-gold vouchers are financial/legal records. Restore from backup if required.');
}
