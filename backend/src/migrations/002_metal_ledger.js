// Migration 002: metal lots + append-only metal movement ledger, and back-fill of existing stock.
//
// Existing raw_materials rows (gram-based gold / silver / other) get a lot and an opening movement
// equal to their CURRENT quantity, so ledger balance == cached quantity from day one. Manufacturing
// orders that are still ISSUED / IN_PROGRESS against a raw material get an opening movement into the
// karigar's WITH_KARIGAR bucket (their weight was already deducted from raw_materials.quantity).
//
// Nothing is deleted or rewritten. Re-running is safe: tables/columns are only created when missing and
// every back-fill movement has a fixed idempotency key that is checked first.

export const name = '002_metal_ledger';

const STATES = ['AVAILABLE', 'RESERVED', 'WITH_KARIGAR', 'UNDER_REFINING', 'IN_TRANSIT', 'QUARANTINED', 'CONSUMED'];
const HOLDERS = ['SHOP', 'KARIGAR', 'REFINER', 'SUPPLIER', 'CUSTOMER'];

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes } = Sequelize;
  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));

  if (!tables.includes('metal_lots')) {
    await qi.createTable('metal_lots', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      lot_no: { type: DataTypes.STRING(40), allowNull: false },
      metal_type: { type: DataTypes.ENUM('GOLD', 'SILVER', 'PLATINUM', 'OTHER'), allowNull: false },
      material_class: { type: DataTypes.ENUM('BULLION', 'RAW', 'SCRAP', 'OLD_METAL', 'REFINED'), allowNull: false, defaultValue: 'RAW' },
      purity_code: { type: DataTypes.STRING(20), allowNull: true },
      purity_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
      cost_per_gram: { type: DataTypes.DECIMAL(14, 4), allowNull: false, defaultValue: 0 },
      source_type: { type: DataTypes.STRING(40), allowNull: true },
      source_id: { type: DataTypes.INTEGER, allowNull: true },
      remarks: { type: DataTypes.STRING, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await qi.addIndex('metal_lots', ['tenant_id', 'lot_no'], { unique: true, name: 'uq_metal_lots_tenant_lot_no' });
    await qi.addIndex('metal_lots', ['tenant_id', 'branch_id'], { name: 'ix_metal_lots_tenant_branch' });
  }

  if (!tables.includes('metal_movements')) {
    await qi.createTable('metal_movements', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      branch_id: { type: DataTypes.INTEGER, allowNull: false },
      lot_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'metal_lots', key: 'id' } },
      movement_type: { type: DataTypes.ENUM('OPENING', 'RECEIPT', 'ISSUE', 'RETURN', 'TRANSFER', 'STATE_CHANGE', 'ADJUSTMENT', 'CONSUMPTION', 'REVERSAL'), allowNull: false },
      gross_weight: { type: DataTypes.DECIMAL(14, 3), allowNull: false },
      fine_weight: { type: DataTypes.DECIMAL(14, 3), allowNull: true },
      cost_value: { type: DataTypes.DECIMAL(16, 2), allowNull: false, defaultValue: 0 },
      from_state: { type: DataTypes.ENUM(...STATES), allowNull: true },
      from_location_id: { type: DataTypes.INTEGER, allowNull: true },
      from_holder_type: { type: DataTypes.ENUM(...HOLDERS), allowNull: true },
      from_holder_ref: { type: DataTypes.STRING(120), allowNull: true },
      to_state: { type: DataTypes.ENUM(...STATES), allowNull: true },
      to_location_id: { type: DataTypes.INTEGER, allowNull: true },
      to_holder_type: { type: DataTypes.ENUM(...HOLDERS), allowNull: true },
      to_holder_ref: { type: DataTypes.STRING(120), allowNull: true },
      doc_type: { type: DataTypes.STRING(40), allowNull: true },
      doc_id: { type: DataTypes.INTEGER, allowNull: true },
      idempotency_key: { type: DataTypes.STRING(120), allowNull: false },
      reverses_id: { type: DataTypes.INTEGER, allowNull: true },
      reason: { type: DataTypes.STRING, allowNull: true },
      user_id: { type: DataTypes.INTEGER, allowNull: true },
      moved_at: { type: DataTypes.DATE, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
    await qi.addIndex('metal_movements', ['tenant_id', 'idempotency_key'], { unique: true, name: 'uq_metal_movements_idem' });
    await qi.addIndex('metal_movements', ['lot_id'], { name: 'ix_metal_movements_lot' });
    await qi.addIndex('metal_movements', ['tenant_id', 'doc_type', 'doc_id'], { name: 'ix_metal_movements_doc' });
  }

  const raw = await qi.describeTable('raw_materials');
  if (!raw.metal_lot_id) await qi.addColumn('raw_materials', 'metal_lot_id', { type: DataTypes.INTEGER, allowNull: true });

  // ---- back-fill ----------------------------------------------------------------------------
  const sq = qi.sequelize;
  const now = new Date();
  const [rawRows] = await sq.query(`SELECT * FROM raw_materials WHERE metal_lot_id IS NULL
    AND material_type IN ('GOLD','SILVER','OTHER') AND (unit = 'GRAM' OR unit IS NULL)`);

  for (const r of rawRows) {
    const [[purity]] = r.purity ? await sq.query(
      'SELECT fineness_percent FROM purity_masters WHERE tenant_id = ? AND metal_type = ? AND purity_code = ?',
      { replacements: [r.tenant_id, r.material_type, r.purity] },
    ) : [[undefined]];
    const percent = purity && purity.fineness_percent !== null ? purity.fineness_percent : null;

    await sq.query(
      `INSERT INTO metal_lots (tenant_id, branch_id, lot_no, metal_type, material_class, purity_code, purity_percent,
        cost_per_gram, source_type, source_id, remarks, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'RAW', ?, ?, 0, 'RAW_MATERIAL', ?, 'Opening balance from raw materials', ?, ?)`,
      { replacements: [r.tenant_id, r.branch_id, `LOT-OPEN-${r.id}`, r.material_type, r.purity, percent, r.id, now, now] },
    );
    const [[lot]] = await sq.query('SELECT id FROM metal_lots WHERE tenant_id = ? AND lot_no = ?', { replacements: [r.tenant_id, `LOT-OPEN-${r.id}`] });
    await sq.query('UPDATE raw_materials SET metal_lot_id = ? WHERE id = ?', { replacements: [lot.id, r.id] });

    const fine = (g) => (percent === null ? null : Math.floor((Math.round(Number(g) * 1000) * Math.round(Number(percent) * 100) + 5000) / 10000) / 1000);
    const post = async (key, type, grossWeight, toState, toLoc, holderType, holderRef, docType, docId, reason) => {
      const [[dup]] = await sq.query('SELECT id FROM metal_movements WHERE tenant_id = ? AND idempotency_key = ?', { replacements: [r.tenant_id, key] });
      if (dup) return;
      await sq.query(
        `INSERT INTO metal_movements (tenant_id, branch_id, lot_id, movement_type, gross_weight, fine_weight, cost_value,
          to_state, to_location_id, to_holder_type, to_holder_ref, doc_type, doc_id, idempotency_key, reason, moved_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        { replacements: [r.tenant_id, r.branch_id, lot.id, type, grossWeight, fine(grossWeight), toState, toLoc, holderType, holderRef, docType, docId, key, reason, now, now] },
      );
    };

    if (Number(r.quantity) > 0) {
      await post(`RAW:${r.id}:open`, 'OPENING', r.quantity, 'AVAILABLE', r.location_id, 'SHOP', null, 'RAW_MATERIAL', r.id, 'Opening balance');
    }
    const [orders] = await sq.query(
      "SELECT id, karigar_name, issued_weight FROM manufacturing_orders WHERE raw_material_id = ? AND status IN ('ISSUED','IN_PROGRESS')",
      { replacements: [r.id] },
    );
    for (const o of orders) {
      await post(`MO:${o.id}:issue`, 'OPENING', o.issued_weight, 'WITH_KARIGAR', null, 'KARIGAR', o.karigar_name, 'MANUFACTURING_ORDER', o.id, 'Opening balance: already issued to karigar');
    }
  }
}

export async function down() {
  throw new Error('Migration 002 is not reversible automatically: the ledger is financial history. Restore from backup if required.');
}
