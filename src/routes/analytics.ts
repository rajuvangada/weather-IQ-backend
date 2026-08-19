import { Router } from 'express';
import analyticsController from '../controllers/analyticsController.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

router.use(authenticate);

router.get('/dashboard', analyticsController.getDashboardStats);
router.get('/weather-trends/:locationId', analyticsController.getWeatherTrends);
router.get('/alert-stats', analyticsController.getAlertStats);
router.get('/prediction-accuracy', analyticsController.getPredictionAccuracy);
router.get('/location-comparison', analyticsController.getLocationComparison);
router.post('/export', analyticsController.exportWeatherData);

export default router;
