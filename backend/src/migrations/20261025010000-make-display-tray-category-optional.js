/**
 * Migration: Make display_trays.category_id nullable
 * File: backend/src/migrations/20261025010000-make-display-tray-category-optional.js
 *
 * Target Environment: Node.js (ESM), Sequelize v6, MySQL 5.7 / 8.0 (InnoDB)
 *
 * Concurrency Warning:
 * MySQL DDL triggers an implicit COMMIT. Information schema reads do not hold
 * exclusive locks across statements. This migration MUST be executed within an
 * exclusive maintenance window with all application traffic halted.
 */

const ALLOWED_REFERENTIAL_ACTIONS = new Set(['CASCADE', 'SET NULL', 'NO ACTION', 'RESTRICT']);
const INTEGER_TYPE_FAMILY = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint']);

function quoteIdentifier(identifier) {
  if (typeof identifier !== 'string' || identifier.trim().length === 0) {
    throw new Error('InvalidIdentifierError: Identifier must be a non-empty string.');
  }
  const trimmed = identifier.trim();
  if (trimmed.length > 64) {
    throw new Error(`InvalidIdentifierError: Identifier "${trimmed}" exceeds MySQL 64-character limit (${trimmed.length} chars).`);
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('InvalidIdentifierError: Identifier contains illegal control characters.');
  }
  return `\`${trimmed.replace(/`/g, '``')}\``;
}

function normalizeIntegerBaseType(columnType) {
  const match = (columnType || '').toLowerCase().match(/^(tinyint|smallint|mediumint|int|integer|bigint)/);
  if (!match) return null;
  const base = match[1];
  return base === 'integer' ? 'int' : base;
}

function getEffectiveSignedness(columnType) {
  const lower = (columnType || '').toLowerCase();
  if (lower.includes('zerofill') || lower.includes('unsigned')) {
    return 'unsigned';
  }
  return 'signed';
}

function validateIntegerTypeCompatibility(trayCol, catCol) {
  const trayBase = normalizeIntegerBaseType(trayCol.COLUMN_TYPE);
  const catBase = normalizeIntegerBaseType(catCol.COLUMN_TYPE);

  if (!trayBase || !INTEGER_TYPE_FAMILY.has(trayBase)) {
    throw new Error(`display_trays.category_id is non-integer type: "${trayCol.COLUMN_TYPE}".`);
  }
  if (!catBase || !INTEGER_TYPE_FAMILY.has(catBase)) {
    throw new Error(`categories.id is non-integer type: "${catCol.COLUMN_TYPE}".`);
  }
  if (trayBase !== catBase) {
    throw new Error(`Integer family mismatch: display_trays.category_id (${trayBase}) vs categories.id (${catBase}).`);
  }

  const traySigned = getEffectiveSignedness(trayCol.COLUMN_TYPE);
  const catSigned = getEffectiveSignedness(catCol.COLUMN_TYPE);

  if (traySigned !== catSigned) {
    throw new Error(`Signedness mismatch: display_trays.category_id (${traySigned}) vs categories.id (${catSigned}).`);
  }
}

async function validateTargetColumnUniqueness(queryInterface, currentDb) {
  const [rows] = await queryInterface.sequelize.query(
    `SELECT tc.CONSTRAINT_NAME, tc.CONSTRAINT_TYPE, COUNT(kcu.COLUMN_NAME) AS col_count,
            MAX(CASE WHEN LOWER(kcu.COLUMN_NAME) = 'id' THEN 1 ELSE 0 END) AS has_id
     FROM information_schema.TABLE_CONSTRAINTS tc
     JOIN information_schema.KEY_COLUMN_USAGE kcu
       ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
      AND tc.TABLE_SCHEMA = kcu.TABLE_SCHEMA
      AND tc.TABLE_NAME = kcu.TABLE_NAME
     WHERE tc.TABLE_SCHEMA = :db
       AND tc.TABLE_NAME = 'categories'
       AND tc.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'UNIQUE')
     GROUP BY tc.CONSTRAINT_NAME, tc.CONSTRAINT_TYPE
     HAVING col_count = 1 AND has_id = 1;`,
    { replacements: { db: currentDb } }
  );

  if (!rows || rows.length === 0) {
    throw new Error('Target column categories.id lacks an independent single-column PRIMARY KEY or UNIQUE constraint.');
  }

  return new Set(rows.map(r => r.CONSTRAINT_NAME));
}

