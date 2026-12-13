import { Router } from 'express';
import { monitoringController } from '../controllers/monitoringController.js';
import { deliveryController } from '../controllers/deliveryController.js';
import { authenticate } from '../../middleware/auth.js';

/**
 * Phase 4 monitoring endpoints. Mounted at /api/trips (see app.ts), so the
 * effective paths are:
 *   POST /api/trips/:id/monitoring/start
 *   POST /api/trips/:id/monitoring/stop
 *   GET  /api/trips/:id/monitoring
 *   POST /api/trips/:id/monitoring/position
 *
 * Declared before tripRoutes' `/:id` handlers so the more specific
 * `/monitoring` segment cannot be swallowed by a generic `/:id` match.
 */
const router = Router();

// Alert delivery routes. Declared BEFORE the `/:id/monitoring` routes so the
// literal `/alerts` prefix is never matched as a trip id.
router.get('/alerts/pending', authenticate, (req, res) =>
  deliveryController.pending(req, res),
);

router.post('/alerts/:eventId/acknowledge', authenticate, (req, res) =>
  deliveryController.acknowledge(req, res),
);

router.get('/alerts/:eventId/delivery', authenticate, (req, res) =>
  deliveryController.status(req, res),
);

router.post('/:id/monitoring/start', authenticate, (req, res) =>
  monitoringController.start(req, res),
);

router.post('/:id/monitoring/stop', authenticate, (req, res) =>
  monitoringController.stop(req, res),
);

router.get('/:id/monitoring', authenticate, (req, res) =>
  monitoringController.status(req, res),
);

router.post('/:id/monitoring/position', authenticate, (req, res) =>
  monitoringController.position(req, res),
);

export default router;
