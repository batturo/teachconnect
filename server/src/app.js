import express from 'express';
import cors from 'cors';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, get, all, run, now, notify } from './db.js';
import {
  hashPassword, verifyPassword, signToken, requireAuth, requireRole, rateLimit,
  checkAdminLogin, signAdminToken, requireAdmin,
} from './auth.js';
import { eligibility, experienceYears, distanceKm } from './matching.js';
import { sendMail } from './mailer.js';
import * as otp from './otp.js';
import { randomBytes } from 'node:crypto';
import {
  ROLES, ORG_ROLES, LEVELS, TEACHING_QUALS, SUBJECTS, APPLICATION_STATUSES, INTERVIEW_MODES,
} from './constants.js';

export const app = express();
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '200kb' }));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// ---------- input helpers ----------
const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\+?[\d\s-]{7,16}$/;

function coords(body) {
  const lat = num(body.lat), lng = num(body.lng);
  if (lat == null || lng == null) return { lat: null, lng: null };
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, 'Invalid GPS location.');
  return { lat, lng };
}

function checkContact(mobile, email) {
  if (mobile && !MOBILE_RE.test(mobile)) fail(400, 'Please enter a valid mobile number.');
  if (email && !EMAIL_RE.test(email)) fail(400, 'Please enter a valid email ID.');
}

function teacherInput(body) {
  const name = str(body.name, 120);
  if (!name) fail(400, 'Name is required.');
  const mobile = str(body.mobile, 20), email = str(body.email, 200).toLowerCase();
  checkContact(mobile, email);
  const list = (v) => (Array.isArray(v) ? v.slice(0, 30) : []);
  const qualifications = list(body.qualifications)
    .map((q) => ({
      level: LEVELS.some((l) => l.id === Number(q?.level)) ? Number(q.level) : 0,
      degree: str(q?.degree, 120), institution: str(q?.institution, 200), year: str(String(q?.year ?? ''), 4),
    }))
    .filter((q) => q.level && q.degree);
  const month = (v) => (/^\d{4}-\d{2}$/.test(v) ? v : '');
  const experience = list(body.experience)
    .map((e) => ({ place: str(e?.place, 200), role: str(e?.role, 120), from: month(e?.from), to: month(e?.to) }))
    .filter((e) => e.place && e.from);
  const subjects = [...new Set(list(body.subjects).map((s) => str(s, 60)).filter(Boolean))];
  const teaching_quals = list(body.teaching_quals).filter((q) => TEACHING_QUALS.includes(q));
  return {
    name, father_name: str(body.father_name, 120), mother_name: str(body.mother_name, 120),
    mobile, email, address: str(body.address, 500), ...coords(body),
    qualifications: JSON.stringify(qualifications), experience: JSON.stringify(experience),
    subjects: JSON.stringify(subjects), teaching_quals: JSON.stringify(teaching_quals),
    additional_info: str(body.additional_info, 4000),
    max_level: Math.max(0, ...qualifications.map((q) => q.level)),
    exp_years: experienceYears(experience),
  };
}

const TEACHER_COLS = ['name', 'father_name', 'mother_name', 'mobile', 'email', 'address', 'lat', 'lng',
  'qualifications', 'experience', 'subjects', 'teaching_quals', 'additional_info', 'max_level', 'exp_years'];

