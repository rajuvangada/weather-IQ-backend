import admin from 'firebase-admin';
import dotenv from 'dotenv';
import { existsSync } from 'fs';
import { join } from 'path';

dotenv.config();

// Path to service account key file
const serviceAccountPath = join(process.cwd(), 'serviceAccountKey.json');

try {
    let credential;

    if (existsSync(serviceAccountPath)) {
        console.log('🔑 Found serviceAccountKey.json, using it for Firebase Admin...');
        credential = admin.credential.cert(serviceAccountPath);
    } else {
        console.log('⚠️ serviceAccountKey.json not found, falling back to environment variables...');
        
        let rawKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
        if (rawKey) {
            // Strip wrapping quotes if present
            if ((rawKey.startsWith('"') && rawKey.endsWith('"')) || (rawKey.startsWith("'") && rawKey.endsWith("'"))) {
                rawKey = rawKey.slice(1, -1);
            }
            // Replace escaped newlines
            rawKey = rawKey.replace(/\\n/g, '\n').replace(/\\r/g, '');
        }

        const projectId = process.env.FIREBASE_PROJECT_ID;
        const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;

        if (projectId && clientEmail && rawKey) {
            if (!rawKey.includes('BEGIN PRIVATE KEY')) {
                console.warn('⚠️ FIREBASE_PRIVATE_KEY is not in a valid PEM format. Push notifications via FCM will be disabled.');
            } else {
                try {
                    credential = admin.credential.cert({
                        projectId,
                        clientEmail,
                        privateKey: rawKey,
                    });
                } catch (certError: any) {
                    console.warn('⚠️ Could not parse Firebase credentials:', certError.message);
                }
            }
        }
    }

    if (credential) {
        admin.initializeApp({
            credential,
        });
        console.log('🔥 Firebase Admin initialized successfully');
    } else {
        console.log('⚠️ Firebase Admin not initialized - missing or invalid credentials (FCM push notifications will be skipped)');
    }
} catch (error) {
    console.warn('Firebase Admin initialization warning:', error);
}

export default admin;
