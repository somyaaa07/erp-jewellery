// Test harness: the REAL Express app + REAL Sequelize models on an in-memory SQLite database.
// (Production runs on MySQL; SQLite is used only so the suite needs no external server.
// MySQL-specific behaviour such as row-level locks is therefore NOT exercised here.)
process.env.DB_DIALECT = 'sqlite';
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';

const { default: db } = await import('../src/models/index.js');
const { default: app } = await import('../app.js');
const { default: jwt } = await import('jsonwebtoken');

let server;
let base;

export { db };

export async function startApp() {
  await db.sequelize.sync({ force: true }); // in-memory test database only
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
}

export async function stopApp() {
  await new Promise((resolve) => server.close(resolve));
  await db.sequelize.close();
}

const tokenFor = (user) => jwt.sign(
  { id: user.id, role: user.role, tenant_id: user.tenant_id, branch_id: user.branch_id },
  process.env.JWT_SECRET
);

export function client(user) {
  const token = tokenFor(user);
  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b || {}),
    patch: (p, b) => call('PATCH', p, b || {}),
    put: (p, b) => call('PUT', p, b || {}),
    del: (p) => call('DELETE', p),
  };
}

let counter = 0;

// One shop: tenant + branch + a tenant-wide ADMIN, a branch-locked MANAGER, two categories,
// one design in each, and the branch's Wholesale Store root.
export async function seedShop(label = 'shop') {
  counter += 1;
  const tenant = await db.Tenant.create({ name: `${label} ${counter}`, owner_email: `${label}${counter}@test.local` });
  const branch = await db.Branch.create({ tenant_id: tenant.id, name: `${label} main` });
  const otherBranch = await db.Branch.create({ tenant_id: tenant.id, name: `${label} second` });
  const mk = (role, branch_id, n) => db.User.create({
    name: `${role} ${counter}`, tenant_id: tenant.id, branch_id, email: `${role}${n}${counter}@test.local`, password_hash: 'x', role,
  });
  const admin = await mk('ADMIN', null, 'a');
  const manager = await mk('MANAGER', branch.id, 'm');
  const ring = await db.Category.create({ tenant_id: tenant.id, name: 'Rings', code: 'RNG' });
  const necklace = await db.Category.create({ tenant_id: tenant.id, name: 'Necklaces', code: 'NCK' });
  const chain = await db.Category.create({ tenant_id: tenant.id, name: 'Chains', code: 'CHN' });
  const mkDesign = (category, code) => db.ProductMaster.create({
    tenant_id: tenant.id, category_id: category.id, design_code: code, product_name: code, metal_type: 'GOLD', default_purity: '22K',
  });
  const ringDesign = await mkDesign(ring, 'R-001');
  const necklaceDesign = await mkDesign(necklace, 'N-001');
  const chainDesign = await mkDesign(chain, 'C-001');
  const wholesale = await db.Location.create({
    tenant_id: tenant.id, branch_id: branch.id, name: 'Wholesale Store', level: 1, storage_type: 'WHOLESALE_STORE', container_type: 'SAFE',
  });
  return {
    tenant, branch, otherBranch, admin, manager, ring, necklace, chain, ringDesign, necklaceDesign, chainDesign, wholesale,
    adminApi: client(admin), managerApi: client(manager),
  };
}

// Gold rate + RETAIL/WHOLESALE pricing profiles so the pricing engine can quote. The numbers are TEST DATA only:
// 22K gold at 7000/g, 10% making, 3% GST from the profile (the engine's existing source of GST).
export async function seedPricing(shop, { rate = 7000, gstPercent = 3 } = {}) {
  await db.GoldRate.create({ tenant_id: shop.tenant.id, rate_date: '2026-01-01', metal_type: 'GOLD', purity: '22K', rate_per_gram: rate });
  for (const profile_type of ['RETAIL', 'WHOLESALE']) {
    await db.PricingProfile.create({
      tenant_id: shop.tenant.id, profile_type, making_charge_type: 'PERCENT_OF_GOLD', making_charge_value: 10, wastage_percent: 0, gst_percent: gstPercent, other_charges_flat: 0,
    });
  }
}

// A BULK lot of `pieces` rings weighing `weight` g in total, in the wholesale store. Returns the Item.
let designSeq = 0;
export async function stockBulk(shop, design, pieces = 5, weight = 50) {
  // No design given -> a brand-new ring design, so every call gets its own isolated lot (same-design lots merge).
  if (!design) {
    designSeq += 1;
    design = await db.ProductMaster.create({
      tenant_id: shop.tenant.id, category_id: shop.ring.id, design_code: `R-T${designSeq}-${Date.now() % 100000}`, product_name: `Test ring ${designSeq}`, metal_type: 'GOLD', default_purity: '22K',
    });
  }
  const r = await shop.adminApi.post(`/locations/${shop.wholesale.id}/place-design`, { product_master_id: design.id, pieces, weight });
  if (r.status >= 300) throw new Error(`stockBulk failed: ${JSON.stringify(r.body)}`);
  return db.Item.findOne({ where: { tenant_id: shop.tenant.id, product_master_id: design.id, mode: 'BULK' }, order: [['id', 'DESC']] });
}