function saveTeacher(id, data) {
  run(`UPDATE teachers SET ${TEACHER_COLS.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ...TEACHER_COLS.map((c) => data[c]), now(), id);
}

function parseTeacher(t) {
  if (!t) return null;
  for (const k of ['qualifications', 'experience', 'subjects', 'teaching_quals']) t[k] = JSON.parse(t[k]);
  return t;
}

function vacancyInput(body) {
  const title = str(body.title, 150);
  if (!title) fail(400, 'A title for the vacancy is required.');
  const min_level = num(body.min_level) ?? 0;
  if (min_level !== 0 && !LEVELS.some((l) => l.id === min_level)) fail(400, 'Invalid education level.');
  const teaching_qual = str(body.teaching_qual, 40);
  if (teaching_qual && !TEACHING_QUALS.includes(teaching_qual)) fail(400, 'Invalid teaching qualification.');
  const salary_min = num(body.salary_min), salary_max = num(body.salary_max);
  if ((salary_min ?? 0) < 0 || (salary_max ?? 0) < 0) fail(400, 'Salary cannot be negative.');
  if (salary_min != null && salary_max != null && salary_max < salary_min) {
    fail(400, 'Maximum salary cannot be lower than minimum salary.');
  }
  const min_exp_years = Math.max(0, num(body.min_exp_years) ?? 0);
  return {
    title, subject: str(body.subject, 60), description: str(body.description, 4000),
    min_level, teaching_qual, qualifications_note: str(body.qualifications_note, 1000),
    min_exp_years, experience_note: str(body.experience_note, 1000),
    salary_min, salary_max, schedule: str(body.schedule, 500), perks: str(body.perks, 2000),
  };
}
const VACANCY_COLS = ['title', 'subject', 'description', 'min_level', 'teaching_qual', 'qualifications_note',
  'min_exp_years', 'experience_note', 'salary_min', 'salary_max', 'schedule', 'perks'];

// ---------- lookups ----------
const VACANCY_SELECT = `
  SELECT v.*, o.name AS school_name, o.address AS school_address, o.affiliation_body AS school_board,
         o.website AS school_website, o.lat AS school_lat, o.lng AS school_lng
  FROM vacancies v JOIN orgs o ON o.user_id = v.school_id`;
const OPEN = "v.status IN ('active','pending_verification')";
// What job seekers may see: open vacancies of approved schools.
const LIVE = `${OPEN} AND o.approval_status = 'approved'`;
// Schools and colleges need an administrator's approval before they are online.
const NEEDS_APPROVAL = ['school', 'college'];

// Teachers the current user may act for: themselves, or the ones they manage.
function myTeachers(user) {
  if (user.role === 'teacher') return all('SELECT * FROM teachers WHERE user_id = ?', user.id).map(parseTeacher);
  if (user.role === 'agency' || user.role === 'college') {
    return all('SELECT * FROM teachers WHERE managed_by = ? ORDER BY name', user.id).map(parseTeacher);
  }
  return [];
}

function teacherFor(user, teacherId) {
  const mine = myTeachers(user);
  const t = user.role === 'teacher' ? mine[0] : mine.find((x) => x.id === Number(teacherId));
  if (!t) fail(user.role === 'teacher' ? 400 : 404, user.role === 'teacher' ? 'Please complete your profile first.' : 'Teacher not found.');
  return t;
}

const teacherOwner = (t) => t.user_id ?? t.managed_by;

function ownVacancy(user, id) {
  const v = get('SELECT * FROM vacancies WHERE id = ?', id);
  if (!v || v.school_id !== user.id) fail(404, 'Vacancy not found.');
  return v;
}

function decorate(v, teacher) {
  const out = { ...v };
  if (teacher) {
    Object.assign(out, eligibility(teacher, v));
    out.distance_km = distanceKm(teacher, { lat: v.school_lat, lng: v.school_lng });
  }
  return out;
}

const wrap = (fn) => (req, res, next) => {
  try { const r = fn(req, res); if (r && typeof r.catch === 'function') r.catch(next); } catch (e) { next(e); }
};
const api = express.Router();

// ---------- public ----------
api.get('/meta', (req, res) => res.json({
  levels: LEVELS, teachingQuals: TEACHING_QUALS, subjects: SUBJECTS,
  applicationStatuses: APPLICATION_STATUSES, interviewModes: INTERVIEW_MODES,
}));

// ---------- job search (shared by the public list and signed-in seekers) ----------
const like = (v) => `%${v.replace(/[%_]/g, '')}%`;
function coordsFrom(query) {
  const lat = num(query.lat), lng = num(query.lng);
  if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}
// origin: where distances are measured from (a {lat, lng} or a teacher with lat/lng), or null.
function searchVacancies(query, { teacher = null, origin = null } = {}) {
  const where = [LIVE], params = [];
  const q = str(query.q, 100), subject = str(query.subject, 60), location = str(query.location, 100);
  const board = str(query.board, 100);
  if (q) {
    where.push('(v.title LIKE ? OR v.subject LIKE ? OR v.description LIKE ? OR o.name LIKE ? OR o.address LIKE ?)');
    params.push(...Array(5).fill(like(q)));
  }
  if (subject) { where.push('v.subject LIKE ?'); params.push(like(subject)); }
  if (location) { where.push('o.address LIKE ?'); params.push(like(location)); }
  if (board) { where.push('o.affiliation_body = ?'); params.push(board); }
  const schoolId = num(query.school_id);
  if (schoolId != null) { where.push('v.school_id = ?'); params.push(schoolId); }
  const minSalary = num(query.min_salary);
  if (minSalary != null) { where.push('COALESCE(v.salary_max, v.salary_min) >= ?'); params.push(minSalary); }

  let rows = all(`${VACANCY_SELECT} WHERE ${where.join(' AND ')} ORDER BY v.created_at DESC LIMIT 500`, ...params)
    .map((v) => decorate(v, teacher));
  const from = origin ?? (teacher?.lat != null ? teacher : null);
  for (const v of rows) v.distance_km = from ? distanceKm(from, { lat: v.school_lat, lng: v.school_lng }) : null;
  const maxKm = num(query.max_km);
  if (maxKm != null && from) rows = rows.filter((v) => v.distance_km != null && v.distance_km <= maxKm);
  if (query.sort === 'distance') rows.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
  if (query.sort === 'salary') rows.sort((a, b) => (b.salary_max ?? b.salary_min ?? 0) - (a.salary_max ?? a.salary_min ?? 0));
  return { rows: rows.slice(0, 300), measuredFrom: from ? (origin ? 'location' : 'profile') : null };
}

// Anyone may browse open vacancies of approved schools; applying needs an account.
api.get('/public/vacancies', wrap((req, res) => {
  const { rows } = searchVacancies(req.query, { origin: coordsFrom(req.query) });
  res.json(rows);
}));
api.get('/public/vacancies/:id', wrap((req, res) => {
  const v = get(`${VACANCY_SELECT} WHERE v.id = ? AND ${LIVE}`, num(req.params.id));
  if (!v) fail(404, 'This vacancy is not open any more.');
  const from = coordsFrom(req.query);
  res.json({ ...v, distance_km: from ? distanceKm(from, { lat: v.school_lat, lng: v.school_lng }) : null });
}));
// Choices for the search filters: schools with open vacancies, and their boards.
api.get('/public/filters', wrap((req, res) => {
  const schools = all(`SELECT o.user_id AS id, o.name, o.address, o.affiliation_body AS board, COUNT(*) AS open_count
    FROM vacancies v JOIN orgs o ON o.user_id = v.school_id WHERE ${LIVE} GROUP BY o.user_id ORDER BY o.name`);
  const boards = [...new Set(schools.map((s) => s.board).filter(Boolean))].sort();
  res.json({ schools, boards });
}));

// ---------- sign-up with email + SMS codes ----------
// Step 1 checks the details and sends both codes; step 2 creates the account once both codes match.
// Teachers added by an agency or college are not accounts and need no codes.
export function createAccount({ role, name, email, mobile, password_hash, verified = true, email_alerts = 0 }) {
  db.exec('BEGIN');
  try {
    const at = now();
    const { lastInsertRowid } = run(
      'INSERT INTO users (role, email, password_hash, created_at, mobile, email_verified_at, phone_verified_at, email_alerts) VALUES (?,?,?,?,?,?,?,?)',
      role, email, password_hash, at, mobile, verified ? at : null, verified ? at : null, role === 'teacher' && email_alerts ? 1 : 0);
    const id = Number(lastInsertRowid);
    if (role === 'teacher') {
      run('INSERT INTO teachers (user_id, name, email, mobile, created_at, updated_at) VALUES (?,?,?,?,?,?)', id, name, email, mobile, at, at);
    } else {
      run('INSERT INTO orgs (user_id, name, email, mobile, approval_status) VALUES (?,?,?,?,?)',
        id, name, email, mobile, NEEDS_APPROVAL.includes(role) ? 'pending' : 'approved');
    }
    db.exec('COMMIT');
    if (NEEDS_APPROVAL.includes(role)) {
      sendMail(process.env.ADMIN_EMAIL, `New ${role} waiting for approval: ${name}`,
        `${name} (${email}, ${mobile}) registered as a ${role}. Review it in the administrator area.`);
    }
    return { id, role };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

const hourAgo = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();
function checkHourlyCap(...targets) {
  run('DELETE FROM otp_sends WHERE sent_at < ?', hourAgo());
  for (const t of targets) {
    if (get('SELECT COUNT(*) AS n FROM otp_sends WHERE target = ? AND sent_at >= ?', t, hourAgo()).n >= otp.HOURLY_CAP) {
      fail(429, 'Too many codes were sent to this email ID or mobile number. Please try again in an hour.');
    }
  }
}
const recordSend = (target) => run('INSERT INTO otp_sends (target, sent_at) VALUES (?,?)', target, now());
const liveSignup = (id) => {
  const s = get('SELECT * FROM signups WHERE id = ?', str(id, 64));
  if (!s || s.expires_at < now()) fail(410, 'This sign-up has expired. Please start again.');
  return s;
};
const demoOf = (email, sms) => {
  const demo = {};
  if (email.demo) demo.email = email.demo;
  if (sms.demo) demo.sms = sms.demo;
  return demo;
};

api.post('/auth/signup/start', rateLimit(20, 15 * 60 * 1000), wrap(async (req, res) => {
  const role = str(req.body.role, 20), email = str(req.body.email, 200).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const name = str(req.body.name, 120);
  const mobile = otp.normalizePhone(req.body.mobile);
  if (!ROLES.includes(role)) fail(400, 'Please choose an account type.');
  if (!name) fail(400, 'Name is required.');
  if (!EMAIL_RE.test(email)) fail(400, 'Please enter a valid email ID.');
  if (!mobile) fail(400, 'Please enter a valid mobile number, e.g. 98765 43210 or +91 98765 43210.');
  if (password.length < 8) fail(400, 'Password must be at least 8 characters.');
  if (get('SELECT 1 FROM users WHERE email = ?', email)) fail(409, 'An account with this email already exists.');
  checkHourlyCap(email, mobile);

  const id = randomBytes(16).toString('hex');
  const emailCode = otp.newCode(), smsCode = otp.newCode();
  // Send first, store after: nothing is kept for a sign-up whose codes could not be delivered.
  const [sentEmail, sentSms] = await Promise.all([otp.sendEmailCode(email, emailCode), otp.sendSmsCode(mobile, smsCode)]);
  const at = now();
  run('DELETE FROM signups WHERE email = ? OR expires_at < ?', email, at);
  run(`INSERT INTO signups (id, role, name, email, mobile, password_hash, email_alerts, email_code_hash, sms_code_hash,
         email_sent_at, sms_sent_at, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, role, name, email, mobile, hashPassword(password), req.body.email_alerts === true ? 1 : 0, otp.hashCode(id, emailCode), otp.hashCode(id, smsCode),
    at, at, new Date(Date.now() + otp.CODE_TTL_MS).toISOString(), at);
  recordSend(email); recordSend(mobile);
  res.status(201).json({
    signup_id: id, email: otp.maskEmail(email), mobile: otp.maskPhone(mobile),
    resend_after: otp.RESEND_AFTER_MS / 1000, demo: demoOf(sentEmail, sentSms),
  });
}));

