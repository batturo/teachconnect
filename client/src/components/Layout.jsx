import { NavLink, Link, Outlet } from 'react-router-dom';
import { api, useSession } from '../api.js';
import { useAction } from './ui.jsx';

const ICONS = {
  home: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-8.5Z',
  search: 'M10.5 4a6.5 6.5 0 1 0 4 11.6l4.4 4.4 1.4-1.4-4.4-4.4A6.5 6.5 0 0 0 10.5 4Zm0 2a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Z',
  doc: 'M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm2 8v2h8v-2H8Zm0 4v2h8v-2H8Zm0-8v2h5V7H8Z',
  bell: 'M12 3a6 6 0 0 0-6 6v4l-2 3v1h16v-1l-2-3V9a6 6 0 0 0-6-6Zm-2.5 16a2.5 2.5 0 0 0 5 0h-5Z',
  user: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 10c4.4 0 8 2 8 4.5V21H4v-2.5C4 16 7.600 14 12 14Z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z',
  check: 'M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3Zm-1.2 14.2-3.5-3.5 1.4-1.4 2.1 2.1 4.9-4.9 1.4 1.4-6.3 6.3Z',
  team: 'M9 5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Zm7.5 1a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM9 13.5c3.6 0 6.5 1.7 6.5 4V20H2.5v-2.5c0-2.3 2.9-4 6.5-4Zm7.6.1c2.9.2 4.9 1.6 4.9 3.4V20h-4.5v-2.5c0-1.6-.8-2.9-2.1-3.8l1.7-.1Z',
};
const Icon = ({ name }) => <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d={ICONS[name]} /></svg>;

const NAV = {
  teacher: [['/home', 'Home', 'home'], ['/jobs', 'Search jobs', 'search'], ['/applications', 'Applications', 'doc']],
  school: [['/home', 'Vacancies', 'home'], ['/faculty', 'Our Faculty', 'team'], ['/vacancies/new', 'Post vacancy', 'plus']],
  agency: [['/home', 'Teachers', 'home'], ['/jobs', 'Search jobs', 'search'], ['/applications', 'Applications', 'doc']],
};
NAV.college = NAV.agency;
NAV.admin = [['/home', 'Approvals', 'check']];

// Shown to a school or college that an administrator has not approved (yet).
function ApprovalBanner() {
  const { me, refresh } = useSession();
  const { busy, error, run } = useAction();
  const status = me.profile?.approval_status;
  if (!status || status === 'approved') return null;
  const kind = me.user.role === 'school' ? 'school' : 'college';
  const offline = kind === 'school'
    ? 'You can complete your profile, post vacancies and set up Our Faculty now. Teachers will see your vacancies once it is approved.'
    : 'You can complete your profile and add your students now. You can apply for jobs on their behalf once it is approved.';
  if (status === 'pending') {
    return (
      <div className="alert alert-warn approval-banner" role="status">
        <span><strong>Your {kind} is waiting for approval by an administrator.</strong> {offline}</span>
        <Link className="btn btn-sm btn-outline" to="/profile">Check your profile</Link>
      </div>
    );
  }
  const resubmit = () => run(async () => { await api('/approval/resubmit', { method: 'POST' }); await refresh(); });
  return (
    <div className="alert alert-error approval-banner" role="alert">
      <span>
        <strong>Your {kind} is not approved, so it is not visible to {kind === 'school' ? 'teachers' : 'schools'}.</strong>
        {me.profile.approval_note && <> Reason: {me.profile.approval_note}</>} Correct your profile details, then ask for another review.
        {error && <> {error}</>}
      </span>
      <span className="actions">
        <Link className="btn btn-sm btn-outline" to="/profile">Edit profile</Link>
        <button className="btn btn-sm btn-primary" onClick={resubmit} disabled={busy}>{busy ? 'Sending…' : 'Ask for another review'}</button>
      </span>
    </div>
  );
}

// For visitors who are not logged in: browse jobs, then log in or sign up.
export function PublicLayout() {
  const items = [['/jobs', 'Search jobs', 'search'], ['/login', 'Log in', 'user'], ['/register?role=teacher', 'Sign up', 'plus']];
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="plain"><Logo /></Link>
        <nav className="nav" aria-label="Main">
          {items.map(([to, label, icon]) => (
            <NavLink key={to} to={to}><span className="nav-icon"><Icon name={icon} /></span><span>{label}</span></NavLink>
          ))}
        </nav>
      </header>
      <main className="content"><Outlet /></main>
    </div>
  );
}

export const Logo = () => (
  <span className="logo"><img src="/icon.svg" alt="" width="28" height="28" />TeachConnect</span>
);

export default function Layout() {
  const { me } = useSession();
  const items = me.user.role === 'admin'
    ? [...NAV.admin, ['/profile', 'Account', 'user']]
    : [...NAV[me.user.role], ['/updates', 'Updates', 'bell'], ['/profile', 'Profile', 'user']];
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/home" className="plain"><Logo /></Link>
        <nav className="nav" aria-label="Main">
          {items.map(([to, label, icon]) => (
            <NavLink key={to} to={to} end={to === '/home'}>
              <span className="nav-icon">
                <Icon name={icon} />
                {to === '/updates' && me.unread > 0 && <span className="dot" aria-label={`${me.unread} unread`}>{me.unread > 9 ? '9+' : me.unread}</span>}
              </span>
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="content"><ApprovalBanner /><Outlet /></main>
    </div>
  );
}
