import { Router } from 'express';
import alertController from '../controllers/alertController.js';
import { authenticate } from '../middleware/auth.js';
import { alertRuleValidator, alertTestValidator, idParamValidator } from '../utils/validators.js';
import { validate } from '../middleware/errorHandler.js';

const router = Router();

router.use(authenticate);

// Alert rules
router.get('/rules', alertController.getRules);
router.get('/rules/templates', alertController.getRuleTemplates);
router.post('/rules', alertRuleValidator, validate, alertController.createRule);
router.get('/rules/:id', idParamValidator, validate, alertController.getRule);
router.put('/rules/:id', idParamValidator, validate, alertController.updateRule);
router.delete('/rules/:id', idParamValidator, validate, alertController.deleteRule);
router.put('/rules/:id/toggle', idParamValidator, validate, alertController.toggleRule);

// Alerts
router.get('/', alertController.getAlerts);
router.get('/active', alertController.getActiveAlerts);
router.put('/:id/acknowledge', idParamValidator, validate, alertController.acknowledgeAlert);
router.delete('/:id', idParamValidator, validate, alertController.dismissAlert);
router.post('/dismiss-all', alertController.dismissAllAlerts);
router.post('/rules/test', alertTestValidator, validate, alertController.testRule);
router.get('/history', alertController.getAlertHistory);

export default router;
