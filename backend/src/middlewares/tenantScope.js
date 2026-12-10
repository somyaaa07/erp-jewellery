// middlewares/tenantScope.js
// Builds req.scope = { tenant_id, branch_id } from the AUTHENTICATED USER.
//
// It also validates any client-supplied `branch_id` (query string or body) ONCE, here, so that
// no controller has to trust it:
//   - a branch-locked user (user.branch_id set) can only ever act on their own branch; a
//     different branch_id is rejected with 403.
//   - a tenant-wide user (ADMIN, no branch) may pick a branch, but only one that belongs to
//     their own tenant; anything else is rejected with 403.
// Controllers keep reading `req.scope.branch_id || req.body.branch_id` exactly as before - by the
// time they run, that value is already known to be safe.

import db from "../models/index.js";

const present = (v) => v !== undefined && v !== null && v !== "";

const tenantScope = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        error: "Authentication required before tenant scoping",
      });
    }

    // SUPER_ADMIN can access everything
    if (req.user.role === "SUPER_ADMIN") {
      req.scope = {
        tenant_id: null,
        branch_id: null,
        isSuperAdmin: true,
      };

      return next();
    }

    // Every other user must belong to a tenant
    if (!req.user.tenant_id) {
      return res.status(403).json({
        error: "User is not associated with any tenant",
      });
    }

    req.scope = {
      tenant_id: req.user.tenant_id,
      branch_id: req.user.branch_id || null, // null => all branches of this tenant
      isSuperAdmin: false,
    };

    const supplied = [req.query?.branch_id, req.body?.branch_id].filter(present);
    for (const raw of supplied) {
      const requested = Number(raw);
      if (!Number.isInteger(requested) || requested < 1) {
        return res.status(400).json({ error: "branch_id must be a valid branch id" });
      }
      if (req.scope.branch_id) {
        if (requested !== Number(req.scope.branch_id)) {
          return res.status(403).json({ error: "You do not have access to that branch" });
        }
      } else {
        const branch = await db.Branch.findOne({
          where: { id: requested, tenant_id: req.scope.tenant_id },
          attributes: ["id"],
        });
        if (!branch) {
          return res.status(403).json({ error: "You do not have access to that branch" });
        }
      }
    }

    next();
  } catch (err) {
    next(err);
  }
};

export default tenantScope;
