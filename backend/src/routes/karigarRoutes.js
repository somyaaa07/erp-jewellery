import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as c from '../controllers/karigarController.js';

const router = express.Router();
router.use(auth, tenantScope);

router.get('/metal-report', rbac('KARIGAR_VIEW'), c.metalReport);
router.get('/issues', rbac('KARIGAR_VIEW'), c.listIssues);
router.post('/issues', rbac('KARIGAR_EDIT'), c.createIssue);
router.get('/issues/:id', rbac('KARIGAR_VIEW'), c.getIssue);
router.post('/issues/:id/receipts', rbac('KARIGAR_EDIT'), c.createReceipt);
router.post('/issues/:id/close', rbac('KARIGAR_EDIT'), c.closeIssue);
router.get('/piece-issues', rbac('KARIGAR_VIEW'), c.listPieceIssues);
router.post('/piece-issues', rbac('KARIGAR_EDIT'), c.createPieceIssue);
router.post('/piece-issues/:id/return', rbac('KARIGAR_EDIT'), c.returnPieceIssue);

router.post('/', rbac('KARIGAR_EDIT'), c.createKarigar);
router.get('/', rbac('KARIGAR_VIEW'), c.listKarigars);
router.get('/:id', rbac('KARIGAR_VIEW'), c.getKarigar);
router.patch('/:id', rbac('KARIGAR_EDIT'), c.updateKarigar);
router.get('/:id/ledger', rbac('KARIGAR_VIEW'), c.karigarLedger);
router.post('/:id/payments', rbac('KARIGAR_EDIT'), c.addPayment);
router.post('/:id/adjustments', rbac('KARIGAR_EDIT'), c.addAdjustment);

export default router;
