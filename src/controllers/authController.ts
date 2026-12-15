import { Response } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import axios from 'axios';
import admin from '../config/firebase.js';
import { eq, and, ne } from 'drizzle-orm';
import { db } from '../config/database.js';
import { users, userPreferences } from '../models/index.js';
import { AuthRequest } from '../types/index.js';
import { successResponse, errorResponse } from '../utils/helpers.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { getJwtSecret } from '../config/envValidator.js';
import emailService from '../services/emailService.js';
import smsService from '../services/smsService.js';

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const MAX_OTP_ATTEMPTS = 5;

function generateSecureOtp(): string {
    return crypto.randomInt(100000, 1000000).toString();
}

function isSafeWebhookUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        if (
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '0.0.0.0' ||
            host === '::1' ||
            host.endsWith('.local') ||
            /^10\./.test(host) ||
            /^127\./.test(host) ||
            /^169\.254\./.test(host) ||
            /^192\.168\./.test(host) ||
            /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
        ) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
}

// In-memory OTP stores
interface OtpEntry {
    otp: string;
    expiresAt: Date;
    verified: boolean;
    attempts: number;
}
const emailOtpStore = new Map<string, OtpEntry>(); // keyed by email
const smsOtpStore = new Map<string, OtpEntry>();   // keyed by phone number

// Cleanup expired entries every 10 minutes
const otpCleanupTimer = setInterval(() => {
    const now = new Date();
    for (const [key, val] of emailOtpStore.entries()) {
        if (val.expiresAt < now) emailOtpStore.delete(key);
    }
    for (const [key, val] of smsOtpStore.entries()) {
        if (val.expiresAt < now) smsOtpStore.delete(key);
    }
}, 10 * 60 * 1000);
otpCleanupTimer.unref?.();

// Register new user (Legacy/Standard - disabled in production)
export const register = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    // In production, reject direct unverified registration to enforce OTP completion
    if (process.env.NODE_ENV === 'production') {
        errorResponse(res, 'Direct registration is disabled in production. Please use OTP verification.', 403);
        return;
    }

    const { email, password, name, phoneNumber } = req.body;

    // Check if user exists
    const [existingUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

    if (existingUser) {
        errorResponse(res, 'Email already registered', 409);
        return;
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 12);

    // Create user
    const [result] = await db.insert(users).values({
        email,
        password: hashedPassword,
        name,
        phoneNumber,
        role: 'user',
        unsubscribeToken: (await import('crypto')).randomBytes(32).toString('hex'),
    });

    const userId = (result as any).insertId;

    // Create default preferences
    await db.insert(userPreferences).values({
        userId,
    });

    // Generate token
    const token = jwt.sign(
        { userId, email, role: 'user' },
        getJwtSecret() as jwt.Secret,
        { expiresIn: JWT_EXPIRES_IN as any }
    );

    successResponse(res, { token, user: { id: userId, email, name, role: 'user', phoneNumber } }, 'Registration successful', 201);
});

// Login
export const login = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { email, password } = req.body;

    const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

    if (!user) {
        console.warn(`Login failed: User not found for email ${email}`);
        errorResponse(res, 'Invalid credentials', 401);
        return;
    }

    if (!user.isActive) {
        console.warn(`Login failed: User ${user.id} is inactive`);
        errorResponse(res, 'Account is deactivated', 401);
        return;
    }

    console.log(`Attempting login for user: ${user.id} (${user.email})`);

    try {
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            console.warn(`Login failed: Invalid password for user ${user.id}`);
            errorResponse(res, 'Invalid credentials', 401);
            return;
        }

        // Update last login
        await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));

        // Generate token
        const token = jwt.sign(
            { userId: user.id, email: user.email, role: user.role },
            getJwtSecret() as jwt.Secret,
            { expiresIn: JWT_EXPIRES_IN as any }
        );

        console.log(`Login successful for user ${user.id}`);

        successResponse(res, {
            token,
            user: {
                id: user.id,
                email: user.email,
                name: user.name,
                role: user.role,
            },
        }, 'Login successful');
    } catch (error) {
        console.error('Login error:', error);
        throw error; // Let the global error handler handle it
    }
});

// Get profile
export const getProfile = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;

    const [preferences] = await db
        .select()
        .from(userPreferences)
        .where(eq(userPreferences.userId, user.id))
        .limit(1);

    successResponse(res, {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isActive: user.isActive,
        preferences,
    });
});

