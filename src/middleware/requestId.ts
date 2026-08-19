/**
 * Request ID Middleware
 * Generates unique request IDs for tracing and logging
 */

import { Request, Response, NextFunction } from 'express';
import { createLogger } from '../utils/logger.js';

declare global {
    namespace Express {
        interface Request {
            requestId: string;
            logger: ReturnType<typeof createLogger>;
        }
    }
}

function generateRequestId(): string {
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substring(2, 8);
    return `${timestamp}-${random}`;
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
    // Use existing X-Request-ID header or generate new one
    const requestId = (req.headers['x-request-id'] as string) || generateRequestId();

    req.requestId = requestId;
    req.logger = createLogger(requestId);

    // Add request ID to response headers
    res.setHeader('X-Request-ID', requestId);

    // Log incoming request
    req.logger.info(`${req.method} ${req.path}`, {
        query: req.query,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
    });

    // Log response when finished
    res.on('finish', () => {
        req.logger.info(`Response sent`, {
            statusCode: res.statusCode,
            contentLength: res.get('Content-Length'),
        });
    });

    next();
}

export default requestIdMiddleware;
