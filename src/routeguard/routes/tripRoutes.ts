import { Router } from 'express';
import { tripController } from '../controllers/tripController.js';
import { authenticate } from '../../middleware/auth.js';

const router = Router();

// Blueprint §8.4 E3: POST /api/trips
router.post('/', authenticate, (req, res) => tripController.createTrip(req, res));

// Blueprint §8.4 E4: GET /api/trips
router.get('/', authenticate, (req, res) => tripController.listTrips(req, res));

// Blueprint §8.4 E5: GET /api/trips/:id
router.get('/:id', authenticate, (req, res) => tripController.getTrip(req, res));

// Blueprint §8.4 E6: PATCH /api/trips/:id
router.patch('/:id', authenticate, (req, res) => tripController.updateTrip(req, res));

// Blueprint §8.4 E7: DELETE /api/trips/:id
router.delete('/:id', authenticate, (req, res) => tripController.deleteTrip(req, res));

// Blueprint §8.4 E8: POST /api/trips/:id/reassess
router.post('/:id/reassess', authenticate, (req, res) => tripController.reassessTrip(req, res));

// Task A4 / Blueprint §6: DELETE /api/trips/me/data (and mounted at /api/me/data)
router.delete('/me/data', authenticate, (req, res) => tripController.deleteUserData(req, res));

export default router;
