import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { Alert, PageHead, useAction } from '../components/ui.jsx';
import RequirementFields, { BLANK_REQUIREMENTS, toForm } from '../components/RequirementFields.jsx';

const MAX = 100;

// Add faculty positions (one or several identical ones), or edit one.
export default function PositionForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const form = useState(id ? null : BLANK_REQUIREMENTS);
  const [value, setValue] = form;
  const [count, setCount] = useState(1);
  const [staff, setStaff] = useState([{ name: '', mobile: '' }]);
  const [postVacancies, setPostVacancies] = useState(false);
  const [loadError, setLoadError] = useState('');
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (id) api(`/positions/${id}`).then((p) => setValue(toForm(p))).catch((e) => setLoadError(e.message));
  }, [id]);

  const changeCount = (n) => {
    const c = Math.max(1, Math.min(MAX, Number(n) || 1));
    setCount(c);
    setStaff((rows) => Array.from({ length: c }, (_, i) => rows[i] ?? { name: '', mobile: '' }));
  };
  const setRow = (i, patch) => setStaff(staff.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const empty = staff.filter((r) => !r.name.trim()).length;

  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      if (id) await api(`/positions/${id}`, { method: 'PUT', body: value });
      else await api('/positions', { method: 'POST', body: { ...value, count, staff, post_vacancies: postVacancies } });
      navigate('/faculty', { replace: true });
    });
  };

  if (loadError) return <Alert>{loadError}</Alert>;
  if (!value) return <p className="muted pad">Loading…</p>;

  return (
    <form onSubmit={submit} className="stack narrow">
      <div><Link to="/faculty" className="link small">← Our Faculty</Link></div>
      <PageHead title={id ? 'Edit position' : 'Add positions'}
        sub={id
          ? 'These requirements are used the next time you post a vacancy for this position. A vacancy that is already open is not changed.'
          : 'Describe a teaching post at your school once. When it falls vacant you can advertise it again in one click, without re-entering anything.'} />

      <RequirementFields form={form} />

      {!id && (
        <section className="card stack">
          <h2>Teachers in these positions</h2>
          <label className="field count-field">
            <span className="field-label">How many teachers do you have (or need) for this position?</span>
            <input type="number" min="1" max={MAX} value={count} onChange={(e) => changeCount(e.target.value)} />
          </label>
          <p className="muted small">Enter the teachers already working in these positions. Leave a row empty if that position is vacant.</p>
          <div className="staff-rows">
            {staff.map((r, i) => (
              <div className="staff-row" key={i}>
                <span className="muted small">{i + 1}</span>
                <input value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} placeholder="Teacher's name (empty = vacant)" aria-label={`Teacher ${i + 1} name`} />
                <input value={r.mobile} onChange={(e) => setRow(i, { mobile: e.target.value })} placeholder="Mobile (optional)" type="tel" inputMode="tel" aria-label={`Teacher ${i + 1} mobile`} />
              </div>
            ))}
          </div>
          {empty > 0 && (
            <label className="check">
              <input type="checkbox" checked={postVacancies} onChange={(e) => setPostVacancies(e.target.checked)} />
              Post {empty === 1 ? 'a vacancy for the vacant position' : `vacancies for the ${empty} vacant positions`} now
            </label>
          )}
        </section>
      )}

      <Alert>{error}</Alert>
      <div className="actions">
        <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : id ? 'Save changes' : count === 1 ? 'Add position' : `Add ${count} positions`}</button>
        <button type="button" className="btn btn-ghost" onClick={() => navigate(-1)}>Cancel</button>
      </div>
    </form>
  );
}
