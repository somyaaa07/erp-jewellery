import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as controller from '../controllers/saleController.js';

const router = express.Router();
router.use(auth, tenantScope);

// Barcode Lookup & Live Pricing Quotes
router.get('/item/barcode/:barcode', rbac('POS_VIEW'), controller.lookupBarcode);
router.post('/pricing-preview', rbac('POS_VIEW'), controller.previewPricing);

// Checkout & Sales Operations
router.post('/checkout', rbac('POS_BILL'), controller.createSale);
router.post('/', rbac('POS_BILL'), controller.createSale);
router.get('/', rbac('POS_VIEW'), controller.listSales);
router.get('/:id', rbac('POS_VIEW'), controller.getSale);
router.get('/:id/invoice', rbac('POS_VIEW'), controller.getInvoice);

// Returns & Exchanges
router.get('/:id/returnable-items', rbac('POS_VIEW'), controller.getReturnableItems);
router.post('/:id/return', rbac('POS_BILL'), controller.processReturn);
router.get('/:id/returns', rbac('POS_VIEW'), controller.getSaleReturns);

export default router;
