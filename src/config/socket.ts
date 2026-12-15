import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { eq, and } from 'drizzle-orm';
import { db } from './database.js';
import { users, locations } from '../models/index.js';
import { getJwtSecret } from './envValidator.js';

dotenv.config();

let io: Server | null = null;

function extractSocketToken(socket: Socket): string | null {
    const authToken = socket.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken.trim()) {
        return authToken.replace(/^Bearer\s+/i, '').trim();
    }
    const headerAuth = socket.handshake.headers?.authorization;
    if (typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')) {
        return headerAuth.slice(7).trim();
    }
    const queryToken = socket.handshake.query?.token;
    if (typeof queryToken === 'string' && queryToken.trim()) {
        return queryToken.trim();
    }
    return null;
}

// Initialize Socket.IO server with strict JWT handshake authentication
export function initSocket(httpServer: HttpServer): Server {
    io = new Server(httpServer, {
        cors: {
            origin: process.env.CLIENT_URL || 'http://localhost:5173',
            methods: ['GET', 'POST'],
            credentials: true,
        },
        transports: ['websocket', 'polling'],
    });

    io.use(async (socket, next) => {
        try {
            const token = extractSocketToken(socket);
            if (!token) {
                next(new Error('Authentication required'));
                return;
            }

            const decoded = jwt.verify(token, getJwtSecret()) as { userId?: number };
            if (!decoded || typeof decoded.userId !== 'number') {
                next(new Error('Invalid token'));
                return;
            }

            const [user] = await db
                .select({ id: users.id, role: users.role, isActive: users.isActive })
                .from(users)
                .where(eq(users.id, decoded.userId))
                .limit(1);

            if (!user || !user.isActive) {
                next(new Error('Account not found or deactivated'));
                return;
            }

            socket.data.userId = user.id;
            socket.data.role = user.role;
            next();
        } catch {
            next(new Error('Authentication failed'));
        }
    });

    io.on('connection', (socket: Socket) => {
        const userId: number = socket.data.userId;
        socket.join(`user_${userId}`);
        console.log(`🔌 Client connected: ${socket.id} (user ${userId})`);

        // Only allow joining the authenticated user's own room
        socket.on('join', (requestedUserId: string | number) => {
            if (Number(requestedUserId) !== userId) {
                socket.emit('error', { message: 'Forbidden room access' });
                return;
            }
            socket.join(`user_${userId}`);
        });

        // Verify ownership before subscribing to location updates
        socket.on('join_location', async (requestedLocationId: string | number) => {
            const locationId = Number(requestedLocationId);
            if (!Number.isInteger(locationId) || locationId <= 0) {
                return;
            }
            try {
                const [loc] = await db
                    .select({ id: locations.id })
                    .from(locations)
                    .where(
                        and(
                            eq(locations.id, locationId),
                            eq(locations.userId, userId),
                            eq(locations.isDeleted, false)
                        )
                    )
                    .limit(1);

                if (!loc) {
                    socket.emit('error', { message: 'Forbidden location subscription' });
                    return;
                }
                socket.join(`location_${locationId}`);
            } catch {
                // Ignore transient DB failures during room subscription
            }
        });

        socket.on('disconnect', () => {
            console.log(`🔌 Client disconnected: ${socket.id}`);
        });
    });

    console.log('✅ Socket.IO initialized');
    return io;
}

// Get Socket.IO instance
export function getIO(): Server {
    if (!io) {
        throw new Error('Socket.IO not initialized');
    }
    return io;
}

// Emit weather update to a location room
export function emitWeatherUpdate(locationId: number, weatherData: unknown): void {
    if (io) {
        io.to(`location_${locationId}`).emit('weather_update', {
            locationId,
            weather: weatherData,
        });
    }
}

// Emit alert to a specific user
export function emitAlert(userId: number, alert: unknown): void {
    if (io) {
        io.to(`user_${userId}`).emit('new_alert', alert);
    }
}

// Emit notification to a specific user
export function emitNotification(userId: number, notification: unknown): void {
    if (io) {
        io.to(`user_${userId}`).emit('notification', notification);
    }
}

// Emit alert dismissal to a user
export function emitAlertDismissed(userId: number, alertId: number): void {
    if (io) {
        io.to(`user_${userId}`).emit('alert_dismissed', { alertId });
    }
}

// Emit forecast update to a location room
export function emitForecastUpdate(locationId: number, forecastData: unknown): void {
    if (io) {
        io.to(`location_${locationId}`).emit('forecast_update', {
            locationId,
            forecast: forecastData,
        });
    }
}

