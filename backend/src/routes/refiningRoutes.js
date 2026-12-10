import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as c from '../controllers/refiningController.js';

const router = express.Router();
router.use(auth, tenantScope);
router.get('/', rbac('INVENTORY_VIEW'), c.listJobs);
router.post('/', rbac('INVENTORY_EDIT'), c.createJob);
router.get('/:id', rbac('INVENTORY_VIEW'), c.getJob);
router.get('/:id/trace', rbac('INVENTORY_VIEW'), c.traceJob);
router.post('/:id/receipts', rbac('INVENTORY_EDIT'), c.createReceipt);
router.post('/:id/close', rbac('INVENTORY_EDIT'), c.closeJob);
export default router;
