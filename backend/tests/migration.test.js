// Migration 001 against a database shaped like the existing production schema (no new columns).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sequelize } from 'sequelize';
import { runMigrations } from '../src/scripts/migrate.js';

const legacy = async () => {
  const sq = new Sequelize('sqlite::memory:', { logging: false });
  const q = (sql) => sq.query(sql);
  await q('CREATE TABLE categories (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT)');
  await q('CREATE TABLE locations (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, name TEXT, level INTEGER)');
  await q('CREATE TABLE display_trays (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT, category_id INTEGER)');
  await q('CREATE TABLE display_tray_items (id INTEGER PRIMARY KEY, tray_id INTEGER, category_id INTEGER, status TEXT)');
  await q('CREATE TABLE purity_masters (id INTEGER PRIMARY KEY, tenant_id INTEGER, metal_type TEXT, purity_code TEXT, fineness_percent REAL)');
  await q('CREATE TABLE raw_materials (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, location_id INTEGER, material_type TEXT, purity TEXT, quantity REAL, unit TEXT)');
  await q('CREATE TABLE manufacturing_orders (id INTEGER PRIMARY KEY, tenant_id INTEGER, raw_material_id INTEGER, karigar_name TEXT, issued_weight REAL, status TEXT)');
  await q('CREATE TABLE suppliers (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT, opening_balance REAL)');
  await q('CREATE TABLE purchases (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, supplier_id INTEGER, purchase_date TEXT, verification_status TEXT, total_amount REAL, pure_weight_24k_equivalent REAL)');
  await q('CREATE TABLE branches (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE customers (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE product_masters (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE sales (id INTEGER PRIMARY KEY, tenant_id INTEGER, total_amount REAL)');
  await q('CREATE TABLE sale_items (id INTEGER PRIMARY KEY, sale_id INTEGER)');
  await q("INSERT INTO categories VALUES (1,1,'Rings'),(2,1,'Necklaces')");
  await q("INSERT INTO locations VALUES (1,1,1,'Main Safe',1),(2,1,1,'Box A',2)");
  // 10: labelled Rings, only rings on it       -> becomes CATEGORY_SPECIFIC
  // 11: labelled Rings, but a necklace is on it -> must stay UNIVERSAL (never invalidate stock)
  // 12: no category                              -> UNIVERSAL
  await q("INSERT INTO display_trays VALUES (10,1,'Rings only',1),(11,1,'Rings mixed',1),(12,1,'No label',NULL)");
  await q("INSERT INTO display_tray_items VALUES (1,10,1,'ON_DISPLAY'),(2,11,1,'ON_DISPLAY'),(3,11,2,'ON_DISPLAY'),(4,11,2,'SOLD')");
  return sq;
};

test('migration adds columns, keeps every row, and back-fills tray modes safely', async () => {
  const sq = await legacy();
  const applied = await runMigrations(sq, { log: () => {} });
  assert.deepEqual(applied, ['001_storage_rules_and_document_sequences', '002_metal_ledger', '003_supplier_ledger_and_purchase_finance', '004_karigar_module', '005_old_gold_and_refining', '006_sales_billing', '007_accounting']);

  const [locs] = await sq.query('SELECT id, name, notes, storage_mode, category_id FROM locations ORDER BY id');
  assert.equal(locs.length, 2);
  assert.ok(locs.every((l) => l.storage_mode === 'UNIVERSAL' && l.notes === null && l.category_id === null));

  const [trays] = await sq.query('SELECT id, storage_mode, category_id FROM display_trays ORDER BY id');
  assert.deepEqual(trays.map((t) => [t.id, t.storage_mode, t.category_id]), [
    [10, 'CATEGORY_SPECIFIC', 1], [11, 'UNIVERSAL', 1], [12, 'UNIVERSAL', null],
  ]);

  const [seq] = await sq.query("SELECT name FROM sqlite_master WHERE name = 'document_sequences'");
  assert.equal(seq.length, 1);
});

