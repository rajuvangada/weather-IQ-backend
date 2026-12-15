import { Router } from 'express';
import { planRoute, geocode, saveTrip, getTrip, getPresets, getProviderStatus, explainRoute } from '../controllers/routeguardController.js';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/roleGuard.js';

const router = Router();

// Route planning, geocoding, grounded explanation & presets (publicly accessible for exploration)
router.post('/plan', planRoute);
router.post('/explain', explainRoute);
router.get('/geocode', geocode);
router.get('/presets', getPresets);
router.get('/admin/providers', authenticate, requireAdmin, getProviderStatus);
router.get('/providers', authenticate, requireAdmin, getProviderStatus);

// Saved trips management (requires authentication)
router.post('/trips', authenticate, saveTrip);
router.get('/trips/:id', authenticate, getTrip);

export default router;
