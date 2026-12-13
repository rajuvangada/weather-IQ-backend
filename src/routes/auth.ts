import { Router } from 'express';
import authController from '../controllers/authController.js';
import { authLimiter } from '../middleware/rateLimiter.js';
import { authenticate } from '../middleware/auth.js';
import { registerValidator, loginValidator, emailOtpSendValidator, emailOtpVerifyValidator, smsOtpSendValidator, smsOtpVerifyValidator } from '../utils/validators.js';
import { validate } from '../middleware/errorHandler.js';

const router = Router();

// Public routes
router.post('/register', authLimiter, registerValidator, validate, authController.register);
router.post('/register/send-email-otp', authLimiter, emailOtpSendValidator, validate, authController.sendEmailOtp);
router.post('/register/send-sms-otp', authLimiter, smsOtpSendValidator, validate, authController.sendSmsOtp);
router.post('/register/verify-email-otp', authLimiter, emailOtpVerifyValidator, validate, authController.verifyEmailOtp);
router.post('/register/verify-sms-otp', authLimiter, smsOtpVerifyValidator, validate, authController.verifySmsOtp);
router.post('/register/complete', authLimiter, registerValidator, validate, authController.completeRegistration);
router.post('/login', authLimiter, loginValidator, validate, authController.login);
router.post('/google', authLimiter, authController.googleAuth);
router.post('/firebase', authLimiter, authController.googleAuth);
router.post('/forgot-password', authLimiter, authController.forgotPassword);
router.post('/reset-password', authLimiter, authController.resetPassword);

// Protected routes
router.get('/profile', authenticate, authController.getProfile);
router.put('/profile', authenticate, authController.updateProfile);
router.put('/preferences', authenticate, authController.updatePreferences);
router.put('/change-password', authenticate, authController.changePassword);
router.post('/logout', authenticate, authController.logout);
router.put('/fcm-token', authenticate, authController.saveFcmToken);

export default router;