async function getForeignKeyDetails(queryInterface, currentDb, validTargetUniqueKeys) {
  // Query 1: TABLE_CONSTRAINTS (TC)
  const [tcRows] = await queryInterface.sequelize.query(
    `SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE, TABLE_SCHEMA, TABLE_NAME
     FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = :db
       AND TABLE_NAME = 'display_trays'
       AND CONSTRAINT_TYPE = 'FOREIGN KEY';`,
    { replacements: { db: currentDb } }
  );

  // Query 2: KEY_COLUMN_USAGE (KCU)
  const [kcuRows] = await queryInterface.sequelize.query(
    `SELECT CONSTRAINT_NAME, COLUMN_NAME, ORDINAL_POSITION,
            POSITION_IN_UNIQUE_CONSTRAINT, TABLE_SCHEMA, TABLE_NAME,
            REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = :db
       AND TABLE_NAME = 'display_trays'
       AND REFERENCED_TABLE_NAME IS NOT NULL;`,
    { replacements: { db: currentDb } }
  );

  // Query 3: REFERENTIAL_CONSTRAINTS (RC)
  const [rcRows] = await queryInterface.sequelize.query(
    `SELECT CONSTRAINT_NAME, CONSTRAINT_SCHEMA, TABLE_NAME,
            REFERENCED_TABLE_NAME, UNIQUE_CONSTRAINT_SCHEMA, UNIQUE_CONSTRAINT_NAME,
            MATCH_OPTION, UPDATE_RULE, DELETE_RULE
     FROM information_schema.REFERENTIAL_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = :db
       AND TABLE_NAME = 'display_trays';`,
    { replacements: { db: currentDb } }
  );

  const tcNames = new Set(tcRows.map(r => r.CONSTRAINT_NAME));
  const rcMap = new Map(rcRows.map(r => [r.CONSTRAINT_NAME, r]));
  const kcuByConstraint = new Map();

  for (const row of kcuRows) {
    if (!kcuByConstraint.has(row.CONSTRAINT_NAME)) {
      kcuByConstraint.set(row.CONSTRAINT_NAME, []);
    }
    kcuByConstraint.get(row.CONSTRAINT_NAME).push(row);
  }

  // Bidirectional Check: TC vs KCU
  for (const name of tcNames) {
    if (!kcuByConstraint.has(name)) {
      throw new Error(`IncompleteForeignKeyMetadataError: Foreign key "${name}" exists in TABLE_CONSTRAINTS but lacks column usage in KEY_COLUMN_USAGE.`);
    }
  }
  for (const name of kcuByConstraint.keys()) {
    if (!tcNames.has(name)) {
      throw new Error(`IncompleteForeignKeyMetadataError: Foreign key "${name}" exists in KEY_COLUMN_USAGE but is missing in TABLE_CONSTRAINTS.`);
    }
  }

  // Bidirectional Check: TC/KCU vs RC
  for (const name of tcNames) {
    if (!rcMap.has(name)) {
      throw new Error(`IncompleteForeignKeyMetadataError: Foreign key "${name}" exists in TABLE_CONSTRAINTS/KEY_COLUMN_USAGE but lacks definition in REFERENTIAL_CONSTRAINTS.`);
    }
  }
  for (const name of rcMap.keys()) {
    if (!tcNames.has(name)) {
      throw new Error(`IncompleteForeignKeyMetadataError: Foreign key "${name}" exists in REFERENTIAL_CONSTRAINTS but is missing in TABLE_CONSTRAINTS/KEY_COLUMN_USAGE.`);
    }
  }

  // Complete mapping reconciliation for constraints involving category_id
  const matchingConstraints = [];

  for (const [name, rows] of kcuByConstraint.entries()) {
    const rc = rcMap.get(name);
    const hasCategoryId = rows.some(r => (r.COLUMN_NAME || '').toLowerCase() === 'category_id');
    if (!hasCategoryId) continue;

    if (rows.length !== 1) {
      throw new Error(`CompositeForeignKeyError: Foreign key "${name}" spans ${rows.length} columns on display_trays, including category_id. Composite FKs are not supported.`);
    }

    const mapping = rows[0];

    // Source validation
    if ((mapping.TABLE_SCHEMA || '').toLowerCase() !== currentDb.toLowerCase()) {
      throw new Error(`Invalid source schema on "${name}": "${mapping.TABLE_SCHEMA}" vs active "${currentDb}".`);
    }
    if ((mapping.TABLE_NAME || '').toLowerCase() !== 'display_trays') {
      throw new Error(`Invalid source table on "${name}": "${mapping.TABLE_NAME}" vs "display_trays".`);
    }
    if ((mapping.COLUMN_NAME || '').toLowerCase() !== 'category_id' || Number(mapping.ORDINAL_POSITION) !== 1) {
      throw new Error(`Invalid mapping: Foreign key "${name}" does not map category_id at ordinal 1.`);
    }
    if (Number(mapping.POSITION_IN_UNIQUE_CONSTRAINT) !== 1) {
      throw new Error(`Invalid mapping: Foreign key "${name}" position in unique constraint is not 1.`);
    }

    // Referenced validation
    if ((mapping.REFERENCED_TABLE_SCHEMA || '').toLowerCase() !== currentDb.toLowerCase()) {
      throw new Error(`CrossSchemaForeignKeyError: Foreign key "${name}" references schema "${mapping.REFERENCED_TABLE_SCHEMA}" instead of active database "${currentDb}".`);
    }
    if ((mapping.REFERENCED_TABLE_NAME || '').toLowerCase() !== 'categories' ||
        (mapping.REFERENCED_COLUMN_NAME || '').toLowerCase() !== 'id' ||
        (rc.REFERENCED_TABLE_NAME || '').toLowerCase() !== 'categories') {
      throw new Error(`Invalid target: Foreign key "${name}" references "${mapping.REFERENCED_TABLE_NAME}(${mapping.REFERENCED_COLUMN_NAME})" instead of "categories(id)".`);
    }

    // Unique constraint metadata reconciliation
    if ((rc.UNIQUE_CONSTRAINT_SCHEMA || '').toLowerCase() !== currentDb.toLowerCase()) {
      throw new Error(`CrossSchemaUniqueKeyError: Constraint "${name}" references unique constraint in schema "${rc.UNIQUE_CONSTRAINT_SCHEMA}".`);
    }
    if (!validTargetUniqueKeys.has(rc.UNIQUE_CONSTRAINT_NAME)) {
      throw new Error(`InvalidReferencedUniqueKeyError: Constraint "${name}" references unique constraint "${rc.UNIQUE_CONSTRAINT_NAME}", which is not a verified single-column unique key on categories.id.`);
    }

    // Referential actions
    const updateRule = (rc.UPDATE_RULE || '').toUpperCase();
    const deleteRule = (rc.DELETE_RULE || '').toUpperCase();

    if (!ALLOWED_REFERENTIAL_ACTIONS.has(updateRule) || !ALLOWED_REFERENTIAL_ACTIONS.has(deleteRule)) {
      throw new Error(`Invalid referential actions on "${name}": ON UPDATE ${updateRule} ON DELETE ${deleteRule}.`);
    }

    matchingConstraints.push({
      name: mapping.CONSTRAINT_NAME,
      referencedTable: 'categories',
      referencedColumn: 'id',
      updateRule,
      deleteRule
    });
  }

  if (matchingConstraints.length > 1) {
    throw new Error(`AmbiguousForeignKeyError: Found ${matchingConstraints.length} foreign keys on display_trays.category_id: ${matchingConstraints.map(c => c.name).join(', ')}.`);
  }

  if (matchingConstraints.length === 0) {
    for (const [name, rows] of kcuByConstraint.entries()) {
      if (rows.some(r => (r.REFERENCED_TABLE_NAME || '').toLowerCase() === 'categories')) {
        throw new Error(`InconsistentForeignKeyMetadataError: Constraint "${name}" references categories but does not cleanly map to category_id.`);
      }
    }
    return null; // Genuinely absent
  }

  return matchingConstraints[0];
}

