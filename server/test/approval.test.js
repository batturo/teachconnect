process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_EMAIL = 'Admin@Example.com';
process.env.ADMIN_PASSWORD = 'correct horse battery';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const { app } = await import('../src/app.js');
const { runVacancyLifecycle } = await import('../src/lifecycle.js');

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
const register = async (role, email, name) => {
  const start = (await call('POST', '/auth/signup/start', null,
    { role, email, name, mobile: `98${String(10000000 + ++phoneSeq)}`, password: 'password123' })).body;
  return (await call('POST', '/auth/signup/verify', null,
    { signup_id: start.signup_id, email_code: start.demo.email, sms_code: start.demo.sms })).body.token;
};
const me = async (token) => (await call('GET', '/me', token)).body;
const updates = async (token) => (await call('GET', '/notifications', token)).body;

const maths = { title: 'TGT Mathematics', subject: 'Mathematics', min_level: 3 };
const asha = { name: 'Asha', mobile: '9876543210', subjects: ['Mathematics'], qualifications: [{ level: 3, degree: 'B.Sc' }] };

let school, college, agency, teacher, adminToken, schoolId, collegeId, vacancyId, studentId;

test('schools and colleges start out waiting for approval; agencies do not', async () => {
  school = await register('school', 'school@example.com', 'Green Valley');
  college = await register('college', 'college@example.com', 'City College');
  agency = await register('agency', 'agency@example.com', 'EduStaff');
  teacher = await register('teacher', 'asha@example.com', 'Asha');
  await call('PUT', '/profile', teacher, asha);
  assert.equal((await me(school)).profile.approval_status, 'pending');
  assert.equal((await me(college)).profile.approval_status, 'pending');
  assert.equal((await me(agency)).profile.approval_status, 'approved');
  schoolId = (await me(school)).user.id;
  collegeId = (await me(college)).user.id;
});

test('a pending school can do everything, but nothing is online', async () => {
  await call('PUT', '/profile', school, { name: 'Green Valley', address: 'Indore', mobile: '0731 255 0000', affiliation_body: 'CBSE', affiliation_no: '1030' });
  const v = await call('POST', '/vacancies', school, maths);
  assert.equal(v.status, 201);
  vacancyId = v.body.id;
  assert.equal((await call('POST', '/positions', school, { ...maths, count: 2 })).status, 201);
  assert.equal((await call('GET', '/vacancies/mine', school)).body.length, 1);

  // Teachers neither hear about it nor find it.
  assert.equal((await updates(teacher)).length, 0);
  assert.equal((await call('GET', '/vacancies', teacher)).body.length, 0);
  assert.equal((await call('GET', `/vacancies/${vacancyId}`, teacher)).status, 404);
  assert.equal((await call('POST', `/vacancies/${vacancyId}/apply`, teacher, {})).status, 404);
  // The 30-day check does not run while it is offline.
  assert.equal(runVacancyLifecycle(new Date(Date.now() + 40 * 86400000)).reminded, 0);
});

