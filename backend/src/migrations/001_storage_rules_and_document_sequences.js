// Migration 001
//   - locations:      notes, storage_mode, category_id            (Boxes/locations: notes + category rules)
//   - display_trays:  storage_mode                                (Trays: category rules)
//   - document_sequences table                                    (collision-free document numbers)
//
// Safe to run on a database that already has data, and safe to run twice:
//   - every column is only added when it is missing,
//   - nothing is dropped, renamed or rewritten except the tray storage_mode back-fill below,
//   - existing locations become UNIVERSAL, i.e. they keep behaving exactly as before.
//
// Tray back-fill: a tray that already had a category is made CATEGORY_SPECIFIC ONLY when every
// piece currently on it belongs to that category. A tray that holds mixed categories stays
// UNIVERSAL (its category stays as a label), so this migration can never make existing stock invalid.

export const name = '001_storage_rules_and_document_sequences';

const hasColumn = async (qi, table, column) => {
  const desc = await qi.describeTable(table);
  return Boolean(desc[column]);
};

export async function up({ queryInterface: qi, Sequelize }) {
  const { DataTypes } = Sequelize;

  if (!(await hasColumn(qi, 'locations', 'notes'))) {
    await qi.addColumn('locations', 'notes', { type: DataTypes.TEXT, allowNull: true });
  }
  if (!(await hasColumn(qi, 'locations', 'storage_mode'))) {
    await qi.addColumn('locations', 'storage_mode', {
      type: DataTypes.ENUM('UNIVERSAL', 'CATEGORY_SPECIFIC'), allowNull: false, defaultValue: 'UNIVERSAL',
    });
  }
  if (!(await hasColumn(qi, 'locations', 'category_id'))) {
    await qi.addColumn('locations', 'category_id', {
      type: DataTypes.INTEGER, allowNull: true,
      references: { model: 'categories', key: 'id' }, onDelete: 'NO ACTION', onUpdate: 'CASCADE',
    });
  }

  if (!(await hasColumn(qi, 'display_trays', 'storage_mode'))) {
    await qi.addColumn('display_trays', 'storage_mode', {
      type: DataTypes.ENUM('UNIVERSAL', 'CATEGORY_SPECIFIC'), allowNull: false, defaultValue: 'UNIVERSAL',
    });
    // Back-fill (see header). Portable SQL: works on MySQL and SQLite.
    await qi.sequelize.query(`
      UPDATE display_trays SET storage_mode = 'CATEGORY_SPECIFIC'
      WHERE category_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM display_tray_items i
          WHERE i.tray_id = display_trays.id AND i.status = 'ON_DISPLAY' AND i.category_id <> display_trays.category_id
        )`);
  }

  const tables = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
  if (!tables.includes('document_sequences')) {
    await qi.createTable('document_sequences', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      tenant_id: { type: DataTypes.INTEGER, allowNull: false },
      doc_type: { type: DataTypes.STRING(40), allowNull: false },
      last_number: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await qi.addIndex('document_sequences', ['tenant_id', 'doc_type'], { unique: true, name: 'uq_document_sequences_tenant_type' });
  }
}

// Down is deliberately non-destructive: dropping columns would delete notes/rules users typed in.
export async function down() {
  throw new Error('Migration 001 is not reversible automatically (it would delete user data). Restore from backup if required.');
}
