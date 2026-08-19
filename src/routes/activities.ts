import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import {
    getActivities,
    createActivity,
    getActivity,
    updateActivity,
    deleteActivity,
    checkWeatherSuitability,
    getRecommendations,
} from '../controllers/activityController.js';

const router = Router();

// All routes require authentication
router.use(authenticate);

// Activity CRUD
router.get('/', getActivities);
router.post('/', createActivity);
router.get('/recommendations', getRecommendations);
router.get('/:id', getActivity);
router.put('/:id', updateActivity);
router.delete('/:id', deleteActivity);
router.post('/:id/check-weather', checkWeatherSuitability);

export default router;
