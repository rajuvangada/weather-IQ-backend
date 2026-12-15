import { Router } from 'express';
import { planRoute, geocode, saveTrip, getTrip, getPresets, getProviderStatus } from '../controllers/routeguardController.js';
import { authenticate } from '../../middleware/auth.js';
import { requireAdmin } from '../../middleware/roleGuard.js';

const router = Router();

// Route planning, geocoding & presets (publicly accessible for exploration)
router.post('/plan', planRoute);
router.get('/geocode', geocode);
router.get('/presets', getPresets);
router.get('/admin/providers', authenticate, requireAdmin, getProviderStatus);
router.get('/providers', authenticate, requireAdmin, getProviderStatus);

// Saved trips management (requires authentication)
router.post('/trips', authenticate, saveTrip);
router.get('/trips/:id', authenticate, getTrip);

export default router;