api.post('/auth/signup/resend', rateLimit(30, 15 * 60 * 1000), wrap(async (req, res) => {
  const s = liveSignup(req.body.signup_id);
  const channel = req.body.channel === 'sms' ? 'sms' : 'email';
  const target = channel === 'sms' ? s.mobile : s.email;
  const wait = Date.parse(s[`${channel}_sent_at`]) + otp.RESEND_AFTER_MS - Date.now();
  if (wait > 0) fail(429, `Please wait ${Math.ceil(wait / 1000)} seconds before asking for another code.`);
  if (s[`${channel}_sends`] >= otp.MAX_SENDS) fail(429, 'No more codes can be sent for this sign-up. Please start again later.');
  checkHourlyCap(target);
  const code = otp.newCode();
  const sent = channel === 'sms' ? await otp.sendSmsCode(target, code) : await otp.sendEmailCode(target, code);
  run(`UPDATE signups SET ${channel}_code_hash = ?, ${channel}_sends = ${channel}_sends + 1, ${channel}_sent_at = ?, expires_at = ? WHERE id = ?`,
    otp.hashCode(s.id, code), now(), new Date(Date.now() + otp.CODE_TTL_MS).toISOString(), s.id);
  recordSend(target);
  res.json({ resend_after: otp.RESEND_AFTER_MS / 1000, demo: demoOf(channel === 'email' ? sent : {}, channel === 'sms' ? sent : {}) });
}));

