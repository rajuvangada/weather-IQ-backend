import { Router } from 'express';
import locationController from '../controllers/locationController.js';
import { authenticate } from '../middleware/auth.js';
import { locationValidator, idParamValidator } from '../utils/validators.js';
import { validate } from '../middleware/errorHandler.js';

const router = Router();

router.use(authenticate);

router.get('/', locationController.getLocations);
router.post('/', locationValidator, validate, locationController.addLocation);
router.get('/search', locationController.searchLocations);
router.get('/detect', locationController.detectLocation);
router.get('/reverse', locationController.reverseGeocode);
router.get('/:id', idParamValidator, validate, locationController.getLocation);
router.put('/:id', idParamValidator, validate, locationController.updateLocation);
router.delete('/:id', idParamValidator, validate, locationController.deleteLocation);
router.put('/:id/set-primary', idParamValidator, validate, locationController.setPrimaryLocation);

export default router;