test('migration is idempotent: a second run applies nothing and changes nothing', async () => {
  const sq = await legacy();
  await runMigrations(sq, { log: () => {} });
  await sq.query("UPDATE display_trays SET storage_mode = 'UNIVERSAL' WHERE id = 10"); // a user's later choice
  const again = await runMigrations(sq, { log: () => {} });
  assert.deepEqual(again, []);
  const [t] = await sq.query('SELECT storage_mode FROM display_trays WHERE id = 10');
  assert.equal(t[0].storage_mode, 'UNIVERSAL');
});

test('migration tolerates columns that already exist (db:sync was run first)', async () => {
  const sq = await legacy();
  await sq.query("ALTER TABLE locations ADD COLUMN notes TEXT");
  await sq.query("ALTER TABLE locations ADD COLUMN storage_mode TEXT DEFAULT 'UNIVERSAL'");
  await sq.query("ALTER TABLE locations ADD COLUMN category_id INTEGER");
  await sq.query("ALTER TABLE display_trays ADD COLUMN storage_mode TEXT DEFAULT 'UNIVERSAL'");
  await assert.doesNotReject(runMigrations(sq, { log: () => {} }));
});

test('migration 002 back-fills lots and opening movements so ledger == cached quantity, and is idempotent', async () => {
  const sq = new Sequelize('sqlite::memory:', { logging: false });
  const q = (sql) => sq.query(sql);
  await q('CREATE TABLE categories (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT)');
  await q('CREATE TABLE locations (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, name TEXT, level INTEGER)');
  await q('CREATE TABLE display_trays (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT, category_id INTEGER)');
  await q('CREATE TABLE display_tray_items (id INTEGER PRIMARY KEY, tray_id INTEGER, category_id INTEGER, status TEXT)');
  await q('CREATE TABLE purity_masters (id INTEGER PRIMARY KEY, tenant_id INTEGER, metal_type TEXT, purity_code TEXT, fineness_percent REAL)');
  await q('CREATE TABLE raw_materials (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, location_id INTEGER, material_type TEXT, purity TEXT, quantity REAL, unit TEXT)');
  await q('CREATE TABLE manufacturing_orders (id INTEGER PRIMARY KEY, tenant_id INTEGER, raw_material_id INTEGER, karigar_name TEXT, issued_weight REAL, status TEXT)');
  await q('CREATE TABLE suppliers (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT, opening_balance REAL)');
  await q('CREATE TABLE purchases (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, supplier_id INTEGER, purchase_date TEXT, verification_status TEXT, total_amount REAL, pure_weight_24k_equivalent REAL)');
  await q('CREATE TABLE branches (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE customers (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE product_masters (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE sales (id INTEGER PRIMARY KEY, tenant_id INTEGER, total_amount REAL)');
  await q('CREATE TABLE sale_items (id INTEGER PRIMARY KEY, sale_id INTEGER)');
  await q("INSERT INTO purity_masters VALUES (1,1,'GOLD','22K',91.6)");
  await q("INSERT INTO raw_materials VALUES (1,1,1,NULL,'GOLD','22K',40,'GRAM'),(2,1,1,NULL,'SILVER','92.5',5,'GRAM'),(3,1,1,NULL,'DIAMOND',NULL,12,'CARAT')");
  await q("INSERT INTO manufacturing_orders VALUES (1,1,1,'Ramesh',60,'ISSUED'),(2,1,1,'Old',10,'RECEIVED'),(3,1,1,'Gone',5,'CANCELLED')");

  assert.deepEqual(await runMigrations(sq, { log: () => {} }), ['001_storage_rules_and_document_sequences', '002_metal_ledger', '003_supplier_ledger_and_purchase_finance', '004_karigar_module', '005_old_gold_and_refining', '006_sales_billing', '007_accounting']);
  const [lots] = await sq.query('SELECT id, metal_type, purity_percent, lot_no FROM metal_lots ORDER BY id');
  assert.equal(lots.length, 2); // diamond (carat) is not metal weight
  assert.equal(Number(lots[0].purity_percent), 91.6);
  assert.equal(lots[1].purity_percent, null);

  const [moves] = await sq.query('SELECT lot_id, to_state, to_holder_type, to_holder_ref, gross_weight, fine_weight FROM metal_movements ORDER BY id');
  const avail = moves.find((m) => m.lot_id === lots[0].id && m.to_state === 'AVAILABLE');
  assert.equal(Number(avail.gross_weight), 40); assert.equal(Number(avail.fine_weight), 36.64);
  const withK = moves.filter((m) => m.to_state === 'WITH_KARIGAR');
  assert.equal(withK.length, 1); // only the order still ISSUED; received/cancelled ones are not held
  assert.equal(withK[0].to_holder_ref, 'Ramesh'); assert.equal(Number(withK[0].gross_weight), 60);

  const before = (await sq.query('SELECT COUNT(*) c FROM metal_movements'))[0][0].c;
  assert.deepEqual(await runMigrations(sq, { log: () => {} }), []);
  assert.equal((await sq.query('SELECT COUNT(*) c FROM metal_movements'))[0][0].c, before);
});

