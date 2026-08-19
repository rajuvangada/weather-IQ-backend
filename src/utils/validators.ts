import { body, param, query } from 'express-validator';

// Auth validators
export const registerValidator = [
    body('email')
        .isEmail()
        .withMessage('Please provide a valid email')
        .normalizeEmail(),
    body('password')
        .isLength({ min: 8 })
        .withMessage('Password must be at least 8 characters'),
    body('name')
        .trim()
        .isLength({ min: 2, max: 100 })
        .withMessage('Name must be between 2 and 100 characters'),
    body('phoneNumber')
        .optional()
        .trim()
        .matches(/^\+?\d{10,15}$/)
        .withMessage('Please provide a valid phone number'),
];

export const emailOtpSendValidator = [
    body('email')
        .isEmail()
        .withMessage('Please provide a valid email')
        .normalizeEmail(),
];

export const emailOtpVerifyValidator = [
    body('email')
        .isEmail()
        .withMessage('Please provide a valid email')
        .normalizeEmail(),
    body('otp')
        .trim()
        .isLength({ min: 6, max: 6 })
        .isNumeric()
        .withMessage('OTP must be a 6-digit code'),
];

export const smsOtpSendValidator = [
    body('phoneNumber')
        .trim()
        .matches(/^\+?\d{10,15}$/)
        .withMessage('Please provide a valid phone number'),
    body('name')
        .optional()
        .trim()
        .isLength({ min: 2, max: 100 }),
];

export const smsOtpVerifyValidator = [
    body('phoneNumber')
        .trim()
        .matches(/^\+?\d{10,15}$/)
        .withMessage('Please provide a valid phone number'),
    body('otp')
        .trim()
        .isLength({ min: 6, max: 6 })
        .isNumeric()
        .withMessage('OTP must be a 6-digit code'),
];

export const loginValidator = [
    body('email')
        .isEmail()
        .withMessage('Please provide a valid email')
        .normalizeEmail(),
    body('password')
        .notEmpty()
        .withMessage('Password is required'),
];

// Location validators
export const locationValidator = [
    body('locationName')
        .trim()
        .isLength({ min: 1, max: 255 })
        .withMessage('Location name is required'),
    body('city')
        .trim()
        .isLength({ min: 1, max: 100 })
        .withMessage('City is required'),
    body('country')
        .trim()
        .isLength({ min: 1, max: 100 })
        .withMessage('Country is required'),
    body('latitude')
        .isFloat({ min: -90, max: 90 })
        .withMessage('Valid latitude is required'),
    body('longitude')
        .isFloat({ min: -180, max: 180 })
        .withMessage('Valid longitude is required'),
];

// Alert rule validators
// Alert rule validators
export const alertRuleValidator = [
    body('ruleName')
        .trim()
        .isLength({ min: 1, max: 100 })
        .withMessage('Rule name is required'),
    body('parameter')
        .isIn(['temperature', 'humidity', 'windSpeed', 'uvIndex', 'aqi', 'precipitation'])
        .withMessage('Invalid parameter type'),
    body('operator')
        .isIn(['>', '<', '=', 'gt', 'lt', 'eq', 'gte', 'lte'])
        .withMessage('Invalid operator'),
    body('thresholdValue')
        .isNumeric()
        .withMessage('Threshold value must be a number'),
    body('priority')
        .isIn(['critical', 'high', 'medium', 'low', 'info'])
        .withMessage('Invalid priority'),
];

export const alertTestValidator = [
    body('parameter')
        .isIn(['temperature', 'humidity', 'windSpeed', 'uvIndex', 'aqi', 'precipitation'])
        .withMessage('Invalid parameter type'),
    body('operator')
        .isIn(['>', '<', '=', 'gt', 'lt', 'eq', 'gte', 'lte'])
        .withMessage('Invalid operator'),
    body('thresholdValue')
        .isNumeric()
        .withMessage('Threshold value must be a number'),
    // ruleName is NOT required for testing
];

// ID parameter validator
export const idParamValidator = [
    param('id')
        .isInt({ min: 1 })
        .withMessage('Valid ID is required'),
];

// Pagination validators
export const paginationValidator = [
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Page must be a positive integer'),
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('Limit must be between 1 and 100'),
];
