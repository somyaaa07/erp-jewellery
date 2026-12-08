import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as controller from '../controllers/taxSettingsController.js';

const router = express.Router();
router.use(auth, tenantScope);

router.get('/', rbac('ACCOUNTING_VIEW'), controller.getTaxSettings);
router.put('/', rbac('ACCOUNTING_EDIT'), controller.updateTaxSettings);

export default router;
