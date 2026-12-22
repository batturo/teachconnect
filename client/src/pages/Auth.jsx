import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, useSession, ROLE_LABEL } from '../api.js';
import { Field, Input, Alert, useAction } from '../components/ui.jsx';
import { Logo } from '../components/Layout.jsx';

function AuthShell({ title, children, footer }) {
  return (
    <div className="auth">
      <Link to="/" className="plain"><Logo /></Link>
      <div className="card auth-card">
        <h1>{title}</h1>
        {children}
      </div>
      <p className="muted">{footer}</p>
    </div>
  );
}

export function Login() {
  const { signIn } = useSession();
  const form = useState({ email: '', password: '' });
  const { busy, error, run } = useAction();
  const submit = (e) => {
    e.preventDefault();
    run(async () => signIn((await api('/auth/login', { method: 'POST', body: form[0] })).token));
  };
  return (
    <AuthShell title="Log in" footer={<>New here? <Link to="/register">Create an account</Link> · <Link to="/jobs">Browse jobs</Link></>}>
      <form onSubmit={submit} className="stack">
        <Field label="Email ID"><Input form={form} name="email" type="email" required autoComplete="email" /></Field>
        <Field label="Password"><Input form={form} name="password" type="password" required autoComplete="current-password" /></Field>
        <Alert>{error}</Alert>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
      </form>
    </AuthShell>
  );
}

const NAME_LABEL = { teacher: 'Your full name', school: 'School name', agency: 'Agency name', college: 'College name' };

export function Register() {
  const [params] = useSearchParams();
  const form = useState({ role: ROLE_LABEL[params.get('role')] ? params.get('role') : 'teacher', name: '', email: '', mobile: '', password: '', email_alerts: params.get('alerts') === '1' });
  const [value, setValue] = form;
  const [pending, setPending] = useState(null); // the sign-up waiting for its codes
  const { busy, error, run } = useAction();
  const submit = (e) => {
    e.preventDefault();
    run(async () => setPending(await api('/auth/signup/start', { method: 'POST', body: { ...value, email_alerts: value.role === 'teacher' && value.email_alerts } })));
  };
  if (pending) return <VerifyCodes pending={pending} setPending={setPending} role={value.role} onBack={() => setPending(null)} />;
  return (
    <AuthShell title="Create your account" footer={<>Already registered? <Link to="/login">Log in</Link></>}>
      <form onSubmit={submit} className="stack">
        <div className="field">
          <span className="field-label">I am a</span>
          <div className="role-pick" role="radiogroup" aria-label="Account type">
            {Object.entries(ROLE_LABEL).map(([role, label]) => (
              <button type="button" key={role} role="radio" aria-checked={value.role === role}
                className={value.role === role ? 'on' : ''} onClick={() => setValue({ ...value, role })}>{label}</button>
            ))}
          </div>
        </div>
        <Field label={NAME_LABEL[value.role]}><Input form={form} name="name" required /></Field>
        <Field label="Email ID" hint="We'll email you a code to check it"><Input form={form} name="email" type="email" required autoComplete="email" /></Field>
        <Field label="Mobile number" hint="We'll send a code by SMS. Without a country code, +91 is used.">
          <Input form={form} name="mobile" type="tel" required autoComplete="tel" placeholder="98765 43210" />
        </Field>
        <Field label="Password" hint="At least 8 characters">
          <Input form={form} name="password" type="password" required minLength={8} autoComplete="new-password" />
        </Field>
        {value.role === 'teacher' && (
          <label className="check">
            <input type="checkbox" checked={value.email_alerts} onChange={(e) => setValue({ ...value, email_alerts: e.target.checked })} />
            Email me new jobs that match my qualifications (you can turn this off any time in Updates)
          </label>
        )}
        {(value.role === 'school' || value.role === 'college') && (
          <p className="small muted">New {value.role === 'school' ? 'schools' : 'colleges'} are checked by an administrator before their {value.role === 'school' ? 'vacancies are shown to teachers' : 'applications are accepted'}. You can set everything up meanwhile.</p>
        )}
        <Alert>{error}</Alert>
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending codes…' : 'Continue'}</button>
      </form>
    </AuthShell>
  );
}