test('only the administrator can log in to the admin area', async () => {
  assert.equal((await call('POST', '/auth/login', null, { email: 'admin@example.com', password: 'wrong' })).status, 401);
  const ok = await call('POST', '/auth/login', null, { email: 'ADMIN@example.com', password: 'correct horse battery' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.role, 'admin');
  adminToken = ok.body.token;
  assert.equal((await call('GET', '/admin/me', adminToken)).body.user.role, 'admin');

  // An administrator token is not a user token, and the reverse.
  assert.equal((await call('GET', '/me', adminToken)).status, 401);
  assert.equal((await call('GET', '/vacancies/mine', adminToken)).status, 401);
  assert.equal((await call('GET', '/admin/organizations', school)).status, 401);
  assert.equal((await call('POST', `/admin/organizations/${schoolId}/approve`, teacher)).status, 401);
  assert.equal((await call('POST', '/approval/resubmit', teacher)).status, 403);
});

test('the administrator sees schools and colleges with their details', async () => {
  const orgs = (await call('GET', '/admin/organizations', adminToken)).body;
  assert.deepEqual(orgs.map((o) => o.role).sort(), ['college', 'school']);
  const gv = orgs.find((o) => o.role === 'school');
  assert.equal(gv.approval_status, 'pending');
  assert.equal(gv.affiliation_no, '1030');
  assert.equal(gv.vacancy_count, 1);
  assert.equal(gv.position_count, 2);
  assert.equal((await call('POST', `/admin/organizations/${(await me(agency)).user.id}/approve`, adminToken)).status, 404);
});

test('approving a school puts its vacancies online and tells eligible teachers', async () => {
  const before = Date.now();
  const out = await call('POST', `/admin/organizations/${schoolId}/approve`, adminToken);
  assert.equal(out.body.approval_status, 'approved');
  assert.equal((await call('POST', `/admin/organizations/${schoolId}/approve`, adminToken)).status, 409);

  assert.equal((await updates(teacher))[0].vacancy_id, vacancyId);
  assert.equal((await call('GET', '/vacancies', teacher)).body.length, 1);
  assert.equal((await updates(school))[0].type, 'approval');
  // The 30 days count from approval, not from when it was posted.
  const v = (await call('GET', `/vacancies/${vacancyId}`, school)).body;
  assert.ok(new Date(v.verified_at).getTime() >= before - 1000);
  // New vacancies from now on are announced at once.
  await call('POST', '/vacancies', school, { ...maths, title: 'PRT Maths' });
  assert.equal((await updates(teacher)).length, 2);
});

test('a pending college can add students but not apply for them', async () => {
  studentId = (await call('POST', '/teachers', college, { ...asha, name: 'Student One' })).body.id;
  assert.ok(studentId);
  const blocked = await call('POST', `/vacancies/${vacancyId}/apply`, college, { teacher_id: studentId });
  assert.equal(blocked.status, 403);
  assert.match(blocked.body.error, /waiting for approval/);

  await call('POST', `/admin/organizations/${collegeId}/approve`, adminToken);
  assert.equal((await call('POST', `/vacancies/${vacancyId}/apply`, college, { teacher_id: studentId })).status, 201);
});

test('rejecting takes a school offline; it can ask for another review', async () => {
  await call('POST', `/vacancies/${vacancyId}/apply`, teacher, {});
  const out = await call('POST', `/admin/organizations/${schoolId}/reject`, adminToken, { note: 'Affiliation number not found on the CBSE list' });
  assert.equal(out.body.approval_status, 'rejected');
  const told = (await updates(school))[0];
  assert.match(told.title, /withdrawn/);
  assert.match(told.body, /Affiliation number not found/);

  const fresher = await register('teacher', 'new@example.com', 'New');
  assert.equal((await call('GET', '/vacancies', fresher)).body.length, 0);
  assert.equal((await call('GET', `/vacancies/${vacancyId}`, fresher)).status, 404);
  // Someone who already applied can still see what they applied for.
  assert.equal((await call('GET', `/vacancies/${vacancyId}`, teacher)).status, 200);
  assert.equal((await call('GET', '/applications', teacher)).body.length, 1);

  assert.equal((await me(school)).profile.approval_note, 'Affiliation number not found on the CBSE list');
  assert.equal((await call('POST', '/approval/resubmit', school)).body.approval_status, 'pending');
  assert.equal((await call('POST', '/approval/resubmit', school)).status, 409);

  const count = (await updates(teacher)).length;
  await call('POST', `/admin/organizations/${schoolId}/approve`, adminToken);
  assert.equal((await call('GET', '/vacancies', fresher)).body.length, 2);
  // Teachers already told about these vacancies are not told again.
  assert.equal((await updates(teacher)).length, count);
});

test('no administrator exists until both settings are present', async () => {
  const saved = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  assert.equal((await call('POST', '/auth/login', null, { email: 'admin@example.com', password: '' })).status, 401);
  assert.equal((await call('GET', '/admin/organizations', adminToken)).status, 200); // token still valid until it expires
  process.env.ADMIN_EMAIL = 'someone-else@example.com';
  assert.equal((await call('GET', '/admin/organizations', adminToken)).status, 401); // changing the email signs it out
  process.env.ADMIN_PASSWORD = saved;
});
