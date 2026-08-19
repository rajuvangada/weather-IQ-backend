import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import dotenv from 'dotenv';

dotenv.config();

let io: Server | null = null;

// Initialize Socket.IO server
export function initSocket(httpServer: HttpServer): Server {
    io = new Server(httpServer, {
        cors: {
            origin: process.env.CLIENT_URL || 'http://localhost:5173',
            methods: ['GET', 'POST'],
            credentials: true,
        },
        transports: ['websocket', 'polling'],
    });

    io.on('connection', (socket: Socket) => {
        console.log(`🔌 Client connected: ${socket.id}`);

        // Join user-specific room for personalized notifications
        socket.on('join', (userId: string | number) => {
            socket.join(`user_${userId}`);
            console.log(`User ${userId} joined their room`);
        });

        // Join location room for weather updates
        socket.on('join_location', (locationId: string | number) => {
            socket.join(`location_${locationId}`);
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