function useCountdown(seconds) {
  const [until, setUntil] = useState(() => Date.now() + seconds * 1000);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return [Math.max(0, Math.ceil((until - Date.now()) / 1000)), (s) => setUntil(Date.now() + s * 1000)];
}

function CodeField({ label, channel, sentTo, value, onChange, demo, wait, onResend, resending, autoFocus }) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={`code-${label}`}>{label}</label>
      <span className="hint">Sent to {sentTo}</span>
      <input id={`code-${label}`} className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}"
        maxLength={6} required value={value} autoFocus={autoFocus} placeholder="6-digit code"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))} />
      {demo && <span className="demo-code">Demo mode: {channel} sending isn't set up on this site yet, so here is your code: <strong>{demo}</strong></span>}
      <button type="button" className="btn btn-sm btn-ghost resend" onClick={onResend} disabled={wait > 0 || resending}>
        {resending ? 'Sending…' : wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
      </button>
    </div>
  );
}

function VerifyCodes({ pending, setPending, role, onBack }) {
  const { signIn } = useSession();
  const [codes, setCodes] = useState({ email: '', sms: '' });
  const [emailWait, restartEmail] = useCountdown(pending.resend_after);
  const [smsWait, restartSms] = useCountdown(pending.resend_after);
  const [info, setInfo] = useState('');
  const verify = useAction();
  const resend = useAction();
  const [resending, setResending] = useState('');

  const submit = (e) => {
    e.preventDefault();
    setInfo('');
    verify.run(async () => {
      const { token } = await api('/auth/signup/verify', { method: 'POST', body: { signup_id: pending.signup_id, email_code: codes.email, sms_code: codes.sms } });
      signIn(token);
    });
  };
  const again = (channel) => {
    setInfo(''); setResending(channel);
    resend.run(async () => {
      try {
        const r = await api('/auth/signup/resend', { method: 'POST', body: { signup_id: pending.signup_id, channel } });
        (channel === 'sms' ? restartSms : restartEmail)(r.resend_after);
        setPending({ ...pending, demo: { ...pending.demo, ...r.demo } });
        setCodes({ ...codes, [channel]: '' });
        setInfo(channel === 'sms' ? `A new code was sent to ${pending.mobile}.` : `A new code was sent to ${pending.email}.`);
      } finally { setResending(''); }
    });
  };

  return (
    <AuthShell title="Check your email and phone" footer={<>Wrong details? <button type="button" className="link-button" onClick={onBack}>Go back and change them</button></>}>
      <form onSubmit={submit} className="stack">
        <p className="muted small">Enter both 6-digit codes to create your {ROLE_LABEL[role].toLowerCase()} account. Codes expire in 10 minutes.</p>
        <CodeField label="Email code" channel="email" sentTo={pending.email} value={codes.email} onChange={(v) => setCodes({ ...codes, email: v })}
          demo={pending.demo?.email} wait={emailWait} onResend={() => again('email')} resending={resending === 'email'} autoFocus />
        <CodeField label="SMS code" channel="SMS" sentTo={pending.mobile} value={codes.sms} onChange={(v) => setCodes({ ...codes, sms: v })}
          demo={pending.demo?.sms} wait={smsWait} onResend={() => again('sms')} resending={resending === 'sms'} />
        {info && <Alert kind="success">{info}</Alert>}
        <Alert>{verify.error || resend.error}</Alert>
        <button className="btn btn-primary btn-block" disabled={verify.busy || codes.email.length !== 6 || codes.sms.length !== 6}>
          {verify.busy ? 'Checking…' : 'Verify and create account'}
        </button>
      </form>
    </AuthShell>
  );
}
