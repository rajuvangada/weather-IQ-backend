import { Response } from 'express';
import crypto from 'crypto';
import { ApiResponse } from '../types/index.js';

// Success response helper
export function successResponse<T>(
    res: Response,
    data: T,
    message: string = 'Success',
    statusCode: number = 200
): void {
    const response: ApiResponse<T> = {
        success: true,
        message,
        data,
    };
    console.log('DEBUG: successResponse sending status', statusCode);
    res.status(statusCode).json(response);
}

// Error response helper
export function errorResponse(
    res: Response,
    message: string = 'Error',
    statusCode: number = 400
): void {
    const response: ApiResponse = {
        success: false,
        message,
    };
    res.status(statusCode).json(response);
}

// Pagination helper
export interface PaginationParams {
    page?: number | string;
    limit?: number | string;
}

export interface PaginationResult {
    page: number;
    limit: number;
    offset: number;
}

export function getPagination(params: PaginationParams): PaginationResult {
    const page = Math.max(1, parseInt(String(params.page || 1)));
    const limit = Math.min(100, Math.max(1, parseInt(String(params.limit || 10))));
    const offset = (page - 1) * limit;
    return { page, limit, offset };
}

// Temperature conversion
export function celsiusToFahrenheit(celsius: number): number {
    return (celsius * 9) / 5 + 32;
}

export function fahrenheitToCelsius(fahrenheit: number): number {
    return ((fahrenheit - 32) * 5) / 9;
}

// Wind speed conversion (m/s to km/h)
export function msToKmh(ms: number): number {
    return ms * 3.6;
}

// Date formatting
export function formatDate(date: Date): string {
    return date.toISOString().split('T')[0];
}

export function formatDateTime(date: Date): string {
    return date.toISOString();
}

// Check if current time is within quiet hours
export function isQuietHours(
    start: string | null | undefined,
    end: string | null | undefined
): boolean {
    if (!start || !end) return false;

    const now = new Date();
    const currentHour = now.getHours();
    const currentMinute = now.getMinutes();
    const currentTime = currentHour * 60 + currentMinute;

    const [startHour, startMinute] = start.split(':').map(Number);
    const [endHour, endMinute] = end.split(':').map(Number);
    const startTime = startHour * 60 + startMinute;
    const endTime = endHour * 60 + endMinute;

    if (startTime <= endTime) {
        return currentTime >= startTime && currentTime <= endTime;
    } else {
        return currentTime >= startTime || currentTime <= endTime;
    }
}

// Generate random token
export function generateToken(length: number = 32): string {
    return crypto.randomBytes(length).toString('hex');
}

// Sanitize object (remove undefined/null values)
export function sanitizeObject<T extends Record<string, unknown>>(
    obj: T
): Partial<T> {
    return Object.entries(obj).reduce((acc, [key, value]) => {
        if (value !== undefined && value !== null) {
            acc[key as keyof T] = value as T[keyof T];
        }
        return acc;
    }, {} as Partial<T>);
}

// Delay helper
export function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
