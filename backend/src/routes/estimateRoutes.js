import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as c from '../controllers/estimateController.js';

const router = express.Router();
router.use(auth, tenantScope);
router.get('/', rbac('POS_VIEW'), c.listEstimates);
router.post('/', rbac('POS_BILL'), c.createEstimate);
router.get('/:id', rbac('POS_VIEW'), c.getEstimate);
router.patch('/:id', rbac('POS_BILL'), c.updateEstimate);
router.post('/:id/send', rbac('POS_BILL'), c.sendEstimate);
router.post('/:id/cancel', rbac('POS_BILL'), c.cancelEstimate);
router.post('/:id/requote', rbac('POS_VIEW'), c.requote);
router.post('/:id/convert', rbac('POS_BILL'), c.convertEstimate);
export default router;
