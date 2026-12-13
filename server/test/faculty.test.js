process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const { app } = await import('../src/app.js');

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

const physics = {
  title: 'PGT Physics', subject: 'Physics', min_level: 4, teaching_qual: 'B.Ed', min_exp_years: 1,
  qualifications_note: 'M.Sc Physics', salary_min: 40000, salary_max: 50000, schedule: 'Mon-Sat 8-2', perks: 'Housing',
};
const physicsTeacher = {
  name: 'Kiran Rao', mobile: '9876500000', subjects: ['Physics'], teaching_quals: ['B.Ed'],
  qualifications: [{ level: 4, degree: 'M.Sc Physics' }],
  experience: [{ place: 'Old School', from: '2019-01', to: '2023-12' }],
};
const updates = async (token) => (await call('GET', '/notifications', token)).body;

let school, teacher, agency, managedId;

test('setup', async () => {
  school = await register('school', 'school@example.com', 'Green Valley');
  teacher = await register('teacher', 'kiran@example.com', 'Kiran Rao');
  agency = await register('agency', 'agency@example.com', 'EduStaff');
  // Approval is covered in approval.test.js; here the school is simply approved.
  (await import('../src/db.js')).run("UPDATE orgs SET approval_status = 'approved'");
  await call('PUT', '/profile', teacher, physicsTeacher);
  managedId = (await call('POST', '/teachers', agency, { ...physicsTeacher, name: 'Anil Das' })).body.id;
});

