/**
 * Structured Logger
 * Provides consistent logging with request correlation and log levels
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LogEntry {
    timestamp: string;
    level: LogLevel;
    message: string;
    requestId?: string;
    userId?: number;
    data?: Record<string, unknown>;
}

const LOG_LEVELS: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
};

const currentLevel = (process.env.LOG_LEVEL as LogLevel) ||
    (process.env.NODE_ENV === 'production' ? 'info' : 'debug');

class Logger {
    private requestId?: string;
    private userId?: number;

    constructor(requestId?: string, userId?: number) {
        this.requestId = requestId;
        this.userId = userId;
    }

    private shouldLog(level: LogLevel): boolean {
        return LOG_LEVELS[level] >= LOG_LEVELS[currentLevel];
    }

    private formatLog(level: LogLevel, message: string, data?: Record<string, unknown>): LogEntry {
        return {
            timestamp: new Date().toISOString(),
            level,
            message,
            requestId: this.requestId,
            userId: this.userId,
            data,
        };
    }

    private output(entry: LogEntry): void {
        const isProduction = process.env.NODE_ENV === 'production';

        if (isProduction) {
            // JSON format for production (easier to parse by log aggregators)
            console.log(JSON.stringify(entry));
        } else {
            // Pretty format for development
            const prefix = entry.requestId ? `[${entry.requestId}]` : '';
            const userPrefix = entry.userId ? `[user:${entry.userId}]` : '';
            const levelColor = {
                debug: '\x1b[36m', // Cyan
                info: '\x1b[32m',  // Green
                warn: '\x1b[33m', // Yellow
                error: '\x1b[31m', // Red
            }[entry.level];
            const reset = '\x1b[0m';

            console.log(
                `${entry.timestamp} ${levelColor}${entry.level.toUpperCase()}${reset} ${prefix}${userPrefix} ${entry.message}`,
                entry.data ? entry.data : ''
            );
        }
    }

    debug(message: string, data?: Record<string, unknown>): void {
        if (this.shouldLog('debug')) {
            this.output(this.formatLog('debug', message, data));
        }
    }

    info(message: string, data?: Record<string, unknown>): void {
        if (this.shouldLog('info')) {
            this.output(this.formatLog('info', message, data));
        }
    }

    warn(message: string, data?: Record<string, unknown>): void {
        if (this.shouldLog('warn')) {
            this.output(this.formatLog('warn', message, data));
        }
    }

    error(message: string, data?: Record<string, unknown>): void {
        if (this.shouldLog('error')) {
            this.output(this.formatLog('error', message, data));
        }
    }

    child(requestId?: string, userId?: number): Logger {
        return new Logger(requestId || this.requestId, userId || this.userId);
    }
}

// Default logger instance
export const logger = new Logger();

// Factory function to create contextual loggers
export function createLogger(requestId?: string, userId?: number): Logger {
    return new Logger(requestId, userId);
}

export default logger;
