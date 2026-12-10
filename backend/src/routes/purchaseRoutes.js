// routes/purchaseRoutes.js
import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as controller from '../controllers/purchaseController.js';
import * as finance from '../controllers/purchaseFinanceController.js';

const router = express.Router();

router.use(auth, tenantScope);

router.post('/', rbac('PURCHASING_EDIT'), controller.createPurchase);
router.get('/', rbac('PURCHASING_VIEW'), controller.listPurchases);
router.patch('/:id/verify-tunch', rbac('PURCHASING_EDIT'), controller.verifyTunch);
router.get('/:id/receipt', rbac('PURCHASING_VIEW'), controller.getPurchaseReceipt);
router.post('/:id/receive-into-inventory', rbac('INVENTORY_EDIT'), controller.receiveIntoInventory);

router.post('/:purchaseId/payments', rbac('PURCHASING_EDIT'), finance.addPayment);
router.post('/:id/receive-metal', rbac('INVENTORY_EDIT'), finance.receiveMetal);
router.post('/:id/returns', rbac('PURCHASING_EDIT'), finance.createReturn);
router.get('/:id/returns', rbac('PURCHASING_VIEW'), finance.listReturns);

export default router;