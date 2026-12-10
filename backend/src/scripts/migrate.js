// scripts/migrate.js - applies pending migrations from src/migrations, once each, in name order.
//
//   npm run db:migrate
//
// This replaces `db:sync` (sync({ alter: true })) for CHANGES to an existing database: it is
// explicit, recorded in the schema_migrations table, never drops anything, and re-running it is
// harmless. A brand-new empty database should still be created with `npm run db:sync` once,
// then `npm run db:migrate` to record/apply the rest.
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { DataTypes } from 'sequelize';

dotenv.config();

export async function runMigrations(sequelize, { dir, log = console.log } = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = dir || path.join(here, '..', 'migrations');
  const queryInterface = sequelize.getQueryInterface();

  await queryInterface.createTable('schema_migrations', {
    name: { type: DataTypes.STRING(190), primaryKey: true },
    applied_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => {}); // already exists

  const [rows] = await sequelize.query('SELECT name FROM schema_migrations');
  const done = new Set(rows.map((r) => r.name));

  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.js')).sort();
  const applied = [];
  for (const file of files) {
    // eslint-disable-next-line no-await-in-loop
    const mod = await import(pathToFileURL(path.join(migrationsDir, file)).href);
    if (done.has(mod.name)) continue;
    log(`Applying ${mod.name} ...`);
    // eslint-disable-next-line no-await-in-loop
    await mod.up({ queryInterface, Sequelize: { DataTypes } });
    // eslint-disable-next-line no-await-in-loop
    await sequelize.query('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', {
      replacements: [mod.name, new Date()],
    });
    applied.push(mod.name);
  }
  log(applied.length ? `Applied ${applied.length} migration(s).` : 'Database is up to date.');
  return applied;
}

// Run directly: node src/scripts/migrate.js
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { default: db } = await import('../models/index.js');
  try {
    await db.sequelize.authenticate();
    await runMigrations(db.sequelize);
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}
