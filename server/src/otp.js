// One-time codes for sign-up, sent by email and SMS using open-source tools.
//
// Email: Nodemailer over any SMTP account (SMTP_URL, MAIL_FROM).
// SMS (SMS_PROVIDER):
//   android-sms-gateway  SMS Gateway for Android (github.com/capcom6/android-sms-gateway, Apache-2.0).
//                        Sends from your own Android phone's SIM. SMS_GATEWAY_URL defaults to the
//                        project's cloud relay https://api.sms-gate.app/3rdparty/v1; point it at the
//                        phone itself (http://<phone-ip>:8080) or your own server to self-host.
//                        SMS_GATEWAY_USERNAME / SMS_GATEWAY_PASSWORD come from the app.
//   textbee              textbee (github.com/vernu/textbee, AGPL-3.0), also an Android phone gateway.
//                        SMS_GATEWAY_URL defaults to https://api.textbee.dev/api/v1;
//                        SMS_GATEWAY_API_KEY, optional SMS_GATEWAY_DEVICE_ID.
//   webhook              POSTs {to, message} as JSON to SMS_WEBHOOK_URL (optional bearer
//                        SMS_WEBHOOK_TOKEN), for any other gateway (Gammu, Jasmin, Kannel, ...).
// A channel with no provider runs in demo mode: the code is returned to the browser and shown on
// screen, so sign-up works before providers are set up. OTP_REQUIRE_DELIVERY=1 turns demo mode off.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { deliverMail } from './mailer.js';

export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const MAX_SENDS = 5;            // per sign-up and channel
export const RESEND_AFTER_MS = 30 * 1000;
export const HOURLY_CAP = 5;           // codes per email address or phone number per hour

export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const hashCode = (salt, code) => createHash('sha256').update(`${salt}:${code}`).digest('hex');
export function codeMatches(salt, code, hash) {
  if (!hash || !/^\d{6}$/.test(String(code ?? '').trim())) return false;
  return timingSafeEqual(Buffer.from(hashCode(salt, String(code).trim())), Buffer.from(hash));
}

// "98765 43210", "098765 43210", "+91 98765-43210" -> "+919876543210". Null when it can't be a phone.
export function normalizePhone(input) {
  const raw = String(input ?? '').trim();
  let digits = raw.replace(/[\s()-]/g, '');
  if (!/^\+?\d+$/.test(digits)) return null;
  const country = (process.env.OTP_DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = country + digits.slice(1);
  else if (digits.length === 10) digits = country + digits;
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

export const maskEmail = (e) => e.replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '•'.repeat(Math.min(b.length, 6)) + c);
export const maskPhone = (p) => p.slice(0, 3) + '•'.repeat(Math.max(0, p.length - 7)) + p.slice(-4);

const demoAllowed = () => process.env.OTP_REQUIRE_DELIVERY !== '1';
export const emailConfigured = () => Boolean(process.env.SMTP_URL);
export const smsConfigured = () => ['android-sms-gateway', 'textbee', 'webhook'].includes(process.env.SMS_PROVIDER);

class DeliveryError extends Error {
  constructor(message) { super(message); this.status = 502; this.expose = true; }
}

// Returns { demo: code } when the code must be shown on screen instead of delivered.
export async function sendEmailCode(email, code) {
  if (!emailConfigured()) {
    if (!demoAllowed()) throw new DeliveryError('Email codes are not set up on this server yet. Please try again later.');
    return { demo: code };
  }
  try {
    await deliverMail(email, `${code} is your TeachConnect verification code`,
      `Your TeachConnect verification code is ${code}.\n\nIt expires in 10 minutes. If you did not try to create an account, ignore this email.`);
  } catch (err) {
    console.error('OTP email failed:', err.message);
    throw new DeliveryError('We could not send the email code. Please check the email ID and try again.');
  }
  return {};
}

export async function sendSmsCode(phone, code) {
  if (!smsConfigured()) {
    if (!demoAllowed()) throw new DeliveryError('SMS codes are not set up on this server yet. Please try again later.');
    return { demo: code };
  }
  const message = `${code} is your TeachConnect verification code. It expires in 10 minutes.`;
  try {
    await smsProviders[process.env.SMS_PROVIDER](phone, message);
  } catch (err) {
    console.error('OTP SMS failed:', err.message);
    throw new DeliveryError('We could not send the SMS code. Please check the mobile number and try again.');
  }
  return {};
}

async function post(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
const base = (fallback) => (process.env.SMS_GATEWAY_URL || fallback).replace(/\/+$/, '');

const smsProviders = {
  'android-sms-gateway': (phone, text) => {
    const auth = Buffer.from(`${process.env.SMS_GATEWAY_USERNAME || ''}:${process.env.SMS_GATEWAY_PASSWORD || ''}`).toString('base64');
    return post(`${base('https://api.sms-gate.app/3rdparty/v1')}/message`, { Authorization: `Basic ${auth}` },
      { textMessage: { text }, phoneNumbers: [phone] });
  },
  textbee: (phone, message) => post(`${base('https://api.textbee.dev/api/v1')}/gateway/send-sms`,
    { 'x-api-key': process.env.SMS_GATEWAY_API_KEY || '' },
    { recipients: [phone], message, ...(process.env.SMS_GATEWAY_DEVICE_ID && { deviceId: process.env.SMS_GATEWAY_DEVICE_ID }) }),
  webhook: (phone, message) => post(process.env.SMS_WEBHOOK_URL,
    process.env.SMS_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN}` } : {},
    { to: phone, message }),
};
