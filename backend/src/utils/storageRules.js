// utils/storageRules.js
// PURE (no database) rules for category-restricted storage, so they can be unit-tested and reused.
//
// A storage node is a Location (safe / box / tray location / ...) or a DisplayTray. Each has a
// storage_mode:
//   UNIVERSAL           - accepts designs of any category
//   CATEGORY_SPECIFIC   - accepts only designs of its category_id
//
// A design placed in a node must satisfy EVERY restriction on the way up to the root: a
// universal tray inside a Ring box still only takes Ring designs. A universal box can hold
// category-specific trays of different categories.

export const STORAGE_MODES = ['UNIVERSAL', 'CATEGORY_SPECIFIC'];

// The one category a node is restricted to, or null when it is unrestricted.
export function restrictionOf(node) {
  if (!node) return null;
  if (node.storage_mode === 'CATEGORY_SPECIFIC' && node.category_id != null) return Number(node.category_id);
  return null;
}

// [node, parent, grandparent, ...] using an id -> node map. Cycle-safe.
export function chainOf(locationId, byId) {
  const chain = [];
  const seen = new Set();
  let cur = byId.get(Number(locationId));
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    cur = cur.parent_id ? byId.get(Number(cur.parent_id)) : null;
  }
  return chain;
}

// First (nearest) restriction in the chain that rejects one of the given categories.
// Returns { node, categoryId, required } or null when everything fits.
export function firstConflict(categoryIds, chain) {
  for (const node of chain) {
    const required = restrictionOf(node);
    if (required === null) continue;
    for (const categoryId of categoryIds) {
      if (Number(categoryId) !== required) return { node, categoryId: Number(categoryId), required };
    }
  }
  return null;
}

// Would giving `candidate` (a node-like object) its restriction conflict with a chain above it?
export function restrictionConflictsWithChain(candidateCategoryId, chain) {
  if (candidateCategoryId === null || candidateCategoryId === undefined) return null;
  return firstConflict([candidateCategoryId], chain);
}

// Normalise and validate a requested mode/category pair. Returns { storage_mode, category_id }.
export function normaliseMode({ storage_mode, category_id }, { keepCategoryWhenUniversal = false } = {}) {
  const mode = storage_mode || (category_id ? 'CATEGORY_SPECIFIC' : 'UNIVERSAL');
  if (!STORAGE_MODES.includes(mode)) {
    const err = new Error('storage_mode must be UNIVERSAL or CATEGORY_SPECIFIC');
    err.statusCode = 400;
    throw err;
  }
  if (mode === 'CATEGORY_SPECIFIC') {
    if (!category_id) {
      const err = new Error('Choose a category for a category-specific container');
      err.statusCode = 400;
      throw err;
    }
    return { storage_mode: mode, category_id: Number(category_id) };
  }
  return { storage_mode: mode, category_id: keepCategoryWhenUniversal && category_id ? Number(category_id) : null };
}
