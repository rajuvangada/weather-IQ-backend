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
        const serviceAccount = {
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
        };

        if (serviceAccount.projectId && serviceAccount.clientEmail && serviceAccount.privateKey) {
            credential = admin.credential.cert(serviceAccount);
        }
    }

    if (credential) {
        admin.initializeApp({
            credential,
        });
        console.log('🔥 Firebase Admin initialized successfully');
    } else {
        console.log('⚠️ Firebase Admin not initialized - missing credentials');
    }
} catch (error) {
    console.error('Firebase Admin initialization error:', error);
}

export default admin;
