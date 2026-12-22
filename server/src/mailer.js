// Email is optional. Set SMTP_URL (e.g. smtps://user:pass@smtp.example.com) and MAIL_FROM
// to send real mail; otherwise messages are only written to the server log.
let transport;

// Sends or throws. Used where the caller must know the mail went out (sign-up codes).
export async function deliverMail(to, subject, text) {
  if (!transport) {
    const { default: nodemailer } = await import('nodemailer');
    transport = nodemailer.createTransport(process.env.SMTP_URL);
  }
  await transport.sendMail({ from: process.env.MAIL_FROM || 'no-reply@teachconnect.local', to, subject, text });
}

// In tests, mail is collected here instead of sent.
export const testOutbox = [];

// Best effort: never throws.
export async function sendMail(to, subject, text) {
  if (!to) return;
  if (process.env.NODE_ENV === 'test') { testOutbox.push({ to, subject, text }); return; }
  if (!process.env.SMTP_URL) {
    if (process.env.NODE_ENV !== 'test') console.log(`[mail not sent - SMTP_URL unset] to=${to} subject="${subject}"`);
    return;
  }
  try {
    await deliverMail(to, subject, text);
  } catch (err) {
    console.error('Failed to send mail:', err.message);
  }
}