// Update profile
export const updateProfile = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { name, email, phoneNumber } = req.body;

    const updates: Record<string, string | null> = {};
    if (typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= 100) {
        updates.name = name.trim();
    }
    if (typeof email === 'string' && email.trim()) {
        const normalizedEmail = email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            errorResponse(res, 'Please provide a valid email address', 400);
            return;
        }
        const [conflict] = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.email, normalizedEmail), ne(users.id, user.id)))
            .limit(1);
        if (conflict) {
            errorResponse(res, 'Email already in use', 409);
            return;
        }
        updates.email = normalizedEmail;
    }
    if (phoneNumber !== undefined) {
        if (phoneNumber === null || phoneNumber === '') {
            updates.phoneNumber = null;
        } else if (typeof phoneNumber === 'string' && /^\+?\d{10,15}$/.test(phoneNumber.trim())) {
            updates.phoneNumber = phoneNumber.trim();
        } else {
            errorResponse(res, 'Invalid phone number format', 400);
            return;
        }
    }

    if (Object.keys(updates).length > 0) {
        await db.update(users).set(updates).where(eq(users.id, user.id));
    }

    successResponse(res, updates, 'Profile updated');
});

// Update preferences (explicitly whitelisted fields; prevents mass assignment / SSRF)
export const updatePreferences = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const body = req.body || {};

    const allowedUpdates: Partial<typeof userPreferences.$inferInsert> = {};
    if (typeof body.emailNotifications === 'boolean') allowedUpdates.emailNotifications = body.emailNotifications;
    if (typeof body.pushNotifications === 'boolean') allowedUpdates.pushNotifications = body.pushNotifications;
    if (typeof body.smsNotifications === 'boolean') allowedUpdates.smsNotifications = body.smsNotifications;
    if (typeof body.quietHoursEnabled === 'boolean') allowedUpdates.quietHoursEnabled = body.quietHoursEnabled;
    if (typeof body.quietHoursStart === 'string' && /^\d{2}:\d{2}$/.test(body.quietHoursStart)) {
        allowedUpdates.quietHoursStart = body.quietHoursStart;
    }
    if (typeof body.quietHoursEnd === 'string' && /^\d{2}:\d{2}$/.test(body.quietHoursEnd)) {
        allowedUpdates.quietHoursEnd = body.quietHoursEnd;
    }
    if (body.temperatureUnit === 'celsius' || body.temperatureUnit === 'fahrenheit') {
        allowedUpdates.temperatureUnit = body.temperatureUnit;
    }
    if (typeof body.soundEnabled === 'boolean') allowedUpdates.soundEnabled = body.soundEnabled;
    if (typeof body.notificationChannels === 'string' && body.notificationChannels.length <= 500) {
        allowedUpdates.notificationChannels = body.notificationChannels;
    }
    if (typeof body.alertSound === 'string' && body.alertSound.length <= 50) {
        allowedUpdates.alertSound = body.alertSound;
    }
    if (typeof body.language === 'string' && body.language.length <= 10) {
        allowedUpdates.language = body.language;
    }
    if (body.webhookUrl !== undefined) {
        if (body.webhookUrl === null || body.webhookUrl === '') {
            allowedUpdates.webhookUrl = null;
        } else if (typeof body.webhookUrl === 'string' && isSafeWebhookUrl(body.webhookUrl)) {
            allowedUpdates.webhookUrl = body.webhookUrl;
        } else {
            errorResponse(res, 'Webhook URL must be a public HTTPS endpoint', 400);
            return;
        }
    }

    if (Object.keys(allowedUpdates).length === 0) {
        errorResponse(res, 'No valid preference fields provided', 400);
        return;
    }

    await db.update(userPreferences).set(allowedUpdates).where(eq(userPreferences.userId, user.id));

    successResponse(res, allowedUpdates, 'Preferences updated');
});

// Change password
export const changePassword = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { currentPassword, newPassword } = req.body;

    const [fullUser] = await db
        .select()
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);

    const isMatch = await bcrypt.compare(currentPassword, fullUser.password);
    if (!isMatch) {
        errorResponse(res, 'Current password is incorrect', 400);
        return;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await db.update(users).set({ password: hashedPassword }).where(eq(users.id, user.id));

    successResponse(res, null, 'Password changed successfully');
});

