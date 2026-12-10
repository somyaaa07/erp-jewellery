import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as f from '../controllers/salesFinanceController.js';

const router = express.Router();
router.use(auth, tenantScope);
router.get('/:customerId', rbac('POS_VIEW'), f.advanceStatement);
router.post('/:customerId', rbac('POS_BILL'), f.receiveAdvance);
router.post('/:customerId/refund', rbac('POS_BILL'), f.refundAdvance);
export default router;
