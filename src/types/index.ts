import { Request, Response, NextFunction } from 'express';

// User types
export interface User {
    id: number;
    email: string;
    password: string;
    name: string;
    role: 'user' | 'manager' | 'admin';
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
}

export interface UserPreferences {
    id: number;
    userId: number;
    emailNotifications: boolean;
    pushNotifications: boolean;
    smsNotifications: boolean;
    quietHoursEnabled: boolean;
    quietHoursStart: string | null;
    quietHoursEnd: string | null;
    soundEnabled: boolean;
}

// Location types
export interface Location {
    id: number;
    userId: number;
    locationName: string;
    nickname: string | null;
    city: string;
    state: string | null;
    country: string;
    latitude: string;
    longitude: string;
    timezone: string | null;
    isPrimary: boolean;
    isDeleted: boolean;
    createdAt: Date;
}

// Weather types
export interface WeatherData {
    id: number;
    locationId: number;
    temperature: number;
    feelsLike: number;
    humidity: number;
    pressure: number;
    windSpeed: number;
    windDirection: number;
    visibility: number;
    cloudCover: number;
    uvIndex: number | null;
    aqi: number | null;
    weatherCondition: string;
    weatherDescription: string;
    weatherIcon: string;
    sunrise: Date;
    sunset: Date;
    fetchedAt: Date;
}

export interface WeatherForecast {
    id: number;
    locationId: number;
    forecastType: 'hourly' | 'daily';
    forecastDate: Date;
    temperature: number;
    temperatureHigh: number | null;
    temperatureLow: number | null;
    humidity: number;
    precipitationProb: number;
    windSpeed: number;
    weatherCondition: string;
    weatherIcon: string;
}

// Alert types
export interface AlertRule {
    id: number;
    userId: number;
    locationId: number | null;
    ruleName: string;
    ruleDescription: string | null;
    conditionType: string;
    parameter: string;
    operator: string;
    thresholdValue: number;
    priority: 'critical' | 'high' | 'medium' | 'low' | 'info';
    isActive: boolean;
    cooldownMinutes: number;
    notifyChannels: string;
    createdAt: Date;
}

export interface Alert {
    id: number;
    ruleId: number;
    userId: number;
    locationId: number | null;
    alertTitle: string;
    message: string;
    severity: string;
    weatherData: string | null;
    isRead: boolean;
    acknowledgedAt: Date | null;
    createdAt: Date;
}

// Group types
export interface Group {
    id: number;
    ownerId: number;
    groupName: string;
    description: string | null;
    isDeleted: boolean;
    createdAt: Date;
}

export interface GroupMember {
    id: number;
    groupId: number;
    userId: number;
    role: 'owner' | 'admin' | 'member';
    joinedAt: Date;
}

// API Response types
export interface ApiResponse<T = unknown> {
    success: boolean;
    message?: string;
    data?: T;
    error?: string;
    pagination?: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
    };
}

// Extended Express Request
export interface AuthRequest extends Request {
    user?: User;
}

// Controller function type
export type ControllerFn = (
    req: AuthRequest,
    res: Response,
    next: NextFunction
) => Promise<void> | void;

// Weather API response types
export interface OpenWeatherResponse {
    coord: { lat: number; lon: number };
    weather: Array<{ id: number; main: string; description: string; icon: string }>;
    main: { temp: number; feels_like: number; humidity: number; pressure: number };
    wind: { speed: number; deg: number };
    clouds: { all: number };
    visibility: number;
    sys: { sunrise: number; sunset: number };
    timezone: number;
    name: string;
}

export interface GeocodingResult {
    name: string;
    city: string;
    state?: string;
    country: string;
    latitude: number;
    longitude: number;
}
