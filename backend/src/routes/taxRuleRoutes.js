import express from 'express';
import auth from '../middlewares/auth.js';
import tenantScope from '../middlewares/tenantScope.js';
import rbac from '../middlewares/rbac.js';
import * as c from '../controllers/taxRuleController.js';

const router = express.Router();
router.use(auth, tenantScope);
router.get('/', rbac('POS_VIEW'), c.listRules);
router.post('/', rbac('RATE_LOCK'), c.createRule);
router.patch('/:id', rbac('RATE_LOCK'), c.updateRule);
export default router;
