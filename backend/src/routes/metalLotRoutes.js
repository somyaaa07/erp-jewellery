import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as controller from '../controllers/metalLotController.js';

const router = express.Router();
router.use(auth, tenantScope);

router.get('/', rbac('INVENTORY_VIEW'), controller.listLots);
router.post('/', rbac('INVENTORY_EDIT'), controller.createLot);
router.get('/balances', rbac('INVENTORY_VIEW'), controller.balances);
router.get('/reconciliation', rbac('INVENTORY_VIEW'), controller.reconciliation);
router.post('/movements/:movementId/reverse', rbac('INVENTORY_EDIT'), controller.reverseMovement);
router.get('/:id/movements', rbac('INVENTORY_VIEW'), controller.lotMovements);
router.post('/:id/transfer', rbac('INVENTORY_EDIT'), controller.transfer);
router.post('/:id/adjust', rbac('INVENTORY_EDIT'), controller.adjust);

export default router;