api.post('/auth/signup/verify', rateLimit(30, 15 * 60 * 1000), wrap((req, res) => {
  const s = liveSignup(req.body.signup_id);
  const emailOk = otp.codeMatches(s.id, req.body.email_code, s.email_code_hash);
  const smsOk = otp.codeMatches(s.id, req.body.sms_code, s.sms_code_hash);
  if (!emailOk || !smsOk) {
    // Counted even though the request fails, so the serverless adapter must save it (x-db-write).
    res.set('x-db-write', '1');
    const attempts = s.attempts + 1;
    if (attempts >= otp.MAX_ATTEMPTS) {
      run('DELETE FROM signups WHERE id = ?', s.id);
      fail(410, 'Too many wrong codes. Please start the sign-up again.');
    }
    run('UPDATE signups SET attempts = ? WHERE id = ?', attempts, s.id);
    const which = !emailOk && !smsOk ? 'Both codes are' : !emailOk ? 'The email code is' : 'The SMS code is';
    const left = otp.MAX_ATTEMPTS - attempts;
    fail(400, `${which} not correct. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
  }
  run('DELETE FROM signups WHERE id = ?', s.id);
  if (get('SELECT 1 FROM users WHERE email = ?', s.email)) fail(409, 'An account with this email already exists.');
  const user = createAccount(s);
  res.status(201).json({ token: signToken(user) });
}));

api.post('/auth/login', rateLimit(20, 15 * 60 * 1000), wrap((req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  if (checkAdminLogin(email, req.body.password)) return res.json({ token: signAdminToken(), role: 'admin' });
  const user = get('SELECT * FROM users WHERE email = ?', email);
  if (!user || typeof req.body.password !== 'string' || !verifyPassword(req.body.password, user.password_hash)) {
    fail(401, 'Incorrect email or password.');
  }
  res.json({ token: signToken(user) });
}));

// ---------- administrator: approving schools and colleges ----------
const admin = express.Router();
admin.use(requireAdmin);

admin.get('/me', (req, res) => res.json({ user: { id: 'admin', role: 'admin', email: req.admin.email }, profile: null, unread: 0 }));

admin.get('/organizations', wrap((req, res) => {
  const rows = all(`
    SELECT o.*, u.role, u.email AS login_email, u.created_at,
      (SELECT COUNT(*) FROM vacancies v WHERE v.school_id = o.user_id) AS vacancy_count,
      (SELECT COUNT(*) FROM vacancies v WHERE v.school_id = o.user_id AND v.status IN ('active','pending_verification')) AS open_vacancy_count,
      (SELECT COUNT(*) FROM positions p WHERE p.school_id = o.user_id) AS position_count,
      (SELECT COUNT(*) FROM teachers t WHERE t.managed_by = o.user_id) AS teacher_count
    FROM orgs o JOIN users u ON u.id = o.user_id
    WHERE u.role IN ('school','college')
    ORDER BY CASE o.approval_status WHEN 'pending' THEN 0 ELSE 1 END, u.created_at DESC`);
  res.json(rows);
}));

function reviewTarget(id) {
  const org = get("SELECT o.*, u.role, u.email AS login_email FROM orgs o JOIN users u ON u.id = o.user_id WHERE o.user_id = ? AND u.role IN ('school','college')", id);
  if (!org) fail(404, 'Organisation not found.');
  return org;
}

admin.post('/organizations/:id/approve', wrap((req, res) => {
  const org = reviewTarget(req.params.id);
  if (org.approval_status === 'approved') fail(409, 'Already approved.');
  run("UPDATE orgs SET approval_status = 'approved', approval_note = '', reviewed_at = ? WHERE user_id = ?", now(), org.user_id);
  // The school's open vacancies go online now: the 30-day clock starts today and eligible teachers are told.
  const open = all("SELECT * FROM vacancies WHERE school_id = ? AND status IN ('active','pending_verification')", org.user_id);
  run("UPDATE vacancies SET status = 'active', verified_at = ?, reminder_at = NULL WHERE school_id = ? AND status IN ('active','pending_verification')", now(), org.user_id);
  const fresh = get('SELECT * FROM orgs WHERE user_id = ?', org.user_id);
  // Teachers already told about a vacancy (approved before, then suspended) are not told twice.
  for (const v of open) {
    if (!get("SELECT 1 FROM notifications WHERE type = 'new_vacancy' AND vacancy_id = ?", v.id)) announce(v, fresh);
  }
  const what = org.role === 'school' ? 'Your school is approved. Your vacancies are now visible to teachers.' : 'Your college is approved. You can now apply for jobs on behalf of your students.';
  notify(org.user_id, { type: 'approval', title: what });
  sendMail(org.email || org.login_email, `${org.name} is approved on TeachConnect`, what);
  res.json(fresh);
}));

admin.post('/organizations/:id/reject', wrap((req, res) => {
  const org = reviewTarget(req.params.id);
  const note = str(req.body.note, 1000);
  run("UPDATE orgs SET approval_status = 'rejected', approval_note = ?, reviewed_at = ? WHERE user_id = ?", note, now(), org.user_id);
  const title = org.approval_status === 'approved'
    ? `Approval for ${org.name} was withdrawn. It is no longer visible to ${org.role === 'school' ? 'teachers' : 'schools'}.`
    : `${org.name} was not approved.`;
  const body = note ? `Reason: ${note}` : 'Please check your profile details and ask for another review.';
  notify(org.user_id, { type: 'approval', title, body });
  sendMail(org.email || org.login_email, title, body);
  res.json(get('SELECT * FROM orgs WHERE user_id = ?', org.user_id));
}));

api.use('/admin', admin);

// ---------- everything below needs a login ----------
api.use(requireAuth);

api.get('/me', wrap((req, res) => {
  const { user } = req;
  const profile = user.role === 'teacher'
    ? parseTeacher(get('SELECT * FROM teachers WHERE user_id = ?', user.id))
    : get('SELECT * FROM orgs WHERE user_id = ?', user.id);
  const unread = get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', user.id).n;
  res.json({ user, profile, unread });
}));

// Teachers choose whether new vacancies they are eligible for are also emailed to them.
api.put('/settings/alerts', requireRole('teacher'), wrap((req, res) => {
  const on = req.body.email_alerts === true ? 1 : 0;
  run('UPDATE users SET email_alerts = ? WHERE id = ?', on, req.user.id);
  res.json({ email_alerts: on });
}));

api.put('/profile', wrap((req, res) => {
  const { user } = req;
  if (user.role === 'teacher') {
    const t = get('SELECT id FROM teachers WHERE user_id = ?', user.id);
    saveTeacher(t.id, teacherInput(req.body));
    return res.json(parseTeacher(get('SELECT * FROM teachers WHERE id = ?', t.id)));
  }
  const name = str(req.body.name, 200);
  if (!name) fail(400, 'Name is required.');
  const mobile = str(req.body.mobile, 20), email = str(req.body.email, 200).toLowerCase();
  checkContact(mobile, email);
  const { lat, lng } = coords(req.body);
  const hasAffiliation = user.role !== 'agency';
  run(`UPDATE orgs SET name=?, address=?, lat=?, lng=?, mobile=?, website=?, email=?, affiliation_body=?, affiliation_no=? WHERE user_id=?`,
    name, str(req.body.address, 500), lat, lng, mobile, str(req.body.website, 200), email,
    hasAffiliation ? str(req.body.affiliation_body, 200) : '', hasAffiliation ? str(req.body.affiliation_no, 100) : '', user.id);
  res.json(get('SELECT * FROM orgs WHERE user_id = ?', user.id));
}));

// ---------- teachers managed by an agency or college ----------
const manager = requireRole('agency', 'college');

api.get('/teachers', manager, wrap((req, res) => {
  const openVacancies = all(`${VACANCY_SELECT} WHERE ${LIVE}`);
  res.json(myTeachers(req.user).map((t) => ({
    ...t,
    eligible_count: openVacancies.filter((v) => eligibility(t, v).eligible).length,
    application_count: get('SELECT COUNT(*) AS n FROM applications WHERE teacher_id = ?', t.id).n,
  })));
}));

api.post('/teachers', manager, wrap((req, res) => {
  const data = teacherInput(req.body);
  const { lastInsertRowid: id } = run(
    'INSERT INTO teachers (managed_by, created_at, updated_at) VALUES (?,?,?)', req.user.id, now(), now());
  saveTeacher(id, data);
  res.status(201).json(parseTeacher(get('SELECT * FROM teachers WHERE id = ?', id)));
}));

api.get('/teachers/:id', manager, wrap((req, res) => res.json(teacherFor(req.user, req.params.id))));

api.put('/teachers/:id', manager, wrap((req, res) => {
  const t = teacherFor(req.user, req.params.id);
  saveTeacher(t.id, teacherInput(req.body));
  res.json(parseTeacher(get('SELECT * FROM teachers WHERE id = ?', t.id)));
}));

api.delete('/teachers/:id', manager, wrap((req, res) => {
  const t = teacherFor(req.user, req.params.id);
  run('DELETE FROM teachers WHERE id = ?', t.id);
  res.json({ ok: true });
}));

const isApproved = (user) => get('SELECT approval_status FROM orgs WHERE user_id = ?', user.id)?.approval_status === 'approved';

// A school or college that was not approved can ask for another review.
api.post('/approval/resubmit', requireRole(...NEEDS_APPROVAL), wrap((req, res) => {
  const org = get('SELECT * FROM orgs WHERE user_id = ?', req.user.id);
  if (org.approval_status !== 'rejected') fail(409, 'Your account is not waiting for a new review.');
  run("UPDATE orgs SET approval_status = 'pending' WHERE user_id = ?", req.user.id);
  sendMail(process.env.ADMIN_EMAIL, `Review requested again: ${org.name}`, `${org.name} updated its details and asked for another review.`);
  res.json(get('SELECT * FROM orgs WHERE user_id = ?', req.user.id));
}));

// ---------- vacancies: job seekers' side ----------
const seeker = requireRole('teacher', 'agency', 'college');

// Search. Optional teacher_id (agency/college) adds eligibility + distance for that teacher.
api.get('/vacancies', seeker, wrap((req, res) => {
  const { user } = req;
  const teacher = user.role === 'teacher' ? myTeachers(user)[0]
    : req.query.teacher_id ? teacherFor(user, req.query.teacher_id) : null;
  // A position from the device ("use my current location") wins over the profile's GPS pin.
  let { rows, measuredFrom } = searchVacancies(req.query, { teacher, origin: coordsFrom(req.query) });
  if (req.query.eligible === '1' && teacher) rows = rows.filter((v) => v.eligible);
  if (teacher) {
    const applied = new Set(all('SELECT vacancy_id FROM applications WHERE teacher_id = ?', teacher.id).map((a) => a.vacancy_id));
    rows.forEach((v) => { v.applied = applied.has(v.id); });
  }
  res.set('x-distance-from', measuredFrom || 'none');
  res.json(rows);
}));

api.get('/vacancies/mine', requireRole('school'), wrap((req, res) => {
  res.json(all(`
    SELECT v.*, (SELECT COUNT(*) FROM applications a WHERE a.vacancy_id = v.id) AS application_count
    FROM vacancies v WHERE v.school_id = ? ORDER BY v.created_at DESC`, req.user.id));
}));

api.get('/vacancies/:id', wrap((req, res) => {
  const { user } = req;
  const v = get(`${VACANCY_SELECT} WHERE v.id = ?`, req.params.id);
  if (!v) fail(404, 'Vacancy not found.');
  if (user.role === 'school') {
    if (v.school_id !== user.id) fail(404, 'Vacancy not found.');
    return res.json(v);
  }
  // A school that is not approved is not online. Past applicants may still open it.
  const appliedBefore = () => myTeachers(user).some((t) => get('SELECT 1 FROM applications WHERE vacancy_id = ? AND teacher_id = ?', v.id, t.id));
  if (get('SELECT approval_status FROM orgs WHERE user_id = ?', v.school_id).approval_status !== 'approved' && !appliedBefore()) {
    fail(404, 'Vacancy not found.');
  }
  const mine = myTeachers(user);
  if (user.role === 'teacher') {
    const out = decorate(v, mine[0]);
    out.application = get('SELECT * FROM applications WHERE vacancy_id = ? AND teacher_id = ?', v.id, mine[0].id) ?? null;
    return res.json(out);
  }
  // Agency / college: eligibility for each of their teachers.
  const applied = new Map(all('SELECT teacher_id, status FROM applications WHERE vacancy_id = ?', v.id).map((a) => [a.teacher_id, a.status]));
  res.json({
    ...v,
    teachers: mine.map((t) => ({ id: t.id, name: t.name, ...eligibility(t, v), application_status: applied.get(t.id) ?? null })),
  });
}));

// ---------- vacancies: school's side ----------
const school = requireRole('school');

// Create a vacancy (optionally for a faculty position) and tell eligible teachers.
function requireSchoolProfile(user) {
  const org = get('SELECT * FROM orgs WHERE user_id = ?', user.id);
  if (!org.address || !org.mobile) fail(400, 'Please complete your school profile (address and mobile number) before posting a vacancy.');
  return org;
}

function createVacancy(user, data, positionId = null) {
  const org = requireSchoolProfile(user);
  const t = now();
  const { lastInsertRowid: id } = run(
    `INSERT INTO vacancies (school_id, ${VACANCY_COLS.join(', ')}, created_at, verified_at, position_id) VALUES (?, ${VACANCY_COLS.map(() => '?').join(', ')}, ?, ?, ?)`,
    user.id, ...VACANCY_COLS.map((c) => data[c]), t, t, positionId);
  const vacancy = get('SELECT * FROM vacancies WHERE id = ?', id);
  // Teachers hear about it now, or when the school is approved.
  if (org.approval_status === 'approved') announce(vacancy, org);
  return vacancy;
}

api.post('/vacancies', school, wrap((req, res) => {
  res.status(201).json(createVacancy(req.user, vacancyInput(req.body)));
}));

// Put the new vacancy in the Updates section of every eligible teacher
// (or of the agency/college that manages them).
const siteUrl = () => (process.env.SITE_URL || process.env.URL || '').replace(/\/+$/, '');
function emailAlert(to, vacancy, org) {
  const link = siteUrl() ? `${siteUrl()}/jobs/${vacancy.id}` : '';
  const salary = vacancy.salary_min || vacancy.salary_max
    ? `Salary: ₹${[vacancy.salary_min, vacancy.salary_max].filter(Boolean).map((n) => n.toLocaleString('en-IN')).join(' – ')} / month\n` : '';
  sendMail(to, `New teaching job for you: ${vacancy.title} at ${org.name}`,
    `A school has posted a vacancy that matches your qualifications.\n\n${vacancy.title}${vacancy.subject ? ` (${vacancy.subject})` : ''}\n`
    + `${org.name}${org.address ? ', ' + org.address : ''}\n${salary}${link ? `\nSee it and apply: ${link}\n` : ''}`
    + `\nYou get these emails because you turned on job alerts in TeachConnect. Turn them off in Updates.`);
}

function announce(vacancy, org) {
  for (const t of all('SELECT * FROM teachers').map(parseTeacher)) {
    if (!eligibility(t, vacancy).eligible) continue;
    const managed = t.user_id == null;
    if (!managed) {
      const u = get('SELECT email, email_alerts FROM users WHERE id = ?', t.user_id);
      if (u?.email_alerts) emailAlert(u.email, vacancy, org);
    }
    notify(teacherOwner(t), {
      type: 'new_vacancy',
      title: managed ? `New vacancy for ${t.name}: ${vacancy.title}` : `New vacancy you are eligible for: ${vacancy.title}`,
      body: `${org.name}${org.address ? ' · ' + org.address : ''}`,
      vacancyId: vacancy.id,
      teacherId: managed ? t.id : null,
    });
  }
}

api.put('/vacancies/:id', school, wrap((req, res) => {
  const v = ownVacancy(req.user, req.params.id);
  const data = vacancyInput(req.body);
  run(`UPDATE vacancies SET ${VACANCY_COLS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...VACANCY_COLS.map((c) => data[c]), v.id);
  res.json(get('SELECT * FROM vacancies WHERE id = ?', v.id));
}));

// "Yes, still available" (answers the reminder) and "re-list" (from outdated/closed) both
// make the vacancy active again and restart the 30-day clock.
api.post('/vacancies/:id/verify', school, wrap((req, res) => {
  const v = ownVacancy(req.user, req.params.id);
  run("UPDATE vacancies SET status = 'active', verified_at = ?, reminder_at = NULL WHERE id = ?", now(), v.id);
  res.json(get('SELECT * FROM vacancies WHERE id = ?', v.id));
}));

api.post('/vacancies/:id/close', school, wrap((req, res) => {
  const v = ownVacancy(req.user, req.params.id);
  run("UPDATE vacancies SET status = 'closed', reminder_at = NULL WHERE id = ?", v.id);
  res.json(get('SELECT * FROM vacancies WHERE id = ?', v.id));
}));

api.get('/vacancies/:id/applications', school, wrap((req, res) => {
  const v = ownVacancy(req.user, req.params.id);
  const rows = all('SELECT * FROM applications WHERE vacancy_id = ? ORDER BY created_at DESC', v.id);
  res.json(rows.map((a) => {
    const teacher = parseTeacher(get('SELECT * FROM teachers WHERE id = ?', a.teacher_id));
    const via = teacher.managed_by ? get('SELECT name, mobile, email FROM orgs WHERE user_id = ?', teacher.managed_by) : null;
    return { ...a, teacher, via, ...eligibility(teacher, v) };
  }));
}));

// ---------- "Our Faculty": the school's teaching posts ----------
const OPEN_VACANCY_OF = (alias) =>
  `(SELECT v.id FROM vacancies v WHERE v.position_id = ${alias}.id AND v.status IN ('active','pending_verification') ORDER BY v.id DESC LIMIT 1)`;

function ownPosition(user, id) {
  const p = get('SELECT * FROM positions WHERE id = ?', id);
  if (!p || p.school_id !== user.id) fail(404, 'Position not found.');
  return p;
}

function positionView(p) {
  const out = { ...p, filled: Boolean(p.staff_name) };
  const t = p.teacher_id ? parseTeacher(get('SELECT * FROM teachers WHERE id = ?', p.teacher_id)) : null;
  out.teacher = t;
  const vid = get(`SELECT ${OPEN_VACANCY_OF('p')} AS id FROM positions p WHERE p.id = ?`, p.id).id;
  out.open_vacancy = vid ? get(`SELECT id, status, created_at, (SELECT COUNT(*) FROM applications a WHERE a.vacancy_id = vacancies.id) AS application_count
    FROM vacancies WHERE id = ?`, vid) : null;
  return out;
}

function staffInput(body) {
  const name = str(body?.name, 120), mobile = str(body?.mobile, 20);
  if (mobile && !MOBILE_RE.test(mobile)) fail(400, 'Please enter a valid mobile number.');
  return { name, mobile };
}

function fillPosition(positionId, { teacherId = null, name, mobile }) {
  run('UPDATE positions SET teacher_id = ?, staff_name = ?, staff_mobile = ?, filled_at = ? WHERE id = ?',
    teacherId, name, mobile, now(), positionId);
}

function postVacancyFor(user, p) {
  if (p.staff_name) fail(409, 'This position is filled. Remove the teacher first.');
  const open = get(`SELECT ${OPEN_VACANCY_OF('p')} AS id FROM positions p WHERE p.id = ?`, p.id).id;
  if (open) fail(409, 'A vacancy for this position is already open.');
  return createVacancy(user, Object.fromEntries(VACANCY_COLS.map((c) => [c, p[c]])), p.id);
}

api.get('/positions', school, wrap((req, res) => {
  const rows = all('SELECT * FROM positions WHERE school_id = ? ORDER BY title COLLATE NOCASE, id', req.user.id);
  res.json(rows.map(positionView));
}));

// Create one or more identical posts. `staff` names teachers already in some of them;
// `post_vacancies` advertises the ones left empty straight away.
api.post('/positions', school, wrap((req, res) => {
  const data = vacancyInput(req.body);
  const count = Math.trunc(num(req.body.count) ?? 1);
  if (count < 1 || count > 100) fail(400, 'Number of positions must be between 1 and 100.');
  const staff = (Array.isArray(req.body.staff) ? req.body.staff.slice(0, count) : []).map(staffInput);
  if (req.body.post_vacancies) requireSchoolProfile(req.user);
  const created = [];
  db.exec('BEGIN');
  try {
    for (let i = 0; i < count; i++) {
      const { lastInsertRowid: id } = run(
        `INSERT INTO positions (school_id, ${VACANCY_COLS.join(', ')}, created_at) VALUES (?, ${VACANCY_COLS.map(() => '?').join(', ')}, ?)`,
        req.user.id, ...VACANCY_COLS.map((c) => data[c]), now());
      if (staff[i]?.name) fillPosition(id, staff[i]);
      created.push(get('SELECT * FROM positions WHERE id = ?', id));
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  // One vacancy per empty post: a vacancy is for a single position.
  if (req.body.post_vacancies) for (const p of created) if (!p.staff_name) postVacancyFor(req.user, p);
  res.status(201).json(created.map((p) => positionView(get('SELECT * FROM positions WHERE id = ?', p.id))));
}));

api.get('/positions/:id', school, wrap((req, res) => res.json(positionView(ownPosition(req.user, req.params.id)))));

api.put('/positions/:id', school, wrap((req, res) => {
  const p = ownPosition(req.user, req.params.id);
  const data = vacancyInput(req.body);
  run(`UPDATE positions SET ${VACANCY_COLS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...VACANCY_COLS.map((c) => data[c]), p.id);
  res.json(positionView(ownPosition(req.user, p.id)));
}));

api.delete('/positions/:id', school, wrap((req, res) => {
  const p = ownPosition(req.user, req.params.id);
  run('DELETE FROM positions WHERE id = ?', p.id);
  res.json({ ok: true });
}));

// Enter a teacher who already works at the school (not hired through the portal).
api.put('/positions/:id/staff', school, wrap((req, res) => {
  const p = ownPosition(req.user, req.params.id);
  if (p.staff_name) fail(409, 'This position is already filled.');
  const staff = staffInput(req.body);
  if (!staff.name) fail(400, "Please enter the teacher's name.");
  fillPosition(p.id, staff);
  res.json(positionView(ownPosition(req.user, p.id)));
}));

// Remove the teacher from the post; with post_vacancy, advertise it again with the same requirements.
api.post('/positions/:id/vacate', school, wrap((req, res) => {
  const p = ownPosition(req.user, req.params.id);
  if (!p.staff_name) fail(409, 'This position is already vacant.');
  if (req.body.post_vacancy) requireSchoolProfile(req.user);
  run("UPDATE positions SET teacher_id = NULL, staff_name = '', staff_mobile = '', filled_at = NULL WHERE id = ?", p.id);
  const vacancy = req.body.post_vacancy ? postVacancyFor(req.user, ownPosition(req.user, p.id)) : null;
  res.json({ position: positionView(ownPosition(req.user, p.id)), vacancy });
}));

api.post('/positions/:id/vacancy', school, wrap((req, res) => {
  res.status(201).json(postVacancyFor(req.user, ownPosition(req.user, req.params.id)));
}));

// ---------- applications ----------
api.post('/vacancies/:id/apply', seeker, wrap((req, res) => {
  const v = get(`SELECT v.* FROM vacancies v JOIN orgs o ON o.user_id = v.school_id WHERE v.id = ? AND ${LIVE}`, req.params.id);
  if (!v) fail(404, 'This vacancy is no longer open.');
  if (req.user.role === 'college' && !isApproved(req.user)) {
    fail(403, 'Your college is waiting for approval. You can apply on behalf of your students once an administrator approves it.');
  }
  const t = teacherFor(req.user, req.body.teacher_id);
  if (!t.mobile || !t.qualifications.length) {
    fail(400, 'Please add a mobile number and educational qualifications to the profile before applying.');
  }
  if (get('SELECT 1 FROM applications WHERE vacancy_id = ? AND teacher_id = ?', v.id, t.id)) fail(409, 'Already applied for this vacancy.');
  const { lastInsertRowid: id } = run(
    'INSERT INTO applications (vacancy_id, teacher_id, applied_by, note, created_at) VALUES (?,?,?,?,?)',
    v.id, t.id, req.user.id, str(req.body.note, 2000), now());
  notify(v.school_id, { type: 'new_application', title: `${t.name} applied for "${v.title}"`, vacancyId: v.id });
  res.status(201).json(get('SELECT * FROM applications WHERE id = ?', id));
}));

api.get('/applications', seeker, wrap((req, res) => {
  const ids = myTeachers(req.user).map((t) => t.id);
  if (!ids.length) return res.json([]);
  res.json(all(`
    SELECT a.*, t.name AS teacher_name, v.title, v.subject, v.status AS vacancy_status,
           o.name AS school_name, o.address AS school_address, o.mobile AS school_mobile
    FROM applications a
    JOIN teachers t ON t.id = a.teacher_id
    JOIN vacancies v ON v.id = a.vacancy_id
    JOIN orgs o ON o.user_id = v.school_id
    WHERE a.teacher_id IN (${ids.map(() => '?').join(',')}) ORDER BY a.created_at DESC`, ...ids));
}));

// The application together with what each side is allowed to do with it.
function loadApplication(user, id) {
  const a = get('SELECT * FROM applications WHERE id = ?', id);
  if (!a) fail(404, 'Application not found.');
  const vacancy = get('SELECT * FROM vacancies WHERE id = ?', a.vacancy_id);
  const teacher = get('SELECT * FROM teachers WHERE id = ?', a.teacher_id);
  const isSchool = vacancy.school_id === user.id;
  const isSeeker = teacherOwner(teacher) === user.id;
  if (!isSchool && !isSeeker) fail(404, 'Application not found.');
  return { a, vacancy, teacher, isSchool, isSeeker };
}

api.delete('/applications/:id', wrap((req, res) => {
  const { a, isSeeker } = loadApplication(req.user, req.params.id);
  if (!isSeeker) fail(403, 'Only the applicant can withdraw an application.');
  run('DELETE FROM applications WHERE id = ?', a.id);
  res.json({ ok: true });
}));

const STATUS_TEXT = { applied: 'under review', shortlisted: 'shortlisted', hired: 'selected', rejected: 'not selected' };

api.put('/applications/:id/status', wrap((req, res) => {
  const { a, vacancy, teacher, isSchool } = loadApplication(req.user, req.params.id);
  if (!isSchool) fail(403, 'Only the school can update an application.');
  const status = str(req.body.status, 30);
  if (!STATUS_TEXT[status]) fail(400, 'Invalid status.');
  run("UPDATE applications SET status = ?, interview_at = NULL, interview_mode = '', interview_location = '', interview_notes = '' WHERE id = ?", status, a.id);
  if (status !== a.status) {
    notify(teacherOwner(teacher), {
      type: 'application_status',
      title: `${teacher.user_id ? 'Your application' : teacher.name + "'s application"} for "${vacancy.title}" is ${STATUS_TEXT[status]}`,
      vacancyId: vacancy.id, teacherId: teacher.user_id ? null : teacher.id,
    });
  }
  res.json(get('SELECT * FROM applications WHERE id = ?', a.id));
}));

api.put('/applications/:id/interview', wrap((req, res) => {
  const { a, vacancy, teacher, isSchool } = loadApplication(req.user, req.params.id);
  if (!isSchool) fail(403, 'Only the school can schedule an interview.');
  const when = new Date(req.body.scheduled_at);
  if (Number.isNaN(when.getTime())) fail(400, 'Please choose a date and time for the interview.');
  if (when.getTime() < Date.now()) fail(400, 'The interview time must be in the future.');
  const mode = INTERVIEW_MODES.includes(req.body.mode) ? req.body.mode : INTERVIEW_MODES[0];
  const location = str(req.body.location, 500), notes = str(req.body.notes, 2000);
  run(`UPDATE applications SET status = 'interview_scheduled', interview_at = ?, interview_mode = ?, interview_location = ?, interview_notes = ? WHERE id = ?`,
    when.toISOString(), mode, location, notes, a.id);

  const school = get('SELECT name FROM orgs WHERE user_id = ?', vacancy.school_id);
  const title = `Interview ${a.interview_at ? 'rescheduled' : 'scheduled'}${teacher.user_id ? '' : ' for ' + teacher.name}: ${vacancy.title}`;
  const body = `${school.name} · ${mode}${location ? ' · ' + location : ''}`;
  const owner = teacherOwner(teacher);
  notify(owner, { type: 'interview', title, body, vacancyId: vacancy.id, teacherId: teacher.user_id ? null : teacher.id });
  sendMail(teacher.email || get('SELECT email FROM users WHERE id = ?', owner).email, title,
    `${body}\nWhen: ${when.toUTCString()}\n${notes}`);
  res.json(get('SELECT * FROM applications WHERE id = ?', a.id));
}));

// Hire an applicant into a faculty post: an existing vacant one, or a new one
// with this vacancy's requirements (position_id = 'new').
api.post('/applications/:id/hire', wrap((req, res) => {
  const { a, vacancy, teacher, isSchool } = loadApplication(req.user, req.params.id);
  if (!isSchool) fail(403, 'Only the school can hire an applicant.');
  let positionId;
  if (req.body.position_id === 'new') {
    const { lastInsertRowid } = run(
      `INSERT INTO positions (school_id, ${VACANCY_COLS.join(', ')}, created_at) VALUES (?, ${VACANCY_COLS.map(() => '?').join(', ')}, ?)`,
      req.user.id, ...VACANCY_COLS.map((c) => vacancy[c]), now());
    positionId = Number(lastInsertRowid);
  } else {
    const p = ownPosition(req.user, req.body.position_id);
    if (p.staff_name) fail(409, `"${p.title}" is already filled by ${p.staff_name}.`);
    positionId = p.id;
  }
  fillPosition(positionId, { teacherId: teacher.id, name: teacher.name, mobile: teacher.mobile });
  run("UPDATE applications SET status = 'hired', interview_at = NULL, interview_mode = '', interview_location = '', interview_notes = '' WHERE id = ?", a.id);
  if (!vacancy.position_id) run('UPDATE vacancies SET position_id = ? WHERE id = ?', positionId, vacancy.id);
  if (req.body.close_vacancy) run("UPDATE vacancies SET status = 'closed', reminder_at = NULL WHERE id = ?", vacancy.id);

  const school = get('SELECT name FROM orgs WHERE user_id = ?', vacancy.school_id);
  notify(teacherOwner(teacher), {
    type: 'application_status',
    title: `${teacher.user_id ? 'You have' : teacher.name + ' has'} been hired for "${vacancy.title}" at ${school.name}`,
    vacancyId: vacancy.id, teacherId: teacher.user_id ? null : teacher.id,
  });
  res.json({ application: get('SELECT * FROM applications WHERE id = ?', a.id), position: positionView(ownPosition(req.user, positionId)) });
}));

// ---------- updates feed ----------
api.get('/notifications', wrap((req, res) => {
  res.json(all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', req.user.id));
}));

api.post('/notifications/read', wrap((req, res) => {
  run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', req.user.id);
  res.json({ ok: true });
}));

app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// Serve the built website from the same server when it exists.
const clientDist = fileURLToPath(new URL('../../client/dist', import.meta.url));
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res) => res.sendFile('index.html', { root: clientDist }));
}

app.use((err, req, res, next) => {
  if (err.status) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});
