process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.SITE_URL = 'https://jobs.example.com/';
delete process.env.SMTP_URL;
delete process.env.SMS_PROVIDER;

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const { app } = await import('../src/app.js');
const { run, get } = await import('../src/db.js');
const { testOutbox } = await import('../src/mailer.js');

let server, base;
before(() => new Promise((r) => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}/api`; r(); }); }));
after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
let phoneSeq = 0;
const register = async (role, email, name, extra = {}) => {
  const start = (await call('POST', '/auth/signup/start', null,
    { role, email, name, mobile: `98${String(10000000 + ++phoneSeq)}`, password: 'password123', ...extra })).body;
  return (await call('POST', '/auth/signup/verify', null,
    { signup_id: start.signup_id, email_code: start.demo.email, sms_code: start.demo.sms })).body.token;
};
const approveAll = () => run("UPDATE orgs SET approval_status = 'approved'");

// Indore schools ~4 km apart, one in Bhopal (~170 km away).
const VIJAY_NAGAR = { lat: 22.7533, lng: 75.8937 };
let ids = {};

before(async () => {
  if (!base) await new Promise((r) => { const t = setInterval(() => { if (base) { clearInterval(t); r(); } }, 5); });
  const mk = async (email, profile, vacancies) => {
    const tok = await register('school', email, profile.name);
    await call('PUT', '/profile', tok, { mobile: '9876500000', email, ...profile });
    return { tok, vac: await Promise.all(vacancies.map(async (v) => (await call('POST', '/vacancies', tok, v)).body.id)) };
  };
  const green = await mk('green@example.com', { name: 'Green Valley', address: 'Bicholi Mardana, Indore', lat: 22.7106, lng: 75.9273, affiliation_body: 'CBSE', affiliation_no: '1' },
    [{ title: 'TGT Mathematics', subject: 'Mathematics', min_level: 3, salary_min: 30000, salary_max: 40000 },
     { title: 'PRT English', subject: 'English', min_level: 3, salary_min: 20000, salary_max: 25000 }]);
  const lake = await mk('lake@example.com', { name: 'Lakeside School', address: 'Shyamla Hills, Bhopal', lat: 23.2441, lng: 77.3986, affiliation_body: 'MP Board', affiliation_no: '2' },
    [{ title: 'PGT Physics', subject: 'Physics', min_level: 4, salary_min: 45000, salary_max: 55000 }]);
  const near = await mk('near@example.com', { name: 'Vijay Public School', address: 'Vijay Nagar, Indore', lat: 22.7540, lng: 75.8950, affiliation_body: 'CBSE', affiliation_no: '3' },
    [{ title: 'TGT Science', subject: 'Science', min_level: 3, salary_min: 28000, salary_max: 35000 }]);
  approveAll();
  // Registered after approval: still waiting, so offline.
  const pending = await mk('pending@example.com', { name: 'Waiting Academy', address: 'Indore', affiliation_body: 'ICSE', affiliation_no: '4' },
    [{ title: 'Hidden job', subject: 'Mathematics', min_level: 3 }]);
  ids = { green, lake, near, pending, greenId: get("SELECT user_id FROM orgs WHERE name = 'Green Valley'").user_id };
});

test('anyone can browse open vacancies without an account', async () => {
  const r = await call('GET', '/public/vacancies');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.map((v) => v.title).sort(), ['PGT Physics', 'PRT English', 'TGT Mathematics', 'TGT Science']);
  assert.ok(!r.body.some((v) => v.title === 'Hidden job'), 'schools waiting for approval stay offline');
  assert.equal(r.body[0].distance_km, null, 'no distance without a location');
  assert.equal(r.body[0].eligible, undefined, 'no eligibility for anonymous visitors');
  const one = await call('GET', `/public/vacancies/${ids.green.vac[0]}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.school_name, 'Green Valley');
  assert.equal((await call('GET', `/public/vacancies/${ids.pending.vac[0]}`)).status, 404);
});

test('search by school, board, place, salary and keyword', async () => {
  const titles = async (qs) => (await call('GET', `/public/vacancies?${qs}`)).body.map((v) => v.title).sort();
  assert.deepEqual(await titles(`school_id=${ids.greenId}`), ['PRT English', 'TGT Mathematics']);
  assert.deepEqual(await titles('board=CBSE'), ['PRT English', 'TGT Mathematics', 'TGT Science']);
  assert.deepEqual(await titles('location=bhopal'), ['PGT Physics']);
  assert.deepEqual(await titles('min_salary=36000'), ['PGT Physics', 'TGT Mathematics']);
  assert.deepEqual(await titles('q=science'), ['TGT Science']);
  const f = (await call('GET', '/public/filters')).body;
  assert.deepEqual(f.boards, ['CBSE', 'MP Board']);
  assert.deepEqual(f.schools.map((s) => [s.name, s.open_count]), [['Green Valley', 2], ['Lakeside School', 1], ['Vijay Public School', 1]]);
});