// Logout
export const logout = asyncHandler(async (_req: AuthRequest, res: Response): Promise<void> => {
    successResponse(res, null, 'Logged out successfully');
});

// ============ OTP ENDPOINTS ============

// Send Email OTP
export const sendEmailOtp = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { email } = req.body;

    // Check if email already registered
    const [existingUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

    if (existingUser) {
        errorResponse(res, 'Email already registered', 409);
        return;
    }

    const otp = generateSecureOtp();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    emailOtpStore.set(email, { otp, expiresAt, verified: false, attempts: 0 });

    // Send via email
    const name = req.body.name || 'User';
    const result = await emailService.sendOtpEmail(email, otp, name);

    successResponse(res, { email, sent: result.success }, 'OTP sent to your email', 200);
});

// Verify Email OTP
export const verifyEmailOtp = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { email, otp } = req.body;

    const entry = emailOtpStore.get(email);

    if (!entry) {
        errorResponse(res, 'No OTP found. Please request a new one.', 400);
        return;
    }

    if (new Date() > entry.expiresAt) {
        emailOtpStore.delete(email);
        errorResponse(res, 'OTP expired. Please request a new one.', 400);
        return;
    }

    if (entry.otp !== otp) {
        entry.attempts += 1;
        if (entry.attempts >= MAX_OTP_ATTEMPTS) {
            emailOtpStore.delete(email);
            errorResponse(res, 'Too many failed OTP attempts. Please request a new one.', 429);
            return;
        }
        errorResponse(res, 'Invalid OTP.', 400);
        return;
    }

    entry.verified = true;
    successResponse(res, { email, verified: true }, 'Email verified successfully');
});

// Send SMS OTP via TextBee
export const sendSmsOtp = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { phoneNumber, name } = req.body;

    if (!phoneNumber) {
        errorResponse(res, 'Phone number is required', 400);
        return;
    }

    // Generate cryptographically secure 6-digit OTP
    const otp = generateSecureOtp();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    // Store OTP
    smsOtpStore.set(phoneNumber, { otp, expiresAt, verified: false, attempts: 0 });

    // Send via TextBee
    // Using a friendly format with name to look personal but professional
    const message = name
        ? `Hello ${name}, here is the code for your registration for Weather Alerting Agent: ${otp}`
        : `Hello, here is the code for your registration for Weather Alerting Agent: ${otp}`;

    const result = await smsService.sendSMS(phoneNumber, message);

    successResponse(res, { phoneNumber, sent: result.success }, 'OTP sent to your phone', 200);
});

// Verify SMS OTP (server-side)
export const verifySmsOtp = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { phoneNumber, otp } = req.body;

    if (!phoneNumber || !otp) {
        errorResponse(res, 'Phone number and OTP are required', 400);
        return;
    }

    const entry = smsOtpStore.get(phoneNumber);

    if (!entry) {
        errorResponse(res, 'No OTP found. Please request a new one.', 400);
        return;
    }

    if (new Date() > entry.expiresAt) {
        smsOtpStore.delete(phoneNumber);
        errorResponse(res, 'OTP expired. Please request a new one.', 400);
        return;
    }

    if (entry.otp !== otp) {
        entry.attempts += 1;
        if (entry.attempts >= MAX_OTP_ATTEMPTS) {
            smsOtpStore.delete(phoneNumber);
            errorResponse(res, 'Too many failed OTP attempts. Please request a new one.', 429);
            return;
        }
        errorResponse(res, 'Invalid OTP.', 400);
        return;
    }

    entry.verified = true;
    successResponse(res, { phoneNumber, verified: true }, 'Phone verified successfully');
});

