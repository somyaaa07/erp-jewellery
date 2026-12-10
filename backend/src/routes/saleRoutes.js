import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as controller from '../controllers/saleController.js';
import * as finance from '../controllers/salesFinanceController.js';

const router = express.Router();
router.use(auth, tenantScope);

router.post('/', rbac('POS_BILL'), controller.createSale);
router.get('/', rbac('POS_VIEW'), controller.listSales);
router.get('/:id', rbac('POS_VIEW'), controller.getSale);
router.get('/:id/invoice', rbac('POS_VIEW'), controller.getInvoice);
router.get('/:id/payments', rbac('POS_VIEW'), finance.listPayments);
router.post('/:id/payments', rbac('POS_BILL'), finance.addPayment);
router.post('/payments/:paymentId/reverse', rbac('POS_BILL'), finance.reversePayment);
router.post('/:id/refunds', rbac('POS_BILL'), finance.refundOverpayment);
router.get('/:id/returns', rbac('POS_VIEW'), finance.listReturns);
router.post('/:id/returns', rbac('POS_BILL'), finance.createReturn);
router.post('/:id/cancel', rbac('POS_BILL'), finance.cancelSale);

export default router;
