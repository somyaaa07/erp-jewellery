import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as c from '../controllers/oldGoldController.js';

const router = express.Router();
router.use(auth, tenantScope);
router.get('/', rbac('PURCHASING_VIEW'), c.listOldGold);
router.post('/', rbac('PURCHASING_EDIT'), c.createOldGold);
router.get('/:id', rbac('PURCHASING_VIEW'), c.getOldGold);
router.get('/:id/trace', rbac('PURCHASING_VIEW'), c.traceOldGold);
router.post('/:id/consume', rbac('PURCHASING_EDIT'), c.consumeCredit);
router.post('/:id/cancel', rbac('PURCHASING_EDIT'), c.cancelOldGold);
export default router;
