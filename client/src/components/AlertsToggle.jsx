import { api, useSession } from '../api.js';
import { useAction } from './ui.jsx';
import { profileGaps } from '../pages/TeacherHome.jsx';

// Teachers: also email me each new vacancy I am eligible for.
export default function AlertsToggle() {
  const { me, refresh } = useSession();
  const { busy, error, run } = useAction();
  const on = Boolean(me.user.email_alerts);
  const toggle = () => run(async () => { await api('/settings/alerts', { method: 'PUT', body: { email_alerts: !on } }); await refresh(); });
  const gaps = profileGaps(me.profile).filter((g) => g === 'educational qualifications' || g === 'subjects you want to teach');
  return (
    <section className="card alerts-toggle">
      <label className="switch-row">
        <span>
          <strong>Email me new jobs that match my qualifications</strong>
          <span className="muted small">
            {on ? `On: sent to ${me.user.email} whenever a school posts a vacancy you're eligible for.`
              : "Off: matching vacancies only appear here in Updates."}
          </span>
        </span>
        <input type="checkbox" role="switch" checked={on} onChange={toggle} disabled={busy} aria-label="Email job alerts" />
      </label>
      {on && gaps.length > 0 && <p className="small warn-text">Add your {gaps.join(' and ')} in your profile so we can match vacancies to you.</p>}
      {error && <p className="small warn-text">{error}</p>}
    </section>
  );
}
