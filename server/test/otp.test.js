process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';
delete process.env.SMTP_URL;
delete process.env.SMS_PROVIDER;

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const { app } = await import('../src/app.js');
const { get, run } = await import('../src/db.js');
const { normalizePhone } = await import('../src/otp.js');

let server, base;
before(() => new Promise((r) => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}/api`; r(); }); }));
after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}
const details = (over = {}) => ({ role: 'teacher', name: 'Asha', email: 'asha@example.com', mobile: '98765 43210', password: 'password123', ...over });

// A fake SMS gateway that records what it was sent.
function fakeGateway(status = 200) {
  const got = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push({ path: req.url, headers: req.headers, body: JSON.parse(body || '{}') }); res.writeHead(status); res.end('{}'); });
  });
  return new Promise((r) => srv.listen(0, () => { srv.unref(); r({ url: `http://localhost:${srv.address().port}`, got, close: () => srv.close() }); }));
}
const codeIn = (text) => text.match(/\b(\d{6})\b/)[1];

test('mobile numbers are normalised to international format', () => {
  assert.equal(normalizePhone('98765 43210'), '+919876543210');
  assert.equal(normalizePhone('098765-43210'), '+919876543210');
  assert.equal(normalizePhone('+91 98765 43210'), '+919876543210');
  assert.equal(normalizePhone('+1 (916) 225-5887'), '+19162255887');
  assert.equal(normalizePhone('0044 20 7946 0958'), '+442079460958');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone('call me'), null);
});

test('the old one-step sign-up is gone', async () => {
  const r = await call('POST', '/auth/register', null, details());
  assert.ok(r.status === 401 || r.status === 404, String(r.status));
  assert.equal(get('SELECT COUNT(*) AS n FROM users').n, 0);
});