test('a school lists its teaching posts, with current staff', async () => {
  // Posting vacancies needs a complete profile; nothing is created when it is missing.
  const blocked = await call('POST', '/positions', school, { ...physics, count: 2, post_vacancies: true });
  assert.equal(blocked.status, 400);
  assert.equal((await call('GET', '/positions', school)).body.length, 0);
  await call('PUT', '/profile', school, { name: 'Green Valley', address: 'Indore', mobile: '0731 255 0000' });

  const created = await call('POST', '/positions', school, {
    ...physics, count: 3, staff: [{ name: 'Meera Iyer', mobile: '91111 22222' }, { name: '' }],
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.length, 3);
  assert.deepEqual(created.body.map((p) => p.filled), [true, false, false]);
  assert.equal(created.body[0].staff_name, 'Meera Iyer');
  assert.equal(created.body[1].min_level, 4);

  assert.equal((await call('POST', '/positions', school, { ...physics, count: 0 })).status, 400);
  assert.equal((await call('POST', '/positions', school, { title: '' })).status, 400);
  assert.equal((await call('GET', '/positions', teacher)).status, 403);
  const other = await register('school', 'other@example.com', 'Other School');
  assert.equal((await call('GET', `/positions/${created.body[0].id}`, other)).status, 404);
  assert.equal((await call('POST', `/positions/${created.body[1].id}/vacancy`, other)).status, 404);
});

test('a vacant post is advertised in one click with the same requirements', async () => {
  const [, vacant] = (await call('GET', '/positions', school)).body;
  const posted = await call('POST', `/positions/${vacant.id}/vacancy`, school);
  assert.equal(posted.status, 201);
  for (const k of Object.keys(physics)) assert.equal(posted.body[k], physics[k], k);
  assert.equal(posted.body.position_id, vacant.id);
  assert.equal((await call('POST', `/positions/${vacant.id}/vacancy`, school)).status, 409);

  // Eligible teachers (and the agency of a managed one) get it in Updates.
  assert.equal((await updates(teacher))[0].vacancy_id, posted.body.id);
  assert.match((await updates(agency))[0].title, /Anil Das/);

  const view = (await call('GET', `/positions/${vacant.id}`, school)).body;
  assert.equal(view.open_vacancy.id, posted.body.id);
  assert.equal(view.open_vacancy.application_count, 0);

  // A filled post cannot be advertised.
  const [filled] = (await call('GET', '/positions', school)).body;
  assert.equal((await call('POST', `/positions/${filled.id}/vacancy`, school)).status, 409);
});

test('hiring an applicant fills the post', async () => {
  const [filled, vacant, third] = (await call('GET', '/positions', school)).body;
  const vacancyId = vacant.open_vacancy.id;
  const app1 = (await call('POST', `/vacancies/${vacancyId}/apply`, teacher, {})).body;
  const app2 = (await call('POST', `/vacancies/${vacancyId}/apply`, agency, { teacher_id: managedId })).body;

  assert.equal((await call('POST', `/applications/${app1.id}/hire`, teacher, { position_id: vacant.id })).status, 403);
  assert.equal((await call('POST', `/applications/${app1.id}/hire`, school, { position_id: filled.id })).status, 409);

  const hired = await call('POST', `/applications/${app1.id}/hire`, school, { position_id: vacant.id, close_vacancy: true });
  assert.equal(hired.status, 200);
  assert.equal(hired.body.application.status, 'hired');
  assert.equal(hired.body.position.staff_name, 'Kiran Rao');
  assert.equal(hired.body.position.teacher.mobile, '9876500000');
  assert.equal(hired.body.position.open_vacancy, null);
  assert.equal((await call('GET', `/vacancies/${vacancyId}`, school)).body.status, 'closed');
  assert.match((await updates(teacher))[0].title, /You have been hired for "PGT Physics" at Green Valley/);

  // The managed teacher goes into the third post; the agency is told.
  const second = await call('POST', `/applications/${app2.id}/hire`, school, { position_id: third.id });
  assert.equal(second.body.position.staff_name, 'Anil Das');
  assert.match((await updates(agency))[0].title, /Anil Das has been hired/);
  assert.ok((await call('GET', '/positions', school)).body.every((p) => p.filled));
});

test('removing a teacher re-advertises the post without re-entering requirements', async () => {
  const kiran = (await call('GET', '/positions', school)).body.find((p) => p.staff_name === 'Kiran Rao');
  const before = (await updates(teacher)).length;
  const out = await call('POST', `/positions/${kiran.id}/vacate`, school, { post_vacancy: true });
  assert.equal(out.status, 200);
  assert.equal(out.body.position.filled, false);
  assert.equal(out.body.position.teacher, null);
  assert.equal(out.body.vacancy.status, 'active');
  assert.equal(out.body.vacancy.min_level, 4);
  assert.equal(out.body.vacancy.salary_max, 50000);
  assert.equal(out.body.position.open_vacancy.id, out.body.vacancy.id);
  assert.equal((await updates(teacher)).length, before + 1);
  assert.equal((await call('POST', `/positions/${kiran.id}/vacate`, school, {})).status, 409);

  // Editing the post's requirements is used by the next vacancy.
  const edited = await call('PUT', `/positions/${kiran.id}`, school, { ...physics, salary_max: 55000 });
  assert.equal(edited.body.salary_max, 55000);

  // Existing staff can be entered by hand, only into an empty post.
  const manual = await call('PUT', `/positions/${kiran.id}/staff`, school, { name: 'Ravi Shankar', mobile: '90000 11111' });
  assert.equal(manual.body.staff_name, 'Ravi Shankar');
  assert.equal(manual.body.teacher_id, null);
  assert.equal((await call('PUT', `/positions/${kiran.id}/staff`, school, { name: 'Someone' })).status, 409);
  assert.equal((await call('PUT', `/positions/${kiran.id}/staff`, school, {})).status, 409);
});

test('hiring from an ordinary vacancy can create the post', async () => {
  const v = (await call('POST', '/vacancies', school, { ...physics, title: 'Lab Assistant', subject: '', min_level: 0, teaching_qual: '', min_exp_years: 0 })).body;
  const t2 = await register('teacher', 'new@example.com', 'New Teacher');
  await call('PUT', '/profile', t2, { name: 'New Teacher', mobile: '90000 22222', qualifications: [{ level: 3, degree: 'B.Sc' }] });
  const a = (await call('POST', `/vacancies/${v.id}/apply`, t2, {})).body;
  const hired = await call('POST', `/applications/${a.id}/hire`, school, { position_id: 'new' });
  assert.equal(hired.body.position.title, 'Lab Assistant');
  assert.equal(hired.body.position.salary_min, 40000);
  const vacancy = (await call('GET', `/vacancies/${v.id}`, school)).body;
  assert.equal(vacancy.position_id, hired.body.position.id);
  assert.equal(vacancy.status, 'active'); // close_vacancy was not asked for
});

test('deleting a hired teacher profile keeps the name on the faculty list', async () => {
  await call('DELETE', `/teachers/${managedId}`, agency);
  const anil = (await call('GET', '/positions', school)).body.find((p) => p.staff_name === 'Anil Das');
  assert.equal(anil.teacher_id, null);
  assert.equal(anil.filled, true);

  const count = (await call('GET', '/positions', school)).body.length;
  assert.equal((await call('DELETE', `/positions/${anil.id}`, school)).status, 200);
  assert.equal((await call('GET', '/positions', school)).body.length, count - 1);
});
