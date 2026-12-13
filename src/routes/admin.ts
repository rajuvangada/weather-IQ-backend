import { Router } from 'express';
import adminController from '../controllers/adminController.js';
import { getProviderStatus } from '../routeguard/controllers/routeguardController.js';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin, requireManager } from '../middleware/roleGuard.js';

const router = Router();

router.use(authenticate);

// Strictly Admin-only features
router.get('/users', requireAdmin, adminController.getUsers);
router.get('/users/:id', requireAdmin, adminController.getUser);
router.put('/users/:id', requireAdmin, adminController.updateUser);
router.get('/stats', requireAdmin, adminController.getSystemStats);
router.post('/notifications', requireAdmin, adminController.sendNotification);

router.get('/api-usage', requireAdmin, adminController.getApiUsage);
router.get('/logs', requireAdmin, adminController.getActivityLogs);
router.get('/providers', requireAdmin, getProviderStatus);
router.post('/ml-retrain', requireAdmin, adminController.triggerMlRetrain);
router.get('/ml-metrics', requireAdmin, adminController.getMlMetrics);

export default router;
