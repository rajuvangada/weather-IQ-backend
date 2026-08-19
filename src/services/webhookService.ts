import axios from 'axios';

interface WebhookPayload {
    event: string;
    timestamp: string;
    data: {
        alertId: number;
        alertTitle: string;
        message: string;
        severity: string;
        locationName: string;
        weatherData?: Record<string, any>;
    };
}

interface WebhookResult {
    success: boolean;
    statusCode?: number;
    error?: string;
}

class WebhookService {
    private timeout: number = 10000;
    private maxRetries: number = 3;

    async sendWebhook(url: string, payload: WebhookPayload, retries: number = 0): Promise<WebhookResult> {
        try {
            const response = await axios.post(url, payload, {
                timeout: this.timeout,
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'WeatherAlert/1.0',
                    'X-Webhook-Event': payload.event,
                },
            });

            return { success: true, statusCode: response.status };
        } catch (error: any) {
            const statusCode = error.response?.status;

            // Retry on 5xx errors or network issues
            if (retries < this.maxRetries && (!statusCode || statusCode >= 500)) {
                const delay = Math.pow(2, retries) * 1000;
                await this.sleep(delay);
                return this.sendWebhook(url, payload, retries + 1);
            }

            return {
                success: false,
                statusCode,
                error: error.message,
            };
        }
    }

    async sendWeatherAlert(
        webhookUrl: string,
        alertId: number,
        alertTitle: string,
        message: string,
        severity: string,
        locationName: string,
        weatherData?: Record<string, any>
    ): Promise<WebhookResult> {
        const payload: WebhookPayload = {
            event: 'weather.alert',
            timestamp: new Date().toISOString(),
            data: {
                alertId,
                alertTitle,
                message,
                severity,
                locationName,
                weatherData,
            },
        };

        return this.sendWebhook(webhookUrl, payload);
    }

    /**
     * Send to Slack-compatible webhook
     */
    async sendSlackWebhook(
        webhookUrl: string,
        alertTitle: string,
        message: string,
        severity: string,
        locationName: string
    ): Promise<WebhookResult> {
        const severityColors: Record<string, string> = {
            critical: '#dc2626',
            high: '#ea580c',
            medium: '#ca8a04',
            low: '#16a34a',
            info: '#2563eb',
        };

        const slackPayload = {
            attachments: [{
                color: severityColors[severity] || severityColors.info,
                title: `⚠️ ${alertTitle}`,
                text: message,
                fields: [
                    { title: 'Location', value: locationName, short: true },
                    { title: 'Severity', value: severity.toUpperCase(), short: true },
                ],
                footer: 'AI Weather Alerting Agent',
                ts: Math.floor(Date.now() / 1000),
            }],
        };

        try {
            const response = await axios.post(webhookUrl, slackPayload, {
                timeout: this.timeout,
                headers: { 'Content-Type': 'application/json' },
            });
            return { success: true, statusCode: response.status };
        } catch (error: any) {
            return { success: false, error: error.message };
        }
    }

    /**
     * Send to Discord-compatible webhook
     */
    async sendDiscordWebhook(
        webhookUrl: string,
        alertTitle: string,
        message: string,
        severity: string,
        locationName: string
    ): Promise<WebhookResult> {
        const severityColors: Record<string, number> = {
            critical: 0xdc2626,
            high: 0xea580c,
            medium: 0xca8a04,
            low: 0x16a34a,
            info: 0x2563eb,
        };

        const discordPayload = {
            embeds: [{
                title: `⚠️ ${alertTitle}`,
                description: message,
                color: severityColors[severity] || severityColors.info,
                fields: [
                    { name: 'Location', value: locationName, inline: true },
                    { name: 'Severity', value: severity.toUpperCase(), inline: true },
                ],
                footer: { text: 'AI Weather Alerting Agent' },
                timestamp: new Date().toISOString(),
            }],
        };

        try {
            const response = await axios.post(webhookUrl, discordPayload, {
                timeout: this.timeout,
                headers: { 'Content-Type': 'application/json' },
            });
            return { success: true, statusCode: response.status };
        } catch (error: any) {
            return { success: false, error: error.message };
        }
    }

    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

export const webhookService = new WebhookService();
export default webhookService;
