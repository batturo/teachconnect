import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLoad, useSession, currentPosition } from '../api.js';
import { Loading, Empty, PageHead, Field, Alert } from '../components/ui.jsx';
import VacancyCard from '../components/VacancyCard.jsx';

const RADII = [5, 10, 25, 50, 100];

// Job search, open to everyone. Signed-in teachers also see whether they are eligible; agencies and
// colleges can pick one of their teachers to check eligibility against.
export default function Jobs() {
  const { me, meta } = useSession();
  const role = me?.user.role;
  const manager = role === 'agency' || role === 'college';
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState(Object.fromEntries(params));
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState('');
  const teachers = useLoad(manager ? '/teachers' : null);
  const filters = useLoad('/public/filters');
  const results = useLoad(`${me ? '/vacancies' : '/public/vacancies'}?${params}`);

  const apply = (next) => setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  const set = (k) => (e) => setDraft({ ...draft, [k]: e.target.value });
  const search = (e) => { e.preventDefault(); apply(draft); };
  const change = (k) => (e) => { const next = { ...draft, [k]: e.target.type === 'checkbox' ? (e.target.checked ? '1' : '') : e.target.value }; setDraft(next); apply(next); };

  const deviceLocation = draft.lat && draft.lng;
  const profilePin = role === 'teacher' && me.profile.lat != null;
  const hasOrigin = deviceLocation || profilePin || (manager && draft.teacher_id);
  const useMyLocation = async () => {
    setLocError(''); setLocating(true);
    try {
      const p = await currentPosition();
      const next = { ...draft, lat: p.lat.toFixed(4), lng: p.lng.toFixed(4), sort: draft.sort || 'distance' };
      setDraft(next); apply(next);
    } catch (e) { setLocError(e.message); } finally { setLocating(false); }
  };
  const forgetLocation = () => { const { lat, lng, max_km, ...rest } = draft; const next = { ...rest, sort: rest.sort === 'distance' && !profilePin ? '' : rest.sort }; setDraft(next); apply(next); };
  const pickDistance = (k) => (e) => {
    if (!hasOrigin && e.target.value) { useMyLocation(); }
    change(k)(e);
  };

  const forTeacher = role === 'teacher' || (manager && draft.teacher_id);
  const suffix = manager && draft.teacher_id ? `?teacher_id=${draft.teacher_id}`
    : !me && deviceLocation ? `?lat=${draft.lat}&lng=${draft.lng}` : '';
  const originText = deviceLocation ? 'your current location'
    : profilePin ? 'the address in your profile'
    : manager && draft.teacher_id ? "the selected teacher's address" : null;

  return (
    <>
      <PageHead title="Search jobs" sub={me ? null : 'Browse every open teaching vacancy. No account needed.'} />
      {!me && (
        <div className="alert alert-info alerts-cta">
          <span><strong>Get matching jobs by email.</strong> Sign up as a teacher, add your qualifications and turn on job alerts: we'll email you whenever a school posts a vacancy you're eligible for.</span>
          <Link className="btn btn-sm btn-primary" to="/register?role=teacher&alerts=1">Sign up for job alerts</Link>
        </div>
      )}
      <form className="card search" onSubmit={search}>
        <div className="search-main">
          <input type="search" value={draft.q ?? ''} onChange={set('q')} placeholder="Job title, subject or school" aria-label="Search" />
          <button className="btn btn-primary">Search</button>
        </div>
        <div className="form-grid filters">
          <Field label="Subject">
            <select value={draft.subject ?? ''} onChange={change('subject')}>
              <option value="">Any subject</option>
              {meta.subjects.map((s) => <option key={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="School">
            <select value={draft.school_id ?? ''} onChange={change('school_id')}>
              <option value="">Any school</option>
              {(filters.data?.schools ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.open_count})</option>)}
            </select>
          </Field>
          <Field label="Board">
            <select value={draft.board ?? ''} onChange={change('board')}>
              <option value="">Any board</option>
              {(filters.data?.boards ?? []).map((b) => <option key={b}>{b}</option>)}
            </select>
          </Field>
          <Field label="City / area"><input value={draft.location ?? ''} onChange={set('location')} placeholder="e.g. Indore" /></Field>
          <Field label="Distance">
            <select value={draft.max_km ?? ''} onChange={pickDistance('max_km')}>
              <option value="">Any distance</option>
              {RADII.map((r) => <option key={r} value={r}>Within {r} km</option>)}
            </select>
          </Field>
          <Field label="Sort by">
            <select value={draft.sort ?? ''} onChange={pickDistance('sort')}>
              <option value="">Newest first</option>
              <option value="distance">Nearest first</option>
              <option value="salary">Highest salary</option>
            </select>
          </Field>
          <Field label="Minimum salary (₹ / month)"><input value={draft.min_salary ?? ''} onChange={set('min_salary')} inputMode="numeric" placeholder="e.g. 25000" /></Field>
          {manager && (
            <Field label="Check eligibility for">
              <select value={draft.teacher_id ?? ''} onChange={change('teacher_id')}>
                <option value="">— Select a teacher —</option>
                {(teachers.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
          )}
        </div>
        <div className="location-row">
          {originText ? <span className="muted small">Distances are measured from {originText}.</span>
            : <span className="muted small">Share your location to see how far each school is.</span>}
          <span className="actions">
            <button type="button" className="btn btn-sm btn-outline" onClick={useMyLocation} disabled={locating}>
              {locating ? 'Finding you…' : deviceLocation ? 'Update my location' : 'Use my current location'}
            </button>
            {deviceLocation && <button type="button" className="btn btn-sm btn-ghost" onClick={forgetLocation}>{profilePin ? 'Use my profile address' : 'Clear location'}</button>}
          </span>
        </div>
        {locError && <Alert>{locError}</Alert>}
        {forTeacher && (
          <label className="check">
            <input type="checkbox" checked={draft.eligible === '1'} onChange={change('eligible')} />
            Only show vacancies {manager ? 'this teacher is' : 'I am'} eligible for
          </label>
        )}
      </form>

      <Loading state={results}>
        {(rows) => rows.length ? (
          <>
            <p className="muted small">{rows.length} {rows.length === 1 ? 'vacancy' : 'vacancies'} found</p>
            <div className="grid">{rows.map((v) => <VacancyCard key={v.id} v={v} to={`/jobs/${v.id}${suffix}`} />)}</div>
          </>
        ) : <Empty title="No vacancies found">Try removing a filter or searching for something else.</Empty>}
      </Loading>
    </>
  );
}