test('distance from the visitor: nearest first and a radius', async () => {
  const at = `lat=${VIJAY_NAGAR.lat}&lng=${VIJAY_NAGAR.lng}`;
  const near = (await call('GET', `/public/vacancies?${at}&sort=distance`)).body;
  assert.equal(near[0].title, 'TGT Science');
  assert.ok(near[0].distance_km < 1);
  assert.equal(near.at(-1).title, 'PGT Physics');
  assert.ok(near.at(-1).distance_km > 150);
  const within = (await call('GET', `/public/vacancies?${at}&max_km=25`)).body.map((v) => v.title).sort();
  assert.deepEqual(within, ['PRT English', 'TGT Mathematics', 'TGT Science']);
  assert.equal((await call('GET', `/public/vacancies/${ids.lake.vac[0]}?${at}`)).body.distance_km > 150, true);
  assert.equal((await call('GET', '/public/vacancies?lat=999&lng=1&max_km=5')).body.length, 4, 'a bad location is ignored');
});

test('signed-in teachers get distance from their profile, or from the device when given', async () => {
  const tok = await register('teacher', 'asha@example.com', 'Asha');
  await call('PUT', '/profile', tok, { name: 'Asha', mobile: '9876543210', ...VIJAY_NAGAR, subjects: ['Mathematics'], qualifications: [{ level: 3, degree: 'B.Sc' }] });
  const mine = (await call('GET', '/vacancies?sort=distance', tok)).body;
  assert.equal(mine[0].title, 'TGT Science');
  assert.equal(typeof mine[0].eligible, 'boolean');
  const fromBhopal = (await call('GET', '/vacancies?sort=distance&lat=23.25&lng=77.40', tok)).body;
  assert.equal(fromBhopal[0].title, 'PGT Physics');
});

test('email alerts: only teachers who turned them on are emailed, and only for jobs they match', async () => {
  const on = await register('teacher', 'on@example.com', 'Ravi', { email_alerts: true });
  const off = await register('teacher', 'off@example.com', 'Meena');
  const later = await register('teacher', 'later@example.com', 'Kiran');
  const maths = { name: 'x', mobile: '9876543210', subjects: ['Mathematics'], qualifications: [{ level: 4, degree: 'M.Sc' }] };
  for (const t of [on, off, later]) await call('PUT', '/profile', t, maths);
  assert.equal((await call('GET', '/me', on)).body.user.email_alerts, 1);
  assert.equal((await call('GET', '/me', off)).body.user.email_alerts, 0);
  assert.deepEqual((await call('PUT', '/settings/alerts', later, { email_alerts: true })).body, { email_alerts: 1 });
  assert.equal((await call('PUT', '/settings/alerts', ids.green.tok, { email_alerts: true })).status, 403, 'teachers only');

  testOutbox.length = 0;
  await call('POST', '/vacancies', ids.green.tok, { title: 'PGT Mathematics', subject: 'Mathematics', min_level: 4, salary_min: 50000, salary_max: 60000 });
  const to = testOutbox.map((m) => m.to).sort();
  assert.deepEqual(to, ['later@example.com', 'on@example.com']);
  const mail = testOutbox[0];
  assert.match(mail.subject, /PGT Mathematics at Green Valley/);
  assert.match(mail.text, /https:\/\/jobs\.example\.com\/jobs\/\d+/);
  assert.match(mail.text, /₹50,000 – 60,000/);

  testOutbox.length = 0;
  await call('POST', '/vacancies', ids.green.tok, { title: 'Music teacher', subject: 'Music', min_level: 3 });
  assert.equal(testOutbox.length, 0, 'no email for jobs they do not match');

  await call('PUT', '/settings/alerts', later, { email_alerts: false });
  testOutbox.length = 0;
  await call('POST', '/vacancies', ids.green.tok, { title: 'TGT Maths 2', subject: 'Mathematics', min_level: 3 });
  assert.deepEqual(testOutbox.map((m) => m.to), ['on@example.com']);
});

test('a waiting school does not trigger alerts until it is approved', async () => {
  const on = await register('teacher', 'eager@example.com', 'Eager', { email_alerts: true });
  await call('PUT', '/profile', on, { name: 'Eager', mobile: '9876543210', subjects: ['Mathematics'], qualifications: [{ level: 4, degree: 'M.Sc' }] });
  testOutbox.length = 0;
  await call('POST', '/vacancies', ids.pending.tok, { title: 'Maths at Waiting', subject: 'Mathematics', min_level: 3 });
  assert.ok(!testOutbox.some((m) => m.to === 'eager@example.com'));
});

test('schools cannot switch on teacher alerts at sign-up', async () => {
  await register('school', 'alertschool@example.com', 'Alert School', { email_alerts: true });
  assert.equal(get("SELECT email_alerts FROM users WHERE email = 'alertschool@example.com'").email_alerts, 0);
});