test('sign-up needs both codes; the account exists only afterwards', async () => {
  assert.equal((await call('POST', '/auth/signup/start', null, details({ mobile: '123' }))).status, 400);
  const start = await call('POST', '/auth/signup/start', null, details());
  assert.equal(start.status, 201);
  assert.match(start.body.email, /^a•+@example\.com$/);
  assert.match(start.body.mobile, /^\+91•+3210$/);
  // No providers in tests, so both codes come back in demo mode.
  assert.match(start.body.demo.email, /^\d{6}$/);
  assert.match(start.body.demo.sms, /^\d{6}$/);
  assert.equal(get('SELECT COUNT(*) AS n FROM users').n, 0);
  assert.notEqual(get('SELECT email_code_hash FROM signups').email_code_hash, start.body.demo.email, 'codes are stored hashed');

  // Only the email code: refused, counted, and flagged so the serverless adapter saves the count.
  const wrong = await call('POST', '/auth/signup/verify', null, { signup_id: start.body.signup_id, email_code: start.body.demo.email, sms_code: '000000' === start.body.demo.sms ? '111111' : '000000' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /SMS code is not correct\. 4 tries left/);
  assert.equal(wrong.headers.get('x-db-write'), '1');
  assert.equal(get('SELECT attempts FROM signups').attempts, 1);

  const ok = await call('POST', '/auth/signup/verify', null, { signup_id: start.body.signup_id, email_code: start.body.demo.email, sms_code: start.body.demo.sms });
  assert.equal(ok.status, 201);
  const me = (await call('GET', '/me', ok.body.token)).body;
  assert.equal(me.user.role, 'teacher');
  assert.equal(me.profile.mobile, '+919876543210');
  const user = get('SELECT * FROM users');
  assert.equal(user.mobile, '+919876543210');
  assert.ok(user.email_verified_at && user.phone_verified_at);
  assert.equal(get('SELECT COUNT(*) AS n FROM signups').n, 0, 'a used sign-up cannot be replayed');
  assert.equal((await call('POST', '/auth/signup/verify', null, { signup_id: start.body.signup_id, email_code: start.body.demo.email, sms_code: start.body.demo.sms })).status, 410);
  assert.equal((await call('POST', '/auth/signup/start', null, details())).status, 409, 'email already registered');
  assert.equal((await call('POST', '/auth/login', null, { email: 'asha@example.com', password: 'password123' })).status, 200);
});

test('five wrong tries cancel the sign-up', async () => {
  const start = (await call('POST', '/auth/signup/start', null, details({ email: 'guess@example.com', mobile: '9000000001' }))).body;
  let last;
  for (let i = 0; i < 5; i++) last = await call('POST', '/auth/signup/verify', null, { signup_id: start.signup_id, email_code: 'abc', sms_code: 'abc' });
  assert.equal(last.status, 410);
  assert.match(last.body.error, /Too many wrong codes/);
  assert.equal((await call('POST', '/auth/signup/verify', null, { signup_id: start.signup_id, email_code: start.demo.email, sms_code: start.demo.sms })).status, 410);
});

test('expired sign-ups are refused', async () => {
  const start = (await call('POST', '/auth/signup/start', null, details({ email: 'late@example.com', mobile: '9000000002' }))).body;
  run('UPDATE signups SET expires_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), start.signup_id);
  const r = await call('POST', '/auth/signup/verify', null, { signup_id: start.signup_id, email_code: start.demo.email, sms_code: start.demo.sms });
  assert.equal(r.status, 410);
});

test('resend waits 30 seconds, replaces the code, and is capped', async () => {
  const start = (await call('POST', '/auth/signup/start', null, details({ email: 'resend@example.com', mobile: '9000000003' }))).body;
  const early = await call('POST', '/auth/signup/resend', null, { signup_id: start.signup_id, channel: 'sms' });
  assert.equal(early.status, 429);
  assert.match(early.body.error, /wait \d+ seconds/);
  const rewind = () => run("UPDATE signups SET sms_sent_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", start.signup_id);
  rewind();
  const again = await call('POST', '/auth/signup/resend', null, { signup_id: start.signup_id, channel: 'sms' });
  assert.equal(again.status, 200);
  assert.ok(again.body.demo.sms && !again.body.demo.email);
  if (again.body.demo.sms !== start.demo.sms) {
    const old = await call('POST', '/auth/signup/verify', null, { signup_id: start.signup_id, email_code: start.demo.email, sms_code: start.demo.sms });
    assert.equal(old.status, 400, 'the earlier SMS code no longer works');
  }
  // 5 sends per channel per sign-up (the first one plus 4 resends).
  for (let i = 0; i < 3; i++) { rewind(); assert.equal((await call('POST', '/auth/signup/resend', null, { signup_id: start.signup_id, channel: 'sms' })).status, 200); }
  rewind();
  const capped = await call('POST', '/auth/signup/resend', null, { signup_id: start.signup_id, channel: 'sms' });
  assert.equal(capped.status, 429);
  assert.match(capped.body.error, /No more codes/);
});

test('one phone number gets at most 5 codes an hour', async () => {
  for (let i = 0; i < 5; i++) {
    assert.equal((await call('POST', '/auth/signup/start', null, details({ email: `cap${i}@example.com`, mobile: '9000000004' }))).status, 201);
  }
  const sixth = await call('POST', '/auth/signup/start', null, details({ email: 'cap6@example.com', mobile: '+91 90000 00004' }));
  assert.equal(sixth.status, 429);
});

test('a school that signs up with codes still waits for admin approval', async () => {
  const start = (await call('POST', '/auth/signup/start', null, details({ role: 'school', name: 'Sunbeam', email: 'sunbeam@example.com', mobile: '9000000005' }))).body;
  const { token } = (await call('POST', '/auth/signup/verify', null, { signup_id: start.signup_id, email_code: start.demo.email, sms_code: start.demo.sms })).body;
  const me = (await call('GET', '/me', token)).body;
  assert.equal(me.profile.approval_status, 'pending');
  assert.equal(me.profile.mobile, '+919000000005');
});

test('SMS Gateway for Android: codes go to the gateway, not the browser', async (t) => {
  const gw = await fakeGateway();
  Object.assign(process.env, { SMS_PROVIDER: 'android-sms-gateway', SMS_GATEWAY_URL: gw.url + '/3rdparty/v1/', SMS_GATEWAY_USERNAME: 'user', SMS_GATEWAY_PASSWORD: 'pass' });
  t.after(() => { for (const k of ['SMS_PROVIDER', 'SMS_GATEWAY_URL', 'SMS_GATEWAY_USERNAME', 'SMS_GATEWAY_PASSWORD']) delete process.env[k]; gw.close(); });
  const start = (await call('POST', '/auth/signup/start', null, details({ email: 'gw1@example.com', mobile: '9000000006' }))).body;
  assert.equal(start.demo.sms, undefined);
  assert.ok(start.demo.email, 'email is still in demo mode without SMTP');
  assert.equal(gw.got.length, 1);
  const [sent] = gw.got;
  assert.equal(sent.path, '/3rdparty/v1/message');
  assert.equal(sent.headers.authorization, 'Basic ' + Buffer.from('user:pass').toString('base64'));
  assert.deepEqual(sent.body.phoneNumbers, ['+919000000006']);
  const code = codeIn(sent.body.textMessage.text);
  const ok = await call('POST', '/auth/signup/verify', null, { signup_id: start.signup_id, email_code: start.demo.email, sms_code: code });
  assert.equal(ok.status, 201);
});

test('textbee and webhook gateways get the right request', async (t) => {
  const gw = await fakeGateway();
  t.after(() => { for (const k of ['SMS_PROVIDER', 'SMS_GATEWAY_URL', 'SMS_GATEWAY_API_KEY', 'SMS_WEBHOOK_URL', 'SMS_WEBHOOK_TOKEN']) delete process.env[k]; gw.close(); });
  Object.assign(process.env, { SMS_PROVIDER: 'textbee', SMS_GATEWAY_URL: gw.url + '/api/v1', SMS_GATEWAY_API_KEY: 'k123' });
  await call('POST', '/auth/signup/start', null, details({ email: 'tb@example.com', mobile: '9000000007' }));
  assert.equal(gw.got[0].path, '/api/v1/gateway/send-sms');
  assert.equal(gw.got[0].headers['x-api-key'], 'k123');
  assert.deepEqual(gw.got[0].body.recipients, ['+919000000007']);
  assert.match(gw.got[0].body.message, /\d{6}/);

  Object.assign(process.env, { SMS_PROVIDER: 'webhook', SMS_WEBHOOK_URL: gw.url + '/hook', SMS_WEBHOOK_TOKEN: 'tok' });
  await call('POST', '/auth/signup/start', null, details({ email: 'wh@example.com', mobile: '9000000008' }));
  assert.equal(gw.got[1].path, '/hook');
  assert.equal(gw.got[1].headers.authorization, 'Bearer tok');
  assert.equal(gw.got[1].body.to, '+919000000008');
});

test('a failed SMS stores nothing and says so', async (t) => {
  const gw = await fakeGateway(500);
  Object.assign(process.env, { SMS_PROVIDER: 'webhook', SMS_WEBHOOK_URL: gw.url });
  t.after(() => { delete process.env.SMS_PROVIDER; delete process.env.SMS_WEBHOOK_URL; gw.close(); });
  const r = await call('POST', '/auth/signup/start', null, details({ email: 'fail@example.com', mobile: '9000000009' }));
  assert.equal(r.status, 502);
  assert.match(r.body.error, /could not send the SMS code/);
  assert.equal(get("SELECT COUNT(*) AS n FROM signups WHERE email = 'fail@example.com'").n, 0);
});

test('OTP_REQUIRE_DELIVERY turns demo mode off', async (t) => {
  process.env.OTP_REQUIRE_DELIVERY = '1';
  t.after(() => { delete process.env.OTP_REQUIRE_DELIVERY; });
  const r = await call('POST', '/auth/signup/start', null, details({ email: 'strict@example.com', mobile: '9000000010' }));
  assert.equal(r.status, 502);
  assert.match(r.body.error, /not set up/);
});
