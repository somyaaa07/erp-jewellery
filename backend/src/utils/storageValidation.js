// utils/storageValidation.js
// The ONE place that decides whether a design / tray / container may sit where it is being put.
// Every mutation that places or moves stock calls into here, on the server, inside the caller's
// transaction (the frontend only mirrors these rules for instant feedback).
//
// See storageRules.js for the pure rule set. This file adds the database reads:
//   - ancestors of a location (shared-locked so a concurrent category change waits for us),
//   - the categories of everything currently inside a subtree.
import { Op } from 'sequelize';
import db from '../models/index.js';
import { AppError } from '../middlewares/errorHandler.js';
import { chainOf, firstConflict, restrictionOf } from './storageRules.js';

const MAX_CHAIN = 12;
// Statuses that no longer physically occupy a container.
const GONE = ['SOLD', 'TRANSFERRED'];

const shareLock = (transaction) => (transaction ? transaction.LOCK.SHARE : undefined);

// The location itself plus every ancestor, nearest first. [] when location_id is empty.
export async function loadLocationChain({ tenant_id, location_id, transaction }) {
  const chain = [];
  const seen = new Set();
  let id = location_id ? Number(location_id) : null;
  while (id && !seen.has(id) && chain.length < MAX_CHAIN) {
    seen.add(id);
    // eslint-disable-next-line no-await-in-loop
    const loc = await db.Location.findOne({
      where: { id, tenant_id }, transaction, lock: shareLock(transaction),
    });
    if (!loc) break;
    chain.push(loc);
    id = loc.parent_id;
  }
  return chain;
}

async function categoryNames(tenant_id, ids, transaction) {
  const list = [...new Set(ids.map(Number))];
  if (!list.length) return new Map();
  const rows = await db.Category.findAll({ where: { id: list, tenant_id }, transaction });
  return new Map(rows.map((c) => [c.id, c.name]));
}

const kindLabel = (node) => (node.__kind === 'TRAY' ? 'tray' : (node.container_type || 'container').toLowerCase());

async function explainAndThrow({ conflict, tenant_id, transaction, subject }) {
  const names = await categoryNames(tenant_id, [conflict.categoryId, conflict.required], transaction);
  const required = names.get(conflict.required) || `category #${conflict.required}`;
  const got = names.get(conflict.categoryId) || `category #${conflict.categoryId}`;
  throw new AppError(
    `${subject} cannot go here: ${kindLabel(conflict.node)} "${conflict.node.name}" only accepts ${required} designs, `
    + `but this is ${got}. Nothing was moved or changed.`,
    409
  );
}

// ---- Placing a design (a stock lot or tray piece) ----------------------------------------

// A design (by category) going into a Location.
export async function assertDesignFitsLocation({
  tenant_id, location_id, designCategoryId, transaction, subject = 'This design',
}) {
  if (!location_id || designCategoryId == null) return;
  const chain = await loadLocationChain({ tenant_id, location_id, transaction });
  const conflict = firstConflict([designCategoryId], chain);
  if (conflict) await explainAndThrow({ conflict, tenant_id, transaction, subject });
}

// A design going onto a DisplayTray: the tray's own restriction, then its location's ancestors.
export async function assertDesignFitsTray({
  tenant_id, tray, designCategoryId, transaction, subject = 'This design',
}) {
  if (designCategoryId == null) return;
  const locationChain = await loadLocationChain({ tenant_id, location_id: tray.location_id, transaction });
  const trayNode = { id: `tray-${tray.id}`, name: tray.name, storage_mode: tray.storage_mode, category_id: tray.category_id, __kind: 'TRAY' };
  const conflict = firstConflict([designCategoryId], [trayNode, ...locationChain]);
  if (conflict) await explainAndThrow({ conflict, tenant_id, transaction, subject });
}

// ---- What is currently inside a subtree ----------------------------------------------------

