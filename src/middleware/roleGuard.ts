import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types/index.js';

export const requireAdmin = (
    req: AuthRequest,
    res: Response,
    next: NextFunction
): void => {
    if (!req.user || req.user.role !== 'admin') {
        res.status(403).json({
            success: false,
            message: 'Access denied. Admin privileges required.',
        });
        return;
    }
    next();
};

export const requireManager = (
    req: AuthRequest,
    res: Response,
    next: NextFunction
): void => {
    if (!req.user || !['admin', 'manager'].includes(req.user.role)) {
        res.status(403).json({
            success: false,
            message: 'Access denied. Manager privileges required.',
        });
        return;
    }
    next();
};

export const requireUser = (
    req: AuthRequest,
    res: Response,
    next: NextFunction
): void => {
    if (!req.user) {
        res.status(403).json({
            success: false,
            message: 'Access denied. User access required.',
        });
        return;
    }
    next();
};