// Complete Registration — requires Email OTP verified AND SMS OTP verified
export const completeRegistration = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { name, email, password, phoneNumber } = req.body;

    // Public registration always assigns standard 'user' role (prevents self-privilege escalation)
    const finalRole = 'user' as const;

    // 1. Check Email OTP verified
    const emailEntry = emailOtpStore.get(email);
    if (!emailEntry || !emailEntry.verified) {
        errorResponse(res, 'Email not verified. Please verify your email OTP first.', 400);
        return;
    }

    // 2. Check SMS OTP verified
    const smsEntry = smsOtpStore.get(phoneNumber);
    if (!smsEntry || !smsEntry.verified) {
        errorResponse(res, 'Phone not verified. Please verify your phone OTP first.', 400);
        return;
    }

    // Check if user already exists
    const [existingUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

    if (existingUser) {
        errorResponse(res, 'Email already registered', 409);
        return;
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const [result] = await db.insert(users).values({
        email,
        password: hashedPassword,
        name,
        phoneNumber,
        role: finalRole as any,
        unsubscribeToken: (await import('crypto')).randomBytes(32).toString('hex'),
    });

    const userId = (result as any).insertId;
    await db.insert(userPreferences).values({ userId });

    // Cleanup OTP entries
    emailOtpStore.delete(email);
    smsOtpStore.delete(phoneNumber);

    const token = jwt.sign(
        { userId, email, role: finalRole },
        getJwtSecret() as jwt.Secret,
        { expiresIn: JWT_EXPIRES_IN as any }
    );

    successResponse(res, { token, user: { id: userId, email, name, role: finalRole, phoneNumber } }, 'Registration successful', 201);
});

// Save FCM Token for push notifications
export const saveFcmToken = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const user = req.user!;
    const { fcmToken } = req.body;

    if (!fcmToken) {
        errorResponse(res, 'FCM token is required', 400);
        return;
    }

    await db.update(users).set({ fcmToken }).where(eq(users.id, user.id));
    successResponse(res, null, 'FCM token saved');
});

// Forgot Password
const resetTokenStore = new Map<string, { userId: number; expiresAt: Date }>();

export const forgotPassword = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { email } = req.body;

    if (!email) {
        errorResponse(res, 'Email is required', 400);
        return;
    }

    const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

    // Always return success to prevent email enumeration
    if (!user) {
        successResponse(res, null, 'If the email exists, a reset link has been sent.');
        return;
    }

    // Generate reset token
    const crypto = await import('crypto');
    const resetToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    resetTokenStore.set(resetToken, { userId: user.id, expiresAt });

    // Cleanup expired tokens periodically
    for (const [key, val] of resetTokenStore.entries()) {
        if (val.expiresAt < new Date()) resetTokenStore.delete(key);
    }

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    const resetLink = `${clientUrl}/reset-password?token=${resetToken}`;

    await emailService.sendEmail({
        to: email,
        subject: 'Password Reset Request',
        text: `Hello ${user.name},\n\nYou requested a password reset. Click the link below to reset your password:\n\n${resetLink}\n\nThis link expires in 1 hour. If you did not request this, please ignore this email.\n\n— Weather Alerting Agent`,
    });

    successResponse(res, null, 'If the email exists, a reset link has been sent.');
});

// Reset Password (using token)
export const resetPassword = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
        errorResponse(res, 'Token and new password are required', 400);
        return;
    }

    const entry = resetTokenStore.get(token);

    if (!entry) {
        errorResponse(res, 'Invalid or expired reset token', 400);
        return;
    }

    if (new Date() > entry.expiresAt) {
        resetTokenStore.delete(token);
        errorResponse(res, 'Reset token has expired', 400);
        return;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await db.update(users).set({ password: hashedPassword }).where(eq(users.id, entry.userId));

    resetTokenStore.delete(token);
    successResponse(res, null, 'Password has been reset successfully');
});