// Category ids of: stock lots, trays (their own restriction and the pieces on them) and nested
// containers' own restrictions, for every location id in `locationIds`. `skipRootRestriction`
// leaves out the restriction of the node being edited (it is about to change).
export async function categoriesInside({
  tenant_id, locationIds, rootId = null, skipRootRestriction = false, transaction,
}) {
  const found = new Map(); // categoryId -> short description of one thing that has it

  const note = (categoryId, what) => { if (categoryId != null && !found.has(Number(categoryId))) found.set(Number(categoryId), what); };

  const locs = await db.Location.findAll({ where: { tenant_id, id: locationIds }, transaction });
  locs.forEach((l) => {
    if (skipRootRestriction && l.id === rootId) return;
    note(restrictionOf(l), `container "${l.name}"`);
  });

  const items = await db.Item.findAll({
    where: { tenant_id, location_id: locationIds, status: { [Op.notIn]: GONE } },
    attributes: ['id', 'location_id', 'product_master_id'],
    include: [{ model: db.ProductMaster, attributes: ['id', 'category_id', 'design_code'] }],
    transaction,
  });
  items.forEach((i) => note(i.ProductMaster?.category_id, `design ${i.ProductMaster?.design_code || i.product_master_id}`));

  const trays = await db.DisplayTray.findAll({
    where: { tenant_id, location_id: locationIds, is_active: true }, transaction,
  });
  trays.forEach((t) => note(restrictionOf(t), `tray "${t.name}"`));
  if (trays.length) {
    const pieces = await db.DisplayTrayItem.findAll({
      where: { tray_id: trays.map((t) => t.id), status: 'ON_DISPLAY' },
      attributes: ['item_code', 'category_id'], transaction,
    });
    pieces.forEach((p) => note(p.category_id, `tray piece ${p.item_code}`));
  }
  return found;
}

// Throws unless every category in `found` satisfies every restriction in `chain`.
async function assertFoundFitsChain({ found, chain, tenant_id, transaction, subject }) {
  const conflict = firstConflict([...found.keys()], chain);
  if (!conflict) return;
  const what = found.get(conflict.categoryId);
  await explainAndThrow({
    conflict, tenant_id, transaction, subject: `${subject} (it contains ${what})`,
  });
}

// ---- Container changes ----------------------------------------------------------------------

// A new Location (no contents yet): its own restriction must agree with its ancestors.
export async function assertNewLocationAllowed({
  tenant_id, parent_id, storage_mode, category_id, name, transaction,
}) {
  if (storage_mode !== 'CATEGORY_SPECIFIC') return;
  const chain = await loadLocationChain({ tenant_id, location_id: parent_id, transaction });
  const conflict = firstConflict([category_id], chain);
  if (conflict) await explainAndThrow({ conflict, tenant_id, transaction, subject: `"${name}"` });
}

// Changing an existing Location's mode/category. Looks at its ancestors, nested containers,
// stock lots and trays. Never changes anything - it only throws or returns.
export async function assertLocationRestrictionChange({
  tenant_id, location, locationIdsInSubtree, next, transaction,
}) {
  if (next.storage_mode !== 'CATEGORY_SPECIFIC') return; // loosening is always safe
  const ancestors = await loadLocationChain({ tenant_id, location_id: location.parent_id, transaction });
  const own = firstConflict([next.category_id], ancestors);
  if (own) await explainAndThrow({ conflict: own, tenant_id, transaction, subject: `"${location.name}"` });

  const found = await categoriesInside({
    tenant_id, locationIds: locationIdsInSubtree, rootId: location.id, skipRootRestriction: true, transaction,
  });
  const asNode = { ...location.toJSON(), storage_mode: next.storage_mode, category_id: next.category_id, __kind: 'LOCATION' };
  await assertFoundFitsChain({
    found, chain: [asNode], tenant_id, transaction, subject: `Changing "${location.name}"`,
  });
}

