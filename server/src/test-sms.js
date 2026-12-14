// Sends one real test code, to check the SMS (and optionally email) settings without signing up.
//   npm run test-sms -- +919876543210 [you@example.com]
import { normalizePhone, newCode, sendSmsCode, sendEmailCode, smsConfigured, emailConfigured } from './otp.js';

const [phoneArg, email] = process.argv.slice(2);
const phone = normalizePhone(phoneArg);
if (!phone) { console.error('Usage: npm run test-sms -- <mobile number> [email]'); process.exit(1); }
process.env.OTP_REQUIRE_DELIVERY = '1'; // never fall back to demo mode here

if (!smsConfigured()) {
  console.error('SMS is not set up. Set SMS_PROVIDER (android-sms-gateway, textbee or webhook) and its settings; see the README.');
  process.exit(1);
}
try {
  const code = newCode();
  await sendSmsCode(phone, code);
  console.log(`SMS with code ${code} handed to ${process.env.SMS_PROVIDER} for ${phone}. Check the phone.`);
  if (email) {
    if (!emailConfigured()) console.log('Email skipped: SMTP_URL is not set.');
    else { await sendEmailCode(email, code); console.log(`Email with the same code sent to ${email}.`); }
  }
} catch (err) {
  console.error('Failed:', err.message, '(details are in the line above, from the gateway)');
  process.exit(1);
}
