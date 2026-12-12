import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, useSession, salaryText, dateText } from '../api.js';
import { Loading, Empty, PageHead, Alert, useAction } from '../components/ui.jsx';
import { Requirements } from '../components/VacancyCard.jsx';
import { TeacherProfile } from './VacancyManage.jsx';

const FILTERS = [
  ['all', 'All positions', () => true],
  ['filled', 'Teachers', (p) => p.filled],
  ['vacant', 'Vacant', (p) => !p.filled],
];

function AddStaffForm({ p, onDone, onCancel }) {
  const [value, setValue] = useState({ name: '', mobile: '' });
  const { busy, error, run } = useAction();
  const submit = (e) => {
    e.preventDefault();
    run(async () => { await api(`/positions/${p.id}/staff`, { method: 'PUT', body: value }); await onDone(`${value.name} added as ${p.title}.`); });
  };
  return (
    <form className="subform" onSubmit={submit}>
      <h4>Add a teacher who already works here</h4>
      <div className="form-grid">
        <label className="field"><span className="field-label">Name</span>
          <input value={value.name} onChange={(e) => setValue({ ...value, name: e.target.value })} required autoFocus /></label>
        <label className="field"><span className="field-label">Mobile (optional)</span>
          <input value={value.mobile} onChange={(e) => setValue({ ...value, mobile: e.target.value })} type="tel" inputMode="tel" /></label>
      </div>
      <Alert>{error}</Alert>
      <div className="actions">
        <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Add teacher'}</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
      </div>
      <p className="muted small">To hire someone new, post a vacancy instead and choose “Hire” on their application.</p>
    </form>
  );
}

