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
import { unsubscribe } from './controllers/unsubscribeController.js';

// Validate environment variables
validateEnv();

const app = express();
const httpServer = createServer(app);

// Initialize Socket.IO
initSocket(httpServer);

// Middleware
app.use(helmet());
app.use(cors({
    origin: process.env.CLIENT_URL || 'http://localhost:5173',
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

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

const PORT = parseInt(process.env.PORT || '5000');

// Start server
async function startServer(): Promise<void> {
    try {
        // Test database connection
        await testConnection();

        // Connect Redis
        await redis.connect().catch(() => {
            logger.warn('Redis not available, running without cache');
        });

        httpServer.listen(PORT, async () => {
            logger.info(`Server running on port ${PORT}`);
            logger.info(`API: http://localhost:${PORT}/api`);
            logger.info(`WebSocket: ws://localhost:${PORT}`);
            logger.info(`Health: http://localhost:${PORT}/health`);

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

startServer();

export default app;