function buildColumnDdlClause(trayCol, targetNullability) {
  const extra = (trayCol.EXTRA || '').trim();
  if (extra !== '') {
    throw new Error(`Unsupported EXTRA attribute on display_trays.category_id: "${trayCol.EXTRA}". Must be empty.`);
  }

  if (trayCol.COLUMN_DEFAULT !== null && trayCol.COLUMN_DEFAULT !== 'NULL') {
    throw new Error(`Unsupported explicit non-NULL default on display_trays.category_id: "${trayCol.COLUMN_DEFAULT}". Cannot silently modify.`);
  }

  const rawComment = trayCol.COLUMN_COMMENT || '';
  if (/[\x00-\x1f\x7f\\]/.test(rawComment)) {
    throw new Error('Unsupported control character or backslash in display_trays.category_id column comment.');
  }

  const commentClause = rawComment.length > 0 ? ` COMMENT '${rawComment.replace(/'/g, "''")}'` : '';
  return `\`${trayCol.COLUMN_NAME}\` ${trayCol.COLUMN_TYPE} ${targetNullability}${commentClause}`;
}

async function fetchSchemaPrerequisites(queryInterface) {
  const [[dbRes]] = await queryInterface.sequelize.query('SELECT DATABASE() AS current_db;');
  const currentDb = dbRes ? dbRes.current_db : null;
  if (!currentDb) throw new Error('Unable to determine active database schema.');

  // Priority 1: Check required tables exist
  const [tables] = await queryInterface.sequelize.query(
    `SELECT TABLE_NAME FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = :db AND TABLE_NAME IN ('display_trays', 'categories');`,
    { replacements: { db: currentDb } }
  );
  if (!tables.some(t => t.TABLE_NAME === 'display_trays')) throw new Error('TableNotFoundError: display_trays');
  if (!tables.some(t => t.TABLE_NAME === 'categories')) throw new Error('TableNotFoundError: categories');

  // Priority 1 (cont): Check required columns exist and fetch attributes
  const [cols] = await queryInterface.sequelize.query(
    `SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = :db
       AND TABLE_NAME IN ('display_trays', 'categories')
       AND COLUMN_NAME IN ('category_id', 'id');`,
    { replacements: { db: currentDb } }
  );

  const trayCol = cols.find(c => c.TABLE_NAME === 'display_trays' && c.COLUMN_NAME === 'category_id');
  const catCol = cols.find(c => c.TABLE_NAME === 'categories' && c.COLUMN_NAME === 'id');

  if (!trayCol) throw new Error('ColumnNotFoundError: display_trays.category_id');
  if (!catCol) throw new Error('ColumnNotFoundError: categories.id');

  return { currentDb, trayCol, catCol };
}

