import { Router } from 'express';
import notificationController from '../controllers/notificationController.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

router.use(authenticate);

router.get('/', notificationController.getNotifications);
router.get('/unread', notificationController.getUnreadCount);
router.get('/stats', notificationController.getNotificationStats);
router.get('/:id', notificationController.getNotification);
router.post('/test', notificationController.sendTestNotification);

export default router;
