// Migration 006: sales billing - GST split columns, settlement columns, tax rules, sale payments, customer advance
// account, estimates (+ lines + history), sale returns / credit notes.
// Existing sales keep working: every new column is nullable or defaulted, and existing rows are treated as
// TAX_INVOICE with no GST split (the shop has not configured a state yet). Nothing is rewritten or deleted.
export const name = '006_sales_billing';

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes: T } = Sequelize;
  const addCol = async (table, col, def) => { const d = await qi.describeTable(table); if (!d[col]) await qi.addColumn(table, col, def); };
  const dec = (p, s, d = 0) => ({ type: T.DECIMAL(p, s), allowNull: false, defaultValue: d });

  await addCol('branches', 'state_code', { type: T.STRING(2), allowNull: true });
  await addCol('customers', 'state_code', { type: T.STRING(2), allowNull: true });
  await addCol('product_masters', 'hsn_code', { type: T.STRING(10), allowNull: true });

  await addCol('sales', 'document_type', { type: T.ENUM('TAX_INVOICE', 'BILL_OF_SUPPLY'), allowNull: false, defaultValue: 'TAX_INVOICE' });
  await addCol('sales', 'tax_type', { type: T.ENUM('INTRA_STATE', 'INTER_STATE'), allowNull: true });
  for (const c of ['cgst_amount', 'sgst_amount', 'igst_amount']) await addCol('sales', c, { type: T.DECIMAL(14, 2), allowNull: true });
  await addCol('sales', 'place_of_supply', { type: T.STRING(2), allowNull: true });
  await addCol('sales', 'shop_gstin', { type: T.STRING(20), allowNull: true });
  await addCol('sales', 'customer_gstin', { type: T.STRING(20), allowNull: true });
  for (const c of ['paid_amount', 'advance_applied', 'exchange_applied', 'returned_amount']) await addCol('sales', c, dec(14, 2));
  await addCol('sales', 'estimate_id', { type: T.INTEGER, allowNull: true });
  await addCol('sales', 'cancel_reason', { type: T.STRING, allowNull: true });
  await addCol('sales', 'cancelled_at', { type: T.DATE, allowNull: true });

  await addCol('sale_items', 'quantity', { type: T.INTEGER, allowNull: false, defaultValue: 1 });
  await addCol('sale_items', 'gross_weight_removed', { type: T.DECIMAL(10, 3), allowNull: true });
  await addCol('sale_items', 'returned_quantity', { type: T.INTEGER, allowNull: false, defaultValue: 0 });

  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
  const id = { type: T.INTEGER, primaryKey: true, autoIncrement: true };
  const int = (n = false) => ({ type: T.INTEGER, allowNull: n });
  const str = (len, n = true) => ({ type: T.STRING(len), allowNull: n });
  const date = (n = false) => ({ type: T.DATEONLY, allowNull: n });
  const ts = { created_at: { type: T.DATE, allowNull: false }, updated_at: { type: T.DATE, allowNull: false } };
  const created = { created_at: { type: T.DATE, allowNull: false } };
  const MODES = T.ENUM('CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'CHEQUE');
  const create = async (table, cols, indexes) => {
    if (tables.includes(table)) return;
    await qi.createTable(table, cols);
    for (const ix of indexes) await qi.addIndex(table, ix.fields, { name: ix.name, unique: !!ix.unique });
  };

  await create('tax_rules', {
    id, tenant_id: int(), name: { type: T.STRING, allowNull: false }, metal_type: { type: T.ENUM('GOLD', 'SILVER', 'PLATINUM', 'OTHER'), allowNull: true },
    hsn_code: str(10), rate_percent: dec(5, 2), effective_from: date(), effective_to: date(true), is_active: { type: T.BOOLEAN, allowNull: false, defaultValue: true }, notes: str(255), ...ts,
  }, [{ name: 'ix_tax_rules_tenant', fields: ['tenant_id', 'effective_from'] }]);

  await create('sale_payments', {
    id, tenant_id: int(), branch_id: int(), sale_id: int(), customer_id: int(true), kind: { type: T.ENUM('RECEIPT', 'REFUND', 'REVERSAL'), allowNull: false },
    mode: { type: MODES, allowNull: false }, amount: dec(14, 2), reference: str(120), reason: str(255), paid_on: date(), reverses_id: int(true),
    idempotency_key: str(120, false), user_id: int(true), ...created,
  }, [{ name: 'uq_sale_payments_idem', fields: ['tenant_id', 'idempotency_key'], unique: true }, { name: 'ix_sale_payments_sale', fields: ['sale_id'] }]);

  await create('customer_advance_entries', {
    id, tenant_id: int(), branch_id: int(), customer_id: int(), entry_type: { type: T.ENUM('RECEIVED', 'APPLIED', 'REFUNDED', 'APPLIED_REVERSAL', 'RETURN_CREDIT'), allowNull: false },
    amount: dec(14, 2), mode: { type: MODES, allowNull: true }, sale_id: int(true), reference: str(120), note: str(255), entry_date: date(), idempotency_key: str(120, false), user_id: int(true), ...created,
  }, [{ name: 'uq_cust_advance_idem', fields: ['tenant_id', 'idempotency_key'], unique: true }, { name: 'ix_cust_advance_customer', fields: ['customer_id'] }]);

  await create('estimates', {
    id, tenant_id: int(), branch_id: int(), estimate_number: str(40, false), estimate_date: date(), valid_until: date(true), customer_id: int(true), customer_name: str(255),
    status: { type: T.ENUM('DRAFT', 'SENT', 'CONVERTED', 'CANCELLED'), allowNull: false, defaultValue: 'DRAFT' },
    subtotal_amount: dec(14, 2), discount_amount: dec(14, 2), gst_amount: dec(14, 2), total_amount: dec(14, 2), notes: { type: T.TEXT, allowNull: true },
    converted_sale_id: int(true), created_by: int(true), ...ts,
  }, [{ name: 'uq_estimates_number', fields: ['tenant_id', 'estimate_number'], unique: true }]);

  await create('estimate_items', {
    id, tenant_id: int(), estimate_id: int(), item_id: int(), source: { type: T.ENUM('TRAY', 'WHOLESALE'), allowNull: false, defaultValue: 'TRAY' },
    quantity: { type: T.INTEGER, allowNull: false, defaultValue: 1 }, weight_removed: { type: T.DECIMAL(10, 3), allowNull: true }, description: str(255),
    quoted_gold_rate: { type: T.DECIMAL(10, 2), allowNull: true }, quoted_net_weight: { type: T.DECIMAL(10, 3), allowNull: true }, quoted_gold_value: { type: T.DECIMAL(12, 2), allowNull: true },
    quoted_making: { type: T.DECIMAL(12, 2), allowNull: true }, quoted_wastage: { type: T.DECIMAL(12, 2), allowNull: true }, quoted_stone: { type: T.DECIMAL(12, 2), allowNull: true },
    quoted_gst: { type: T.DECIMAL(12, 2), allowNull: true }, quoted_total: dec(12, 2), ...ts,
  }, [{ name: 'ix_estimate_items_est', fields: ['estimate_id'] }]);

  await create('estimate_events', {
    id, tenant_id: int(), estimate_id: int(), event: str(30, false), note: str(255), data: { type: T.JSON, allowNull: true }, user_id: int(true), ...created,
  }, [{ name: 'ix_estimate_events_est', fields: ['estimate_id'] }]);

  await create('sale_returns', {
    id, tenant_id: int(), branch_id: int(), sale_id: int(), credit_note_number: str(40, false), kind: { type: T.ENUM('RETURN', 'CANCELLATION'), allowNull: false, defaultValue: 'RETURN' },
    credit_amount: dec(14, 2), gst_amount: dec(14, 2), cgst_amount: { type: T.DECIMAL(14, 2), allowNull: true }, sgst_amount: { type: T.DECIMAL(14, 2), allowNull: true }, igst_amount: { type: T.DECIMAL(14, 2), allowNull: true },
    reason: str(255, false), request_key: str(120), created_by: int(true), ...ts,
  }, [{ name: 'uq_sale_returns_number', fields: ['tenant_id', 'credit_note_number'], unique: true }, { name: 'uq_sale_returns_request', fields: ['tenant_id', 'request_key'], unique: true }]);

  await create('sale_return_items', {
    id, tenant_id: int(), return_id: int(), sale_item_id: int(), item_id: int(), quantity: int(), gross_weight: { type: T.DECIMAL(10, 3), allowNull: true }, net_weight: { type: T.DECIMAL(10, 3), allowNull: true },
    credit_amount: dec(12, 2), gst_amount: dec(12, 2), ...ts,
  }, [{ name: 'ix_sale_return_items_return', fields: ['return_id'] }]);

  // Back-fill: sale lines created before this migration sold the whole line (1 unit) - returned_quantity stays 0.
}

export async function down() {
  throw new Error('Migration 006 is not reversible automatically: sales, payments and credit notes are financial records. Restore from backup if required.');
}
