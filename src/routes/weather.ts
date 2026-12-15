import { Router } from 'express';
import weatherController from '../controllers/weatherController.js';
import { authenticate } from '../middleware/auth.js';
import { weatherLimiter } from '../middleware/rateLimiter.js';

const router = Router();

router.use(authenticate);
router.use(weatherLimiter);

router.get('/multiple', weatherController.getMultipleWeather);
router.get('/current/:locationId', weatherController.getCurrentWeather);
router.get('/forecast/hourly/:locationId', weatherController.getHourlyForecast);
router.get('/forecast/daily/:locationId', weatherController.getDailyForecast);
router.get('/historical/:locationId', weatherController.getHistoricalWeather);
router.post('/refresh/:locationId', weatherController.refreshWeather);
router.get('/radar/:locationId', weatherController.getRadarImagery);
router.get('/radar/:locationId/tile/:layer/:z/:x/:y', weatherController.getRadarTile);
router.get('/alerts/:locationId', weatherController.getWeatherAlerts);
router.get('/predictions/:locationId', weatherController.getMLPredictions);

export default router;