export default {
  async up(queryInterface, Sequelize) {
    // 1. Structural prerequisites (Priority 1)
    const { currentDb, trayCol, catCol } = await fetchSchemaPrerequisites(queryInterface);

    // 2. Target uniqueness & integer compatibility (Priorities 3 & 4)
    const validTargetUniqueKeys = await validateTargetColumnUniqueness(queryInterface, currentDb);
    validateIntegerTypeCompatibility(trayCol, catCol);

    // 3. Construct target DDL & perform complete 3-way FK validation (Priorities 4 & 5)
    const targetDdlClause = buildColumnDdlClause(trayCol, 'NULL');
    const fkDetails = await getForeignKeyDetails(queryInterface, currentDb, validTargetUniqueKeys);

    const isNullable = (trayCol.IS_NULLABLE || '').toUpperCase() === 'YES';

    // State 4: Already complete
    if (isNullable && fkDetails) {
      console.log('display_trays.category_id is already NULL with valid FK. Migration up() is a no-op.');
      return;
    }

    // Structurally fail-closed: If FK metadata is missing, abort immediately before any DDL
    if (!fkDetails) {
      throw new Error('MissingForeignKeyMetadataError: display_trays.category_id has no valid foreign key metadata. Cannot proceed because original constraint name and referential rules cannot be discovered. Migrations must not invent unmanaged foreign key constraints without explicit, separately reviewed administrative authorization. Aborting before any DDL.');
    }

    // State 1 -> State 4: Clean transition path (fkDetails guaranteed non-null)
    const safeFkName = quoteIdentifier(fkDetails.name);

    console.log(`Dropping existing foreign key constraint ${safeFkName}...`);
    await queryInterface.sequelize.query(
      `ALTER TABLE \`display_trays\` DROP FOREIGN KEY ${safeFkName};`
    );

    console.log('Modifying display_trays.category_id to NULL...');
    await queryInterface.sequelize.query(
      `ALTER TABLE \`display_trays\` MODIFY ${targetDdlClause};`
    );

    console.log(`Adding foreign key constraint ${safeFkName} (ON DELETE ${fkDetails.deleteRule} ON UPDATE ${fkDetails.updateRule})...`);
    await queryInterface.sequelize.query(
      `ALTER TABLE \`display_trays\`
       ADD CONSTRAINT ${safeFkName}
       FOREIGN KEY (\`category_id\`) REFERENCES \`categories\` (\`id\`)
       ON DELETE ${fkDetails.deleteRule} ON UPDATE ${fkDetails.updateRule};`
    );

    console.log('Migration up() completed successfully.');
  },

  async down(queryInterface, Sequelize) {
    // 1. Structural prerequisites (Priority 1)
    const { currentDb, trayCol, catCol } = await fetchSchemaPrerequisites(queryInterface);

    // 2. NULL rollback guard (Priority 2: Data Integrity)
    const [[nullCheck]] = await queryInterface.sequelize.query(
      'SELECT COUNT(*) AS null_count FROM `display_trays` WHERE `category_id` IS NULL;'
    );
    const nullCount = nullCheck ? Number(nullCheck.null_count) : 0;
    if (nullCount > 0) {
      throw new Error(`RollbackNullConstraintError: Cannot rollback: display_trays contains ${nullCount} row(s) with NULL category_id. Manually assign or remove these records before rolling back.`);
    }

    // 3. Target uniqueness & integer compatibility (Priorities 3 & 4)
    const validTargetUniqueKeys = await validateTargetColumnUniqueness(queryInterface, currentDb);
    validateIntegerTypeCompatibility(trayCol, catCol);

    // 4. Construct target DDL & perform complete 3-way FK validation (Priorities 4 & 5)
    const targetDdlClause = buildColumnDdlClause(trayCol, 'NOT NULL');
    const fkDetails = await getForeignKeyDetails(queryInterface, currentDb, validTargetUniqueKeys);

    const isNullable = (trayCol.IS_NULLABLE || '').toUpperCase() === 'YES';

    // State 4_down: Already NOT NULL with FK
    if (!isNullable && fkDetails) {
      console.log('display_trays.category_id is already NOT NULL with valid FK. Migration down() is a no-op.');
      return;
    }

    // Structurally fail-closed: If FK metadata is missing, abort immediately before any DDL
    if (!fkDetails) {
      throw new Error('MissingForeignKeyMetadataError: display_trays.category_id has no valid foreign key metadata. Cannot rollback because original constraint name and referential rules cannot be discovered. Migrations must not invent unmanaged foreign key constraints without explicit, separately reviewed administrative authorization. Aborting before any DDL.');
    }

    // State 3_down -> State 4_down: Clean rollback path (fkDetails guaranteed non-null)
    const safeFkName = quoteIdentifier(fkDetails.name);

    console.log(`Dropping foreign key ${safeFkName} before modifying column to NOT NULL...`);
    await queryInterface.sequelize.query(
      `ALTER TABLE \`display_trays\` DROP FOREIGN KEY ${safeFkName};`
    );

    console.log('Modifying display_trays.category_id back to NOT NULL...');
    await queryInterface.sequelize.query(
      `ALTER TABLE \`display_trays\` MODIFY ${targetDdlClause};`
    );

    console.log(`Recreating foreign key ${safeFkName} (ON DELETE ${fkDetails.deleteRule} ON UPDATE ${fkDetails.updateRule})...`);
    await queryInterface.sequelize.query(
      `ALTER TABLE \`display_trays\`
       ADD CONSTRAINT ${safeFkName}
       FOREIGN KEY (\`category_id\`) REFERENCES \`categories\` (\`id\`)
       ON DELETE ${fkDetails.deleteRule} ON UPDATE ${fkDetails.updateRule};`
    );

    console.log('Migration down() completed successfully.');
  }
};