// Google Sign-In verification & account linking / provisioning
export const googleAuth = asyncHandler(async (req: AuthRequest, res: Response): Promise<void> => {
    const { credential, idToken } = req.body;
    const token = credential || idToken;

    if (!token) {
        errorResponse(res, 'Google credential token is required', 400);
        return;
    }

    let payload: {
        email: string;
        name?: string;
        sub?: string;
        email_verified?: boolean | string;
        picture?: string;
    } | null = null;

    try {
        // 1. Verify Firebase ID Token (works for Google & Email/Password Firebase sign-ins)
        if (admin.apps.length > 0) {
            try {
                const decoded = await admin.auth().verifyIdToken(token);
                if (decoded && decoded.email) {
                    payload = {
                        email: decoded.email.toLowerCase(),
                        name: decoded.name || decoded.email.split('@')[0],
                        sub: decoded.uid,
                        email_verified: decoded.email_verified ?? true,
                        picture: decoded.picture,
                    };
                }
            } catch (firebaseErr: any) {
                console.log('Firebase verifyIdToken fallback check:', firebaseErr.message);
            }
        }

        // 2. Fallback to Google's OAuth2 tokeninfo endpoint only if token is a raw Google OAuth id_token
        if (!payload) {
            const googleResponse = await axios.get(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`, {
                timeout: 5000,
            });
            const data = googleResponse.data;

            if (!data || !data.email) {
                errorResponse(res, 'Invalid Firebase or Google authentication token', 401);
                return;
            }

            if (process.env.GOOGLE_CLIENT_ID && data.aud && data.aud !== process.env.GOOGLE_CLIENT_ID) {
                console.warn(`Google token aud mismatch: expected ${process.env.GOOGLE_CLIENT_ID}, got ${data.aud}`);
                errorResponse(res, 'Google client ID mismatch', 401);
                return;
            }

            const isEmailVerified = data.email_verified === 'true' || data.email_verified === true;
            if (!isEmailVerified) {
                errorResponse(res, 'Google email address is not verified by Google', 400);
                return;
            }

            payload = {
                email: data.email.toLowerCase(),
                name: data.name || data.given_name || data.email.split('@')[0],
                sub: data.sub,
                email_verified: isEmailVerified,
                picture: data.picture,
            };
        }
    } catch (error: any) {
        console.error('Firebase/Google token verification error:', error?.response?.data || error?.message);
        errorResponse(res, 'Failed to verify authentication credential', 401);
        return;
    }

    const { email, name } = payload;

    // Check if user already exists
    const [existingUser] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

    if (existingUser) {
        if (!existingUser.isActive) {
            errorResponse(res, 'Account is deactivated', 401);
            return;
        }

        // Update last login
        await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, existingUser.id));

        // Generate application JWT
        const token = jwt.sign(
            { userId: existingUser.id, email: existingUser.email, role: existingUser.role },
            getJwtSecret() as jwt.Secret,
            { expiresIn: JWT_EXPIRES_IN as any }
        );

        successResponse(res, {
            token,
            user: {
                id: existingUser.id,
                email: existingUser.email,
                name: existingUser.name,
                role: existingUser.role,
                phoneNumber: existingUser.phoneNumber,
            },
        }, 'Google login successful');
        return;
    }

    // New Google user provisioning (with concurrent duplicate-email safeguard)
    const randomPassword = (await import('crypto')).randomBytes(24).toString('hex');
    const hashedPassword = await bcrypt.hash(randomPassword, 12);
    const unsubscribeToken = (await import('crypto')).randomBytes(32).toString('hex');

    let userId: number;
    let provisionedName = name || email.split('@')[0];
    let provisionedRole = 'user';

    try {
        const [result] = await db.insert(users).values({
            email,
            password: hashedPassword,
            name: provisionedName,
            role: 'user',
            isActive: true,
            unsubscribeToken,
        });

        userId = (result as any).insertId;

        // Provision default preferences
        await db.insert(userPreferences).values({
            userId,
        });
    } catch (insertErr: any) {
        const errCode = insertErr?.code || insertErr?.cause?.code;
        if (errCode !== 'ER_DUP_ENTRY') {
            throw insertErr;
        }
        const [raceUser] = await db
            .select()
            .from(users)
            .where(eq(users.email, email))
            .limit(1);
        if (!raceUser) {
            throw insertErr;
        }
        userId = raceUser.id;
        provisionedName = raceUser.name;
        provisionedRole = raceUser.role;
    }

    const tokenJwt = jwt.sign(
        { userId, email, role: provisionedRole },
        getJwtSecret() as jwt.Secret,
        { expiresIn: JWT_EXPIRES_IN as any }
    );

    successResponse(res, {
        token: tokenJwt,
        user: {
            id: userId,
            email,
            name: provisionedName,
            role: provisionedRole,
        },
    }, 'Google account created and logged in', 201);
});

export default {
    register,
    login,
    googleAuth,
    getProfile,
    updateProfile,
    updatePreferences,
    changePassword,
    logout,
    sendEmailOtp,
    verifyEmailOtp,
    sendSmsOtp,
    verifySmsOtp,
    completeRegistration,
    saveFcmToken,
    forgotPassword,
    resetPassword,
};

