import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { createServer } from 'http';
import dotenv from 'dotenv';

// Load environment variables first
dotenv.config();

import { validateEnv } from './config/envValidator.js';
import { testConnection } from './config/database.js';
import { initSocket } from './config/socket.js';
import './config/firebase.js';
import { redis } from './config/redis.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { apiLimiter } from './middleware/rateLimiter.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { logger } from './utils/logger.js';

// Routes
import authRoutes from './routes/auth.js';
import locationRoutes from './routes/locations.js';
import weatherRoutes from './routes/weather.js';
import alertRoutes from './routes/alerts.js';
import notificationRoutes from './routes/notifications.js';
import analyticsRoutes from './routes/analytics.js';
import groupRoutes from './routes/groups.js';
import adminRoutes from './routes/admin.js';
import activityRoutes from './routes/activities.js';
import routeguardRoutes from './routeguard/routes/routeguardRoutes.js';
import tripRoutes from './routeguard/routes/tripRoutes.js';
import monitoringRoutes from './routeguard/routes/monitoringRoutes.js';
import { tripController } from './routeguard/controllers/tripController.js';
import { authenticate } from './middleware/auth.js';
import { geocode } from './routeguard/controllers/routeguardController.js';
import {
    assertTestDatabase,
    describeDatabaseIdentity,
    requireTestDatabase,
} from './config/databaseIdentity.js';
import { unsubscribe } from './controllers/unsubscribeController.js';

// Validate environment variables
validateEnv();

const app = express();
const httpServer = createServer(app);

// Initialize Socket.IO
initSocket(httpServer);

// Middleware
app.use(helmet({
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
}));
const allowedOrigins = new Set([
    process.env.CLIENT_URL || 'http://localhost:5173',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
]);
app.use(cors({
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin)) {
            callback(null, true);
        } else {
            callback(new Error(`CORS origin denied: ${origin}`));
        }
    },
    credentials: true,
}));
app.use(requestIdMiddleware); // Add request ID for tracing
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(apiLimiter);

// Enhanced Health check
app.get('/health', async (_req, res) => {
    const health: Record<string, unknown> = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        version: process.env.npm_package_version || '1.0.0',
        uptime: process.uptime(),
        environment: process.env.NODE_ENV || 'development',
    };

    // Check database connectivity
    try {
        const pool = (await import('./config/database.js')).default;
        const connection = await pool.getConnection();
        connection.release();
        health.database = 'connected';
    } catch {
        health.database = 'disconnected';
        health.status = 'degraded';
    }

    // Check Redis connectivity
    try {
        health.redis = redis.status === 'ready' ? 'connected' : 'disconnected';
    } catch {
        health.redis = 'disconnected';
    }

    // Check ML service
    try {
        const mlUrl = process.env.ML_SERVICE_URL || 'http://localhost:5001';
        const response = await fetch(`${mlUrl}/health`);
        health.mlService = response.ok ? 'connected' : 'disconnected';
    } catch {
        health.mlService = 'disconnected';
    }

    const statusCode = health.status === 'ok' ? 200 : 503;
    res.status(statusCode).json(health);
});

