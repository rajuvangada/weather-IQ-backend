// HTTP Status Codes
export const HTTP_STATUS = {
    OK: 200,
    CREATED: 201,
    NO_CONTENT: 204,
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    CONFLICT: 409,
    TOO_MANY_REQUESTS: 429,
    INTERNAL_SERVER_ERROR: 500,
} as const;

// User Roles
export const USER_ROLES = {
    USER: 'user',
    MANAGER: 'manager',
    ADMIN: 'admin',
} as const;

export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];

// Alert Priorities
export const ALERT_PRIORITIES = {
    CRITICAL: 'critical',
    HIGH: 'high',
    MEDIUM: 'medium',
    LOW: 'low',
    INFO: 'info',
} as const;

export type AlertPriority = (typeof ALERT_PRIORITIES)[keyof typeof ALERT_PRIORITIES];

// Weather Icons mapping
export const WEATHER_ICONS: Record<string, string> = {
    '01d': '☀️',
    '01n': '🌙',
    '02d': '⛅',
    '02n': '☁️',
    '03d': '☁️',
    '03n': '☁️',
    '04d': '☁️',
    '04n': '☁️',
    '09d': '🌧️',
    '09n': '🌧️',
    '10d': '🌦️',
    '10n': '🌧️',
    '11d': '⛈️',
    '11n': '⛈️',
    '13d': '🌨️',
    '13n': '🌨️',
    '50d': '🌫️',
    '50n': '🌫️',
};

// Notification Channels
export const NOTIFICATION_CHANNELS = {
    EMAIL: 'email',
    SMS: 'sms',
    PUSH: 'push',
    IN_APP: 'in_app',
    WEBHOOK: 'webhook',
} as const;

// Cache TTL (in seconds)
export const CACHE_TTL = {
    WEATHER_CURRENT: 300, // 5 minutes
    WEATHER_FORECAST: 1800, // 30 minutes
    USER_PROFILE: 3600, // 1 hour
    LOCATIONS: 1800, // 30 minutes
} as const;

// API Endpoints
export const API_ENDPOINTS = {
    OPENWEATHERMAP: {
        BASE_URL: 'https://api.openweathermap.org/data/2.5',
        CURRENT: '/weather',
        FORECAST: '/forecast',
        ONECALL: '/data/3.0/onecall',
        AIR_POLLUTION: '/air_pollution',
        GEO_DIRECT: 'https://api.openweathermap.org/geo/1.0/direct',
        GEO_REVERSE: 'https://api.openweathermap.org/geo/1.0/reverse',
    },
} as const;

// Operators for alert rules
export const OPERATORS: Record<string, string> = {
    gt: '>',
    gte: '>=',
    lt: '<',
    lte: '<=',
    eq: '=',
    neq: '!=',
};

// Activity types for logging
export const ACTIVITY_TYPES = {
    LOGIN: 'login',
    LOGOUT: 'logout',
    REGISTER: 'register',
    LOCATION_ADD: 'location_add',
    LOCATION_DELETE: 'location_delete',
    ALERT_RULE_CREATE: 'alert_rule_create',
    ALERT_RULE_DELETE: 'alert_rule_delete',
    SETTINGS_UPDATE: 'settings_update',
} as const;