function RemoveForm({ p, onDone, onCancel }) {
  const told = useToldText();
  const [repost, setRepost] = useState(true);
  const { busy, error, run } = useAction();
  const remove = () => run(async () => {
    const out = await api(`/positions/${p.id}/vacate`, { method: 'POST', body: { post_vacancy: repost } });
    await onDone(out.vacancy
      ? { text: `${p.staff_name} removed. A vacancy for "${p.title}" has been posted with the same requirements; ${told}.`, vacancyId: out.vacancy.id }
      : `${p.staff_name} removed. The position is now vacant.`);
  });
  return (
    <div className="subform">
      <h4>Remove {p.staff_name} from this position?</h4>
      <label className="check">
        <input type="checkbox" checked={repost} onChange={(e) => setRepost(e.target.checked)} />
        Post a vacancy for this position now, with the same requirements
      </label>
      <Alert>{error}</Alert>
      <div className="actions">
        <button className="btn btn-sm btn-danger" onClick={remove} disabled={busy}>{busy ? 'Removing…' : repost ? 'Remove and post vacancy' : 'Remove teacher'}</button>
        <button className="btn btn-ghost btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

// What to say after posting: teachers are told only once the school is approved.
const useToldText = () => {
  const { me } = useSession();
  return me.profile.approval_status === 'approved'
    ? 'eligible teachers have been notified'
    : 'teachers will see it once your school is approved';
};

function PositionCard({ p, reload, notice }) {
  const told = useToldText();
  const [panel, setPanel] = useState(null); // 'profile' | 'remove' | 'staff'
  const { busy, error, run } = useAction();
  const done = async (message) => { setPanel(null); notice(message); await reload(); };
  const post = () => run(async () => {
    const v = await api(`/positions/${p.id}/vacancy`, { method: 'POST' });
    await done({ text: `Vacancy for "${p.title}" posted; ${told}.`, vacancyId: v.id });
  });
  const remove = () => {
    if (window.confirm(`Delete the position "${p.title}"${p.filled ? ` held by ${p.staff_name}` : ''}? This cannot be undone.`)) {
      run(async () => { await api(`/positions/${p.id}`, { method: 'DELETE' }); await done(`Position "${p.title}" deleted.`); });
    }
  };
  const toggle = (name) => setPanel(panel === name ? null : name);

  return (
    <li className={`card position ${p.filled ? 'is-filled' : 'is-vacant'}`}>
      <div className="between">
        <div>
          <h3>{p.title}</h3>
          <p className="muted small"><Requirements v={p} /> · {salaryText(p)}</p>
        </div>
        <span className={`badge ${p.filled ? 'badge-hired' : 'badge-interview_scheduled'}`}>{p.filled ? 'Filled' : 'Vacant'}</span>
      </div>

      {p.filled ? (
        <div className="occupant">
          <span className="avatar" aria-hidden="true">{p.staff_name.trim()[0]?.toUpperCase()}</span>
          <div>
            <strong>{p.staff_name}</strong>
            <div className="muted small">
              {p.staff_mobile && <><a href={`tel:${p.staff_mobile}`}>{p.staff_mobile}</a> · </>}
              {p.teacher_id ? `Hired through TeachConnect, ${dateText(p.filled_at)}` : 'Existing staff'}
            </div>
          </div>
        </div>
      ) : p.open_vacancy ? (
        <p className="small">
          Vacancy open since {dateText(p.open_vacancy.created_at)} · <strong>{p.open_vacancy.application_count} {p.open_vacancy.application_count === 1 ? 'applicant' : 'applicants'}</strong>
        </p>
      ) : <p className="small muted">No teacher in this position and no vacancy posted.</p>}

      <Alert>{error}</Alert>
      <div className="actions wrap">
        {p.filled ? (
          <>
            {p.teacher && <button className="btn btn-sm btn-outline" onClick={() => toggle('profile')} aria-expanded={panel === 'profile'}>{panel === 'profile' ? 'Hide profile' : 'View profile'}</button>}
            <button className="btn btn-sm btn-outline" onClick={() => toggle('remove')}>Remove teacher</button>
          </>
        ) : p.open_vacancy ? (
          <Link className="btn btn-sm btn-primary" to={`/vacancies/${p.open_vacancy.id}`}>View applicants</Link>
        ) : (
          <>
            <button className="btn btn-sm btn-primary" onClick={post} disabled={busy}>{busy ? 'Posting…' : 'Post vacancy'}</button>
            <button className="btn btn-sm btn-outline" onClick={() => toggle('staff')}>Add existing teacher</button>
          </>
        )}
        <span className="spacer" />
        <Link className="btn btn-sm btn-ghost" to={`/faculty/${p.id}/edit`}>Edit requirements</Link>
        <button className="btn btn-sm btn-ghost danger" onClick={remove} disabled={busy}>Delete</button>
      </div>

      {panel === 'profile' && p.teacher && <TeacherProfile t={p.teacher} />}
      {panel === 'remove' && <RemoveForm p={p} onDone={done} onCancel={() => setPanel(null)} />}
      {panel === 'staff' && <AddStaffForm p={p} onDone={done} onCancel={() => setPanel(null)} />}
    </li>
  );
}

export default function Faculty() {
  const state = useLoad('/positions');
  const [filter, setFilter] = useState('all');
  const [message, setMessage] = useState(null);
  const notice = (m) => setMessage(typeof m === 'string' ? { text: m } : m);

  return (
    <>
      <PageHead title="Our Faculty" sub="Every teaching position at your school, who holds it, and what it requires."
        action={<Link className="btn btn-primary" to="/faculty/new">+ Add positions</Link>} />
      {message && (
        <Alert kind="success">
          <span>{message.text}</span>
          {message.vacancyId && <Link className="btn btn-sm btn-outline" to={`/vacancies/${message.vacancyId}`}>View vacancy</Link>}
        </Alert>
      )}
      <Loading state={state}>
        {(rows) => {
          if (!rows.length) {
            return (
              <Empty title="Set up your faculty list">
                Add each teaching position at your school with its qualification requirements, and the teachers who hold them today.
                When a teacher leaves, remove them and the vacancy is posted in one click with the same requirements.
                <span className="empty-action"><Link className="btn btn-primary" to="/faculty/new">+ Add positions</Link></span>
              </Empty>
            );
          }
          const filled = rows.filter((p) => p.filled).length;
          const shown = rows.filter(FILTERS.find(([k]) => k === filter)[2]);
          return (
            <>
              <div className="stats">
                <div className="stat"><strong>{rows.length}</strong><span>Total positions</span></div>
                <div className="stat"><strong>{filled}</strong><span>Teachers</span></div>
                <div className="stat warn"><strong>{rows.length - filled}</strong><span>Vacant</span></div>
              </div>
              <div className="tabs" role="tablist">
                {FILTERS.map(([key, label, f]) => (
                  <button key={key} role="tab" aria-selected={filter === key} className={filter === key ? 'on' : ''} onClick={() => setFilter(key)}>
                    {label} <span className="count">{rows.filter(f).length}</span>
                  </button>
                ))}
              </div>
              {shown.length
                ? <ul className="positions">{shown.map((p) => <PositionCard key={p.id} p={p} reload={state.reload} notice={notice} />)}</ul>
                : <Empty title={filter === 'vacant' ? 'No vacant positions' : 'No teachers yet'} />}
            </>
          );
        }}
      </Loading>
    </>
  );
}
