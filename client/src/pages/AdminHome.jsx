import { useState } from 'react';
import { api, useLoad, dateText } from '../api.js';
import { Loading, Empty, PageHead, Alert, useAction } from '../components/ui.jsx';

const TABS = [
  ['pending', 'Waiting'],
  ['approved', 'Approved'],
  ['rejected', 'Not approved'],
];
const TYPE = { school: 'School', college: 'College' };
const AFFILIATION = { school: 'Board', college: 'University' };
const STATUS_BADGE = { pending: 'badge-interview_scheduled', approved: 'badge-hired', rejected: 'badge-rejected' };
const STATUS_TEXT = { pending: 'Waiting', approved: 'Approved', rejected: 'Not approved' };

const href = (url) => (/^https?:/.test(url) ? url : `https://${url}`);

function OrgCard({ o, onDone }) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  const act = (action, body) => run(async () => {
    await api(`/admin/organizations/${o.user_id}/${action}`, { method: 'POST', body });
    setRejecting(false);
    await onDone(action === 'approve' ? `${o.name} is approved and now online.` : `${o.name} was not approved and is offline.`);
  });
  const missing = [!o.address && 'address', !o.mobile && 'mobile number', !o.affiliation_body && AFFILIATION[o.role].toLowerCase(), !o.affiliation_no && 'affiliation no.'].filter(Boolean);

  const rows = [
    [`${AFFILIATION[o.role]} affiliated to`, o.affiliation_body],
    ['Affiliation no.', o.affiliation_no],
    ['Address', o.address],
    ['Mobile', o.mobile && <a href={`tel:${o.mobile}`}>{o.mobile}</a>],
    ['Email', <a href={`mailto:${o.email || o.login_email}`}>{o.email || o.login_email}</a>],
    ['Website', o.website && <a href={href(o.website)} target="_blank" rel="noreferrer">{o.website}</a>],
    ['Activity', o.role === 'school'
      ? `${o.vacancy_count} ${o.vacancy_count === 1 ? 'vacancy' : 'vacancies'} posted (${o.open_vacancy_count} open) · ${o.position_count} faculty positions`
      : `${o.teacher_count} ${o.teacher_count === 1 ? 'student' : 'students'} added`],
  ].filter(([, v]) => v);

  return (
    <li className="card org-card">
      <div className="between">
        <div>
          <h3>{o.name}</h3>
          <p className="muted small">{TYPE[o.role]} · registered {dateText(o.created_at)}{o.reviewed_at && ` · reviewed ${dateText(o.reviewed_at)}`}</p>
        </div>
        <span className={`badge ${STATUS_BADGE[o.approval_status]}`}>{STATUS_TEXT[o.approval_status]}</span>
      </div>
      {missing.length > 0 && <p className="small warn-text">Not filled in yet: {missing.join(', ')}.</p>}
      {o.approval_status === 'rejected' && o.approval_note && <p className="small">Reason given: {o.approval_note}</p>}
      <dl className="details compact">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <Alert>{error}</Alert>
      {rejecting ? (
        <div className="subform">
          <label className="field">
            <span className="field-label">{o.approval_status === 'approved' ? 'Why is approval being withdrawn?' : 'Why is it not approved?'}</span>
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} autoFocus
              placeholder="e.g. The affiliation number could not be verified. The organisation sees this message." />
          </label>
          <div className="actions">
            <button className="btn btn-sm btn-danger" onClick={() => act('reject', { note })} disabled={busy}>
              {busy ? 'Saving…' : o.approval_status === 'approved' ? 'Withdraw approval' : 'Do not approve'}
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setRejecting(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="actions wrap">
          {o.approval_status !== 'approved' && <button className="btn btn-sm btn-primary" onClick={() => act('approve')} disabled={busy}>{busy ? 'Approving…' : 'Approve'}</button>}
          {o.approval_status === 'pending' && <button className="btn btn-sm btn-outline" onClick={() => setRejecting(true)}>Do not approve</button>}
          {o.approval_status === 'approved' && <button className="btn btn-sm btn-ghost danger" onClick={() => setRejecting(true)}>Withdraw approval</button>}
        </div>
      )}
    </li>
  );
}

export default function AdminHome() {
  const state = useLoad('/admin/organizations');
  const [tab, setTab] = useState('pending');
  const [message, setMessage] = useState('');
  const done = async (text) => { setMessage(text); await state.reload(); };

  return (
    <>
      <PageHead title="Approvals" sub="Schools and colleges stay offline until you approve them. Check their affiliation details before approving." />
      {message && <Alert kind="success">{message}</Alert>}
      <Loading state={state}>
        {(rows) => {
          const shown = rows.filter((o) => o.approval_status === tab);
          return (
            <>
              <div className="tabs" role="tablist">
                {TABS.map(([key, label]) => (
                  <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>
                    {label} <span className="count">{rows.filter((o) => o.approval_status === key).length}</span>
                  </button>
                ))}
              </div>
              {shown.length
                ? <ul className="positions">{shown.map((o) => <OrgCard key={o.user_id} o={o} onDone={done} />)}</ul>
                : <Empty title={tab === 'pending' ? 'Nothing waiting for approval' : tab === 'approved' ? 'No approved organisations yet' : 'None'}>
                    {tab === 'pending' && 'New schools and colleges appear here when they register.'}
                  </Empty>}
            </>
          );
        }}
      </Loading>
    </>
  );
}
