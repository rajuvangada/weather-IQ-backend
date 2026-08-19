import nodemailer from 'nodemailer';
import { db } from '../config/database.js';
import { notifications } from '../models/alert.js';
import { eq } from 'drizzle-orm';

interface EmailOptions {
    to: string;
    subject: string;
    text?: string;
    html?: string;
}

class EmailService {
    private transporter: nodemailer.Transporter | null = null;
    private isConfigured: boolean = false;

    constructor() {
        this.initializeTransporter();
    }

    private initializeTransporter(): void {
        const host = process.env.SMTP_HOST;
        const port = parseInt(process.env.SMTP_PORT || '587');
        const user = process.env.SMTP_USER;
        const pass = process.env.SMTP_PASSWORD;

        if (host && user && pass) {
            this.transporter = nodemailer.createTransport({
                host,
                port,
                secure: port === 465,
                auth: { user, pass },
            });
            this.isConfigured = true;
            console.log('📧 Email service initialized');
        } else {
            console.log('⚠️ Email service not configured - missing SMTP credentials');
        }
    }

    async sendEmail(options: EmailOptions): Promise<{ success: boolean; messageId?: string; error?: string }> {
        if (!this.isConfigured || !this.transporter) {
            return { success: false, error: 'Email service not configured' };
        }

        try {
            const result = await this.transporter.sendMail({
                from: process.env.EMAIL_FROM || 'noreply@weatheralert.com',
                to: options.to,
                subject: options.subject,
                text: options.text,
                html: options.html,
            });

            return { success: true, messageId: result.messageId };
        } catch (error) {
            console.error('Email send failed:', error);
            return { success: false, error: (error as Error).message };
        }
    }

    async sendWeatherAlert(
        to: string,
        alertTitle: string,
        message: string,
        severity: string,
        locationName: string,
        unsubscribeToken?: string
    ): Promise<{ success: boolean; messageId?: string; error?: string }> {
        const severityColors: Record<string, string> = {
            critical: '#dc2626',
            high: '#ea580c',
            medium: '#ca8a04',
            low: '#16a34a',
            info: '#2563eb',
        };

        const color = severityColors[severity] || severityColors.info;

        const html = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Weather Alert</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 20px; background-color: #f1f5f9;">
    <div style="max-width: 600px; margin: 0 auto; background: white; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
        <div style="background: linear-gradient(135deg, ${color} 0%, ${color}dd 100%); padding: 24px; color: white;">
            <h1 style="margin: 0; font-size: 24px;">⚠️ Weather Alert</h1>
            <p style="margin: 8px 0 0; opacity: 0.9;">${locationName}</p>
        </div>
        <div style="padding: 24px;">
            <div style="background: ${color}15; border-left: 4px solid ${color}; padding: 16px; border-radius: 0 8px 8px 0; margin-bottom: 20px;">
                <h2 style="margin: 0 0 8px; color: #1e293b; font-size: 18px;">${alertTitle}</h2>
                <span style="display: inline-block; padding: 4px 12px; background: ${color}; color: white; border-radius: 20px; font-size: 12px; font-weight: 600; text-transform: uppercase;">${severity}</span>
            </div>
            <p style="color: #475569; line-height: 1.6; margin: 0 0 20px;">${message}</p>
            <a href="${process.env.CLIENT_URL || 'http://localhost:5173'}/notifications" style="display: inline-block; background: #3b82f6; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: 600;">View Details</a>
        </div>
        <div style="background: #f8fafc; padding: 16px 24px; text-align: center; color: #64748b; font-size: 12px;">
            <p style="margin: 0;">AI Weather Alerting Agent</p>
            <p style="margin: 8px 0 0;">
                <a href="${process.env.CLIENT_URL}/settings" style="color: #3b82f6;">Manage notification preferences</a>
                ${unsubscribeToken ? ` | <a href="${process.env.SERVER_URL || 'http://localhost:5000'}/unsubscribe?token=${unsubscribeToken}" style="color: #64748b;">Unsubscribe</a>` : ''}
            </p>
        </div>
    </div>
</body>
</html>`;

        return this.sendEmail({
            to,
            subject: `🌦️ ${severity.toUpperCase()} Alert: ${alertTitle}`,
            text: `${alertTitle}\n\n${message}\n\nLocation: ${locationName}\nSeverity: ${severity}`,
            html,
        });
    }

    async sendOtpEmail(
        to: string,
        otp: string,
        name: string
    ): Promise<{ success: boolean; messageId?: string; error?: string }> {
        const html = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Verify Your Email</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 20px; background-color: #f1f5f9;">
    <div style="max-width: 600px; margin: 0 auto; background: white; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
        <div style="background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%); padding: 32px; text-align: center; color: white;">
            <h1 style="margin: 0; font-size: 24px;">🌦️ Weather Alert</h1>
            <p style="margin: 8px 0 0; opacity: 0.9;">Verify your email to get started</p>
        </div>
        <div style="padding: 32px; text-align: center;">
            <p style="color: #475569; font-size: 16px; margin: 0 0 8px;">Hi ${name},</p>
            <p style="color: #475569; font-size: 14px; margin: 0 0 24px;">Enter this code to complete your registration:</p>
            <div style="background: #f8fafc; border: 2px dashed #3b82f6; border-radius: 12px; padding: 20px; margin: 0 auto; max-width: 280px;">
                <span style="font-size: 36px; font-weight: 700; letter-spacing: 8px; color: #1e293b; font-family: monospace;">${otp}</span>
            </div>
            <p style="color: #94a3b8; font-size: 13px; margin: 24px 0 0;">This code expires in <strong>5 minutes</strong></p>
            <p style="color: #94a3b8; font-size: 13px; margin: 8px 0 0;">If you didn't request this, please ignore this email.</p>
        </div>
        <div style="background: #f8fafc; padding: 16px 24px; text-align: center; color: #64748b; font-size: 12px;">
            <p style="margin: 0;">AI Weather Alerting Agent</p>
        </div>
    </div>
</body>
</html>`;

        return this.sendEmail({
            to,
            subject: `🔐 Your verification code: ${otp}`,
            text: `Hi ${name}, your verification code is: ${otp}. This code expires in 5 minutes.`,
            html,
        });
    }

    async updateNotificationStatus(
        notificationId: number,
        status: 'sent' | 'delivered' | 'failed',
        errorMessage?: string
    ): Promise<void> {
        const updates: Record<string, any> = { status };
        if (status === 'sent') updates.sentAt = new Date();
        if (status === 'delivered') updates.deliveredAt = new Date();
        if (errorMessage) updates.errorMessage = errorMessage;

        await db.update(notifications).set(updates).where(eq(notifications.id, notificationId));
    }
}

export const emailService = new EmailService();
export default emailService;