// Public Unsubscribe Route
app.get('/unsubscribe', unsubscribe);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/locations', locationRoutes);
app.use('/api/weather', weatherRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/activities', activityRoutes);
// Monitoring routes are mounted BEFORE tripRoutes: Express matches in order,
// and tripRoutes declares a generic `/:id`, which would otherwise capture
// requests destined for `/:id/monitoring`.
app.use('/api/trips', monitoringRoutes);
app.use('/api/trips', tripRoutes);
app.delete('/api/me/data', authenticate, (req, res) => tripController.deleteUserData(req, res));
app.use('/api/routeguard', routeguardRoutes);
app.use('/api/routes', routeguardRoutes);
app.get('/api/geocode', geocode);

/**
 * Audit preflight.
 *
 * Reports the database this server is actually attached to, so an audit script
 * or browser run can verify it is talking to an isolated database BEFORE it
 * writes anything. Read-only, no auth: it discloses a database name, which is
 * already implied by any successful API response and is not a secret.
 *
 * See src/config/databaseIdentity.ts for why this exists — the Jest guard does
 * not cover HTTP or browser workflows.
 */
app.get('/api/audit/identity', async (_req, res) => {
    try {
        const identity = await describeDatabaseIdentity();
        res.json({ success: true, data: identity });
    } catch (error) {
        res.status(503).json({
            success: false,
            error: { code: 'IDENTITY_UNAVAILABLE', message: (error as Error).message },
        });
    }
});

/**
 * The guard itself. Any audit workflow that writes must be able to reach a
 * route that refuses when the server is not isolated; this one exists so the
 * refusal is observable and testable.
 */
app.post('/api/audit/preflight', requireTestDatabase('audit preflight'), (_req, res) => {
    res.json({ success: true, message: 'Database is isolated; writes are permitted.' });
});

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

const PORT = parseInt(process.env.PORT || '5000');

// Start server
async function startServer(): Promise<void> {
    try {
        // Test database connection
        await testConnection();

        /**
         * Audit-mode startup guard.
         *
         * When AUDIT_MODE is set the server exists to serve an audit or test
         * workflow, so it must refuse to come up against anything but an
         * isolated database. Fail-closed and fatal: a server that logs a
         * warning and continues would still accept the writes this guard
         * exists to prevent.
         */
        if (process.env.AUDIT_MODE) {
            const identity = await assertTestDatabase('server startup (AUDIT_MODE)');
            logger.info(
                `Audit mode: database "${identity.database}" is isolated. ` +
                    'Write-capable audit endpoints are enabled.',
            );
        }

        // Connect Redis
        await redis.connect().catch(() => {
            logger.warn('Redis not available, running without cache');
        });

        httpServer.listen(PORT, async () => {
            logger.info(`Server running on port ${PORT}`);
            logger.info(`API: http://localhost:${PORT}/api`);
            logger.info(`WebSocket: ws://localhost:${PORT}`);
            logger.info(`Health: http://localhost:${PORT}/health`);

            // Initialize the Bull notification queue. Without this the queue
            // stays null and addNotification() silently falls back to
            // synchronous inline processing, so the configured retry/backoff
            // never applies. Non-fatal: falls back to synchronous delivery.
            try {
                const { notificationQueue } = await import('./services/notificationQueue.js');
                await notificationQueue.initialize();
            } catch (err) {
                logger.warn('Notification queue failed to initialise, using synchronous delivery', {
                    error: (err as Error).message,
                });
            }

            // RouteGuard delivery worker (D-1 option A): a second Bull job
            // type that drains committed queued delivery rows. Started after
            // the legacy queue so both share one Redis connection pool.
            try {
                const { deliveryJob } = await import('./routeguard/jobs/deliveryJob.js');
                await deliveryJob.initialize();
                await deliveryJob.startSchedule();
            } catch (err) {
                logger.warn('RouteGuard delivery worker failed to start', {
                    error: (err as Error).message,
                });
            }

            // Start background scheduler
            try {
                const { scheduler } = await import('./services/scheduler.js');
                scheduler.start();
            } catch (err) {
                logger.warn('Scheduler failed to start', { error: (err as Error).message });
            }
        });
    } catch (error) {
        logger.error('Failed to start server', { error: (error as Error).message });
        process.exit(1);
    }
}

/**
 * Graceful shutdown. Previously absent, so scheduler intervals and the Bull
 * queue connection were abandoned on exit: in-flight notification jobs could
 * be lost and Redis connections left open.
 */
async function shutdown(signal: string): Promise<void> {
    logger.info(`Received ${signal}, shutting down`);

    try {
        const { scheduler } = await import('./services/scheduler.js');
        scheduler.stop();
    } catch {
        // scheduler may never have started
    }

    try {
        const { notificationQueue } = await import('./services/notificationQueue.js');
        await notificationQueue.close();
    } catch {
        // queue may never have initialised
    }

    try {
        const { deliveryJob } = await import('./routeguard/jobs/deliveryJob.js');
        await deliveryJob.stop();
    } catch {
        // delivery worker may never have started
    }

    httpServer.close(() => {
        logger.info('HTTP server closed');
        process.exit(0);
    });

    // Do not hang forever on a stuck connection.
    setTimeout(() => process.exit(1), 10_000).unref();
}

if (process.env.NODE_ENV !== 'test') {
    startServer();
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
}

export default app;

