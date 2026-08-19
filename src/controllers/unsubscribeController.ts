import { Request, Response } from 'express';
import { db } from '../config/database.js';
import { users, userPreferences } from '../models/user.js';
import { eq } from 'drizzle-orm';
import crypto from 'crypto';

export const unsubscribe = async (req: Request, res: Response) => {
    try {
        const { token } = req.query;

        if (!token || typeof token !== 'string') {
            return res.status(400).send('Invalid unsubscribe token');
        }

        const [user] = await db
            .select()
            .from(users)
            .where(eq(users.unsubscribeToken, token))
            .limit(1);

        if (!user) {
            return res.status(404).send('User not found or token expired');
        }

        // Disable email notifications
        await db
            .update(userPreferences)
            .set({ emailNotifications: false })
            .where(eq(userPreferences.userId, user.id));

        return res.send(`
            <html>
                <body style="font-family: sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #f1f5f9;">
                    <div style="background: white; padding: 40px; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); text-align: center;">
                        <h1 style="color: #1e293b; margin-bottom: 8px;">Unsubscribed successfully</h1>
                        <p style="color: #64748b;">You will no longer receive weather alerts via email.</p>
                        <a href="${process.env.CLIENT_URL || 'http://localhost:5173'}/settings" style="display: inline-block; margin-top: 20px; color: #3b82f6; text-decoration: none;">Manage preferences in settings</a>
                    </div>
                </body>
            </html>
        `);
    } catch (error) {
        console.error('Unsubscribe failed:', error);
        return res.status(500).send('An error occurred while processing your request');
    }
};
