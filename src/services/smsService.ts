import axios from 'axios';

interface SMSResult {
    success: boolean;
    messageId?: string;
    error?: string;
}

class SMSService {
    private apiKey: string = '';
    private deviceId: string = '';
    private isConfigured: boolean = false;

    constructor() {
        this.initialize();
    }

    private initialize(): void {
        this.apiKey = process.env.TEXTBEE_API_KEY || '';
        this.deviceId = process.env.TEXTBEE_DEVICE_ID || '';

        if (this.apiKey && this.deviceId) {
            this.isConfigured = true;
            console.log('📱 SMS service initialized (TextBee)');
        } else {
            console.log('⚠️ SMS service not configured - missing TextBee credentials (TEXTBEE_API_KEY, TEXTBEE_DEVICE_ID)');
        }
    }

    async sendSMS(to: string, body: string): Promise<SMSResult> {
        if (!this.isConfigured) {
            console.log(`[DEV ONLY] SMS to ${to}: ${body}`);
            return { success: false, error: 'SMS service not configured' };
        }

        try {
            const url = `https://api.textbee.dev/api/v1/gateway/devices/${this.deviceId}/send-sms`;
            console.log(`📤 Sending SMS via TextBee to ${to}...`);
            console.log(`   URL: ${url}`);

            const response = await axios.post(
                url,
                {
                    recipients: [to],
                    message: body,
                },
                {
                    headers: {
                        'x-api-key': this.apiKey,
                        'Content-Type': 'application/json',
                    },
                }
            );

            console.log(`✅ SMS Sent via TextBee! Status: ${response.status}`, response.data);
            return { success: true, messageId: response.data?.id || 'textbee-msg' };
        } catch (error: any) {
            console.error('❌ SMS send failed:');
            console.error('   Status:', error.response?.status);
            console.error('   Status Text:', error.response?.statusText);
            console.error('   Data:', JSON.stringify(error.response?.data, null, 2));
            console.error('   Message:', error.message);
            if (error.response?.data?.error) {
                console.error('   TextBee Error:', error.response.data.error);
            }
            return { success: false, error: error.response?.data?.error || error.message };
        }
    }

    async sendWeatherAlert(
        to: string,
        alertTitle: string,
        message: string,
        severity: string,
        locationName: string
    ): Promise<SMSResult> {
        const severityEmoji: Record<string, string> = {
            critical: '🚨',
            high: '⚠️',
            medium: '🔔',
            low: 'ℹ️',
            info: '📢',
        };

        const emoji = severityEmoji[severity] || '🌦️';
        const smsBody = `${emoji} Weather Alert [${severity.toUpperCase()}]\n\n${alertTitle}\n${locationName}\n\n${message.substring(0, 140)}`;

        return this.sendSMS(to, smsBody);
    }

    isAvailable(): boolean {
        return this.isConfigured;
    }
}

export const smsService = new SMSService();
export default smsService;
