import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
dotenv.config();

async function testEmail() {
    console.log('--- Testing Email Configuration ---');
    console.log(`Host: ${process.env.SMTP_HOST}`);
    console.log(`Port: ${process.env.SMTP_PORT}`);
    console.log(`User: ${process.env.SMTP_USER}`);
    console.log(`Secure: ${process.env.SMTP_PORT === '465'}`);

    const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || '587'),
        secure: process.env.SMTP_PORT === '465',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASSWORD,
        },
        debug: true, // Enable debug output
        logger: true // Log to console
    });

    try {
        await transporter.verify();
        console.log('✅ SMTP Connection Verified');

        const info = await transporter.sendMail({
            from: process.env.EMAIL_FROM || 'noreply@weatheralert.com',
            to: process.env.SMTP_USER, // Send to self
            subject: 'Test Email from Debug Script',
            text: 'If you receive this, the email configuration is correct.',
        });

        console.log('✅ Email Sent:', info.messageId);
        console.log('Preview URL:', nodemailer.getTestMessageUrl(info));
    } catch (error) {
        console.error('❌ Email Failed:', error);
    }
}

testEmail();
