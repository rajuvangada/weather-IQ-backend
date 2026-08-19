
import axios from 'axios';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load .env from current directory
dotenv.config({ path: join(__dirname, '.env') });

const API_KEY = process.env.TEXTBEE_API_KEY;
const DEVICE_ID = process.env.TEXTBEE_DEVICE_ID;

console.log('--- TextBee SMS Debugger ---');
console.log(`API Key: ${API_KEY ? 'Set (Length: ' + API_KEY.length + ')' : 'MISSING'}`);
console.log(`Device ID: ${DEVICE_ID ? 'Set (' + DEVICE_ID + ')' : 'MISSING'}`);

if (!API_KEY || !DEVICE_ID) {
    console.error('❌ Missing credentials in .env file.');
    process.exit(1);
}

const phoneNumber = process.argv[2];

if (!phoneNumber) {
    console.error('❌ Please provide a phone number as an argument.');
    console.error('Usage: node test_sms.js <PHONE_NUMBER>');
    console.error('Example: node test_sms.js +919876543210');
    process.exit(1);
}

async function sendTestSms() {
    const messageContent = process.argv[3] || `Test SMS from Debugger at ${new Date().toISOString()}`;
    console.log(`\n📤 Attempting to send SMS to: ${phoneNumber}`);
    console.log(`💬 Message: "${messageContent}"`);

    const url = `https://api.textbee.dev/api/v1/gateway/devices/${DEVICE_ID}/send-sms`;

    try {
        const response = await axios.post(
            url,
            {
                recipients: [phoneNumber],
                message: messageContent,
            },
            {
                headers: {
                    'x-api-key': API_KEY,
                    'Content-Type': 'application/json',
                },
            }
        );

        console.log('✅ Success! TextBee API responded with 200 OK.');
        console.log('Response Data:', JSON.stringify(response.data, null, 2));
        console.log('\n👉 Check your phone for the message.');
    } catch (error) {
        console.error('❌ Failed to send SMS.');
        if (axios.isAxiosError(error)) {
            console.error('Status:', error.response?.status);
            console.error('Status Text:', error.response?.statusText);
            console.error('Data:', JSON.stringify(error.response?.data, null, 2));
        } else {
            console.error('Error:', error.message);
        }
    }
}

sendTestSms();