// Moving a Location (with everything inside it) under `newParentId` (null = top level).
export async function assertLocationMove({
  tenant_id, location, locationIdsInSubtree, newParentId, transaction,
}) {
  if (!newParentId) return;
  const chain = await loadLocationChain({ tenant_id, location_id: newParentId, transaction });
  if (!chain.some((n) => restrictionOf(n) !== null)) return;
  const found = await categoriesInside({
    tenant_id, locationIds: locationIdsInSubtree, rootId: location.id, transaction,
  });
  await assertFoundFitsChain({ found, chain, tenant_id, transaction, subject: `"${location.name}"` });
}

// ---- Tray changes ---------------------------------------------------------------------------

async function pieceCategories(tray, transaction) {
  const pieces = await db.DisplayTrayItem.findAll({
    where: { tray_id: tray.id, status: 'ON_DISPLAY' }, attributes: ['item_code', 'category_id'], transaction,
  });
  const found = new Map();
  pieces.forEach((p) => { if (!found.has(Number(p.category_id))) found.set(Number(p.category_id), `piece ${p.item_code}`); });
  return found;
}

// A tray (with the mode/category it will have) at `location_id`, holding the pieces it holds now.
export async function assertTrayConfigAllowed({
  tenant_id, tray, next, location_id, transaction,
}) {
  const locationChain = await loadLocationChain({ tenant_id, location_id, transaction });
  const trayNode = {
    id: `tray-${tray.id || 'new'}`, name: next.name || tray.name, storage_mode: next.storage_mode, category_id: next.category_id, __kind: 'TRAY',
  };
  // The tray's own category must agree with the restrictions above it.
  if (restrictionOf(trayNode) !== null) {
    const own = firstConflict([restrictionOf(trayNode)], locationChain);
    if (own) await explainAndThrow({ conflict: own, tenant_id, transaction, subject: `Tray "${trayNode.name}"` });
  }
  // Every piece already on it must satisfy the tray and its ancestors.
  if (tray.id) {
    const found = await pieceCategories(tray, transaction);
    await assertFoundFitsChain({
      found, chain: [trayNode, ...locationChain], tenant_id, transaction, subject: `Tray "${trayNode.name}"`,
    });
  }
}

// ---- A design changing category -------------------------------------------------------------

// Re-categorising a design would silently break any restricted box/tray that already holds it.
export async function assertDesignCategoryChangeAllowed({ tenant_id, product, newCategoryId, transaction }) {
  if (Number(product.category_id) === Number(newCategoryId)) return;

  const lots = await db.Item.findAll({
    where: { tenant_id, product_master_id: product.id, status: { [Op.notIn]: GONE } },
    attributes: ['id', 'location_id'], transaction,
  });
  for (const lot of lots) {
    // eslint-disable-next-line no-await-in-loop
    const chain = await loadLocationChain({ tenant_id, location_id: lot.location_id, transaction });
    const conflict = firstConflict([newCategoryId], chain);
    if (conflict) {
      // eslint-disable-next-line no-await-in-loop
      await explainAndThrow({ conflict, tenant_id, transaction, subject: `Changing the category of design ${product.design_code}` });
    }
  }
  const pieces = await db.DisplayTrayItem.findAll({
    where: { tenant_id, product_master_id: product.id, status: 'ON_DISPLAY' },
    attributes: ['tray_id'], transaction,
  });
  const trayIds = [...new Set(pieces.map((p) => p.tray_id))];
  for (const trayId of trayIds) {
    // eslint-disable-next-line no-await-in-loop
    const tray = await db.DisplayTray.findOne({ where: { id: trayId, tenant_id }, transaction });
    if (!tray) continue;
    // eslint-disable-next-line no-await-in-loop
    await assertDesignFitsTray({
      tenant_id, tray, designCategoryId: newCategoryId, transaction,
      subject: `Changing the category of design ${product.design_code}`,
    });
  }
}

export { chainOf };
