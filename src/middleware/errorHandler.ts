import { Request, Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';

interface AppError extends Error {
    statusCode?: number;
    code?: string;
    errors?: Array<{ msg: string; param: string }>;
}

// Global error handler
export const errorHandler = (
    err: AppError,
    req: Request,
    res: Response,
    _next: NextFunction
): void => {
    console.error('Error in errorHandler:', {
        name: err.name,
        message: err.message,
        code: err.code,
        stack: err.stack,
        validationErrors: err.errors
    });

    // Validation errors
    if (err.errors && Array.isArray(err.errors)) {
        res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: err.errors,
        });
        return;
    }

    // JWT errors
    if (err.name === 'JsonWebTokenError') {
        res.status(401).json({
            success: false,
            message: 'Invalid token',
        });
        return;
    }

    if (err.name === 'TokenExpiredError') {
        res.status(401).json({
            success: false,
            message: 'Token expired',
        });
        return;
    }

    // MySQL errors
    if (err.code === 'ER_DUP_ENTRY') {
        res.status(409).json({
            success: false,
            message: 'Duplicate entry. This record already exists.',
        });
        return;
    }

    if (err.code === 'ER_NO_REFERENCED_ROW_2') {
        res.status(400).json({
            success: false,
            message: 'Referenced record does not exist.',
        });
        return;
    }

    // Default error
    const statusCode = err.statusCode || 500;
    const message = err.message || 'Internal server error';

    res.status(statusCode).json({
        success: false,
        message: process.env.NODE_ENV === 'production' ? 'Internal server error' : message,
    });
};

// 404 handler
export const notFoundHandler = (
    req: Request,
    res: Response
): void => {
    res.status(404).json({
        success: false,
        message: `Route ${req.method} ${req.path} not found`,
    });
};

// Async handler wrapper
export const asyncHandler = <T>(
    fn: (req: Request, res: Response, next: NextFunction) => Promise<T>
) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
};

// Validation check middleware
export const validate = (
    req: Request,
    res: Response,
    next: NextFunction
): void => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        console.error('Validation failed:', errors.array());
        res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: errors.array(),
        });
        return;
    }
    next();
};