test('migration 003: legacy suppliers get unique codes and verified purchases get ledger entries matching the old balance', async () => {
  const sq = new Sequelize('sqlite::memory:', { logging: false });
  const q = (sql) => sq.query(sql);
  await q('CREATE TABLE categories (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT)');
  await q('CREATE TABLE locations (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, name TEXT, level INTEGER)');
  await q('CREATE TABLE display_trays (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT, category_id INTEGER)');
  await q('CREATE TABLE display_tray_items (id INTEGER PRIMARY KEY, tray_id INTEGER, category_id INTEGER, status TEXT)');
  await q('CREATE TABLE purity_masters (id INTEGER PRIMARY KEY, tenant_id INTEGER, metal_type TEXT, purity_code TEXT, fineness_percent REAL)');
  await q('CREATE TABLE raw_materials (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, location_id INTEGER, material_type TEXT, purity TEXT, quantity REAL, unit TEXT)');
  await q('CREATE TABLE manufacturing_orders (id INTEGER PRIMARY KEY, tenant_id INTEGER, raw_material_id INTEGER, karigar_name TEXT, issued_weight REAL, status TEXT)');
  await q('CREATE TABLE suppliers (id INTEGER PRIMARY KEY, tenant_id INTEGER, name TEXT, opening_balance REAL)');
  await q('CREATE TABLE purchases (id INTEGER PRIMARY KEY, tenant_id INTEGER, branch_id INTEGER, supplier_id INTEGER, purchase_date TEXT, verification_status TEXT, total_amount REAL, pure_weight_24k_equivalent REAL)');
  await q('CREATE TABLE branches (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE customers (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE product_masters (id INTEGER PRIMARY KEY, tenant_id INTEGER)');
  await q('CREATE TABLE sales (id INTEGER PRIMARY KEY, tenant_id INTEGER, total_amount REAL)');
  await q('CREATE TABLE sale_items (id INTEGER PRIMARY KEY, sale_id INTEGER)');
  await q("INSERT INTO suppliers VALUES (1,1,'A',500),(2,1,'B',0),(3,2,'C',0)");
  await q("INSERT INTO purchases VALUES (1,1,1,1,'2026-01-01','VERIFIED',1000,9.5),(2,1,1,1,'2026-01-02','VERIFIED',250.5,2),(3,1,1,1,'2026-01-03','PENDING_TUNCH',9999,0)");
  await runMigrations(sq, { log: () => {} });
  const [sup] = await sq.query('SELECT id, code FROM suppliers ORDER BY id');
  assert.deepEqual(sup.map((x) => x.code), ['SUP-000001', 'SUP-000002', 'SUP-000003']);
  const [[sum]] = await sq.query('SELECT SUM(money_amount) m, SUM(fine_metal) f, COUNT(*) c FROM supplier_ledger_entries WHERE supplier_id = 1');
  assert.equal(sum.c, 2); // pending purchase is NOT posted
  assert.equal(Number(sum.m) + 500, 1750.5); // opening 500 + 1000 + 250.50
  assert.equal(Number(sum.f), 11.5);
});
