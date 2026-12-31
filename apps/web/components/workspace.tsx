'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowDownLeft,
  BarChart3,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  ClipboardCheck,
  Clock3,
  CreditCard,
  FileText,
  FlaskConical,
  Home,
  Lightbulb,
  SquareKanban,
  Leaf,
  LogOut,
  Menu,
  Package,
  Plus,
  Receipt,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import {
  api,
  ApiError,
  date,
  greeting,
  initials,
  save,
  setCurrency,
  setPricingVisible,
  setRegionalFormat,
  setTimeZone,
  type User,
} from '@/lib/api';
import { regionalFormat } from '@/lib/company-settings';
import { storedToast, toastKey, toastRecord } from '@/lib/toast';
import { can, nameAndAddressOnly, onMenu } from '@/lib/permissions';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, Toast, value } from './ui';
import {
  clearOfflineData,
  ConnectionLabel,
  discardUnsynced,
  SyncBanner,
  SyncProvider,
  unsyncedCount,
} from './sync-queue';
import { Dashboard } from './dashboard';
import { Clients } from './clients';
import { Properties } from './properties';
import { WorkList, WorkDetail } from './work';
import { Schedule } from './schedule';
import { Administration } from './administration';
import { TimeTracking } from './time-tracking/time-tracking';
import { ChecklistsPage } from './checklists/checklists-page';
import { Portal } from './portal';
import { Expenses } from './expenses/expenses';
import { InvoicingWorkspace } from './invoicing/invoicing';
import { Payments } from './payments';
import { ChemicalsPage } from './chemicals';
import { PipelinePage } from './pipeline';
import { Insights } from './insights';
import { PublicRequestForm } from './request-forms';
import { ClientHubSignIn } from './client-hub-sign-in';
import { PublicLegalPage } from './legal/public-legal';
import { TestCheckout } from './online-payments';
import { PublicFeedback } from './job-follow-ups';
import { ForgotPassword, ResetPassword } from './account-security';
import { AccountSecurity, MfaLoginStep } from './two-step';
import { isMfaChallenge } from '@/lib/mfa';
import { canUsePipeline } from '@/lib/pipeline';
import { ResponsiveSidebar } from './responsive-sidebar';
import { MentionsBell } from './mentions-bell';
import { SessionEnded } from './session-ended';
import { setMailDelivery } from '@/lib/mail-delivery';
import { pageTitle } from '@/lib/page-title';

const navigation = [
  {
    section: 'WORKSPACE',
    items: [
      { key: '', name: 'Overview', icon: Home },
      { key: 'schedule', name: 'Schedule', icon: CalendarDays },
      { key: 'clients', name: 'Clients', icon: Users },
    ],
  },
  {
    section: 'WORK',
    items: [
      { key: 'requests', name: 'Requests', icon: ArrowDownLeft },
      { key: 'quotes', name: 'Quotes', icon: FileText },
      { key: 'pipeline', name: 'Pipeline', icon: SquareKanban },
      { key: 'jobs', name: 'Jobs', icon: BriefcaseBusiness },
      { key: 'invoices', name: 'Invoices', icon: Receipt },
      { key: 'payments', name: 'Payments', icon: CreditCard },
      { key: 'invoicing', name: 'To invoice', icon: ClipboardCheck },
    ],
  },
  {
    section: 'BUSINESS',
    items: [
      { key: 'products', name: 'Products & services', icon: Package },
      { key: 'checklists', name: 'Checklists & forms', icon: ClipboardCheck },
      { key: 'team', name: 'Team', icon: Users },
      { key: 'time', name: 'Time tracking', icon: Clock3 },
      { key: 'expenses', name: 'Expenses', icon: Wallet },
      { key: 'chemicals', name: 'Chemicals', icon: FlaskConical },
      { key: 'insights', name: 'Insights', icon: Lightbulb },
      { key: 'reports', name: 'Reports', icon: BarChart3 },
    ],
  },
];
const pageMeta: Record<string, { title: string; description: string }> = {
  '': { title: 'Your business, at a glance', description: 'A little clarity for a productive day.' },
  properties: { title: 'Service properties', description: 'Service details and work history at every address.' },
  clients: { title: 'Clients', description: 'Good relationships start with the details.' },
  requests: { title: 'Requests', description: 'Turn new opportunities into your next great job.' },
  quotes: { title: 'Quotes', description: 'Clear estimates. Confident clients.' },
  jobs: { title: 'Jobs', description: 'Keep every job moving from booked to done.' },
  invoicing: { title: 'To invoice', description: 'Prepare drafts for completed work and planned billing periods.' },
  invoices: { title: 'Invoices', description: 'Stay on top of what’s paid and what’s next.' },
  schedule: { title: 'Schedule', description: 'The right people, in the right place, on time.' },
  products: { title: 'Products & services', description: 'Your catalog, ready for every quote and job.' },
  team: { title: 'Your team', description: 'The people who make great work happen.' },
  checklists: {
    title: 'Checklists & forms',
    description: 'Clear steps. Consistent service. A record of every detail.',
  },
  time: { title: 'Time tracking', description: 'Know where the time goes. Make every hour count.' },
  expenses: { title: 'Expenses', description: 'A clear record of what it takes to get the job done.' },
  payments: {
    title: 'Payments',
    description: 'Every payment, deposit and refund, and the online payments clients started.',
  },
  pipeline: { title: 'Sales pipeline', description: 'Every open request and quote, from first contact to won.' },
  chemicals: {
    title: 'Chemical tracking',
    description: 'Every chemical and pesticide application, ready when you need the record.',
  },
  insights: { title: 'Insights', description: 'How the business is doing, at a glance.' },
  reports: { title: 'Business reports', description: 'The numbers behind your next move.' },
  settings: { title: 'Company settings', description: 'Make Open Fieldwork work for your business.' },
  audit: { title: 'Activity log', description: 'A transparent record of changes in your company.' },
  // everyone's own account security.
  account: { title: 'Account security', description: 'Two-step sign-in and recovery codes for your own account.' },
};

export type PageProps = { refresh: number; notify: (message: string) => void; user: User };

export function Workspace() {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [toast, setToast] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [signingOut, setSigningOut] = useState(false),
    [signOutError, setSignOutError] = useState('');
  const path = pathname.split('/').filter(Boolean);
  const page = path[0] || '';
  const id = path[1];
  // The latest notice survives the remount that follows navigation (see lib/toast).
  useEffect(() => {
    let carried: string | null = null;
    try {
      carried = storedToast(sessionStorage.getItem(toastKey), Date.now());
    } catch {}
    if (carried) setToast(carried);
  }, []);
  const notify = useCallback((message: string) => {
    setToast(message);
    setRefresh((value) => value + 1);
    try {
      sessionStorage.setItem(toastKey, toastRecord(message, Date.now()));
    } catch {}
  }, []);
  const closeToast = useCallback(() => {
    setToast('');
    try {
      sessionStorage.removeItem(toastKey);
    } catch {}
  }, []);
  const closeDrawer = useCallback(() => setDrawer(false), []);
  const loadUser = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api<User | { user: User }>('auth/me');
      const signedIn = 'user' in result ? result.user : result;
      setCurrency(signedIn.company?.currency);
      setTimeZone(signedIn.company?.timeZone);
      setMailDelivery(signedIn.mailDelivery);
      setRegionalFormat(regionalFormat(signedIn.company));
      setPricingVisible(signedIn.role !== 'OFFICE' || signedIn.permissions?.showPricing !== false);
      setUser(signedIn);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401))
        setError(error instanceof Error ? error.message : 'Cannot connect to your workspace.');
    } finally {
      setLoading(false);
    }
  }, []);
  // The client portal and published request forms work without a staff session.
  // /feedback/<token> is the job follow-up survey page, without signing in.
  // /client-hub/<key> is the company's client hub sign-in page.
  // /forgot-password and /reset-password work without a session.
  // /test-checkout/<session> is the simulated payment gateway's checkout page (PAYMENTS_MODE=simulated only).
  // /legal/<client hub key>/<document> is a company's published legal document.
  const isPublic =
    page === 'portal' ||
    page === 'request' ||
    page === 'feedback' ||
    page === 'client-hub' ||
    page === 'forgot-password' ||
    page === 'reset-password' ||
    page === 'test-checkout' ||
    page === 'legal';
  useEffect(() => {
    if (!isPublic) void loadUser();
  }, [loadUser, isPublic]);
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);
  // Every section and record page keeps its own tab title, also after Back and Forward.
  useEffect(() => {
    document.title = isPublic || user ? pageTitle(pathname) : 'Sign in · Open Fieldwork';
  }, [isPublic, pathname, user]);
  if (page === 'portal') return <Portal />;
  if (page === 'request') return <PublicRequestForm slug={id ?? ''} />;
  if (page === 'feedback') return <PublicFeedback token={id ?? ''} />;
  if (page === 'client-hub') return <ClientHubSignIn hubKey={id ?? ''} />;
  if (page === 'legal') return <PublicLegalPage hubKey={id ?? ''} slug={path[2] ?? ''} />;
  if (page === 'test-checkout') return <TestCheckout sessionId={id ?? ''} />;
  if (page === 'forgot-password') return <ForgotPassword />;
  if (page === 'reset-password') return <ResetPassword />;
  if (loading)
    return (
      <div className="boot-screen">
        <div className="brand-mark">
          <Leaf size={27} />
        </div>
        <Loading />
      </div>
    );
  if (!user) return <Login onLogin={loadUser} error={error} />;
  // With client access at NAME_ADDRESS the menu is their own schedule, time and expenses, like a field crew's.
  const allowed = (key: string) =>
    user.role === 'FIELD'
      ? ['', 'schedule', 'jobs', 'time', 'expenses'].includes(key)
      : nameAndAddressOnly(user)
        ? ['', 'schedule', 'time'].includes(key) || (key === 'expenses' && can(user, { expenses: 'OWN' }))
        : user.role === 'OFFICE'
          ? !['team', 'settings', 'audit', 'communications'].includes(key) &&
            (!['reports', 'insights'].includes(key) || can(user, { switch: 'reports' })) &&
            (key !== 'payments' || can(user, { switch: 'showPricing' })) &&
            (key !== 'chemicals' || !!user.company?.chemicalTrackingEnabled) &&
            (key !== 'pipeline' || canUsePipeline(user)) &&
            (key !== 'invoicing' || can(user, { area: 'invoices', level: 'VIEW' })) &&
            (key !== 'expenses' || can(user, { expenses: 'OWN' })) &&
            (!['clients', 'requests', 'quotes', 'jobs', 'invoices'].includes(key) || onMenu(user, key as 'clients'))
          : key !== 'chemicals' || !!user.company?.chemicalTrackingEnabled;
  const meta = pageMeta[page];
  const props = { refresh, notify, user };
  // Signing out discards changes that have not synced, so it asks first; offline data leaves the device.
  async function logout(discard = false) {
    setSignOutError('');
    if (!discard && unsyncedCount(user!.id)) {
      setSigningOut(true);
      return;
    }
    try {
      await save('auth/logout');
    } catch (error) {
      // A session that has already ended leaves only this device to clear.
      if (!(error instanceof ApiError && error.status === 401)) {
        const message =
          error instanceof ApiError
            ? error.message
            : 'You are still signed in: signing out needs a connection. Try again when you are back online.';
        if (discard) setSignOutError(message);
        else setToast(message);
        return;
      }
    }
    await discardUnsynced(user!.id);
    await clearOfflineData();
    setSigningOut(false);
    setUser(null);
    router.push('/');
  }
  return (
    <SyncProvider userId={user.id} onSynced={notify}>
      <div className="app-shell">
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <ResponsiveSidebar open={drawer} onClose={closeDrawer}>
          <Link href="/" className="brand">
            <span className="brand-mark">
              <Leaf size={24} strokeWidth={2.4} />
            </span>
            <span>
              open fieldwork<span className="brand-dot">.</span>
            </span>
          </Link>
          <div className="workspace-switch">
            <span className="workspace-avatar">{(user.company?.name || 'W').trim().charAt(0).toUpperCase()}</span>
            <div>
              <strong>{user.company?.name || 'My workspace'}</strong>
              <small>Single company</small>
            </div>
            <ShieldCheck size={16} />
          </div>
          <nav>
            {navigation
              .filter((group) => group.items.some((item) => allowed(item.key)))
              .map((group) => (
                <div className="nav-group" key={group.section}>
                  <p>{group.section}</p>
                  {group.items
                    .filter((item) => allowed(item.key))
                    .map((item) => (
                      <Link
                        href={`/${item.key}`}
                        key={item.key}
                        className={`nav-item ${page === item.key ? 'active' : ''}`}
                        aria-current={page === item.key ? 'page' : undefined}
                      >
                        <item.icon size={18} />
                        <span>{item.name}</span>
                        {page === item.key && <span className="active-dot" />}
                      </Link>
                    ))}
                </div>
              ))}
          </nav>
          <div className="sidebar-bottom">
            {user.role === 'ADMIN' && (
              <>
                <Link href="/settings" className={`nav-item ${page === 'settings' ? 'active' : ''}`}>
                  <Settings2 size={18} />
                  Settings
                </Link>
                <Link href="/audit" className={`nav-item ${page === 'audit' ? 'active' : ''}`}>
                  <Activity size={18} />
                  Activity log
                </Link>
              </>
            )}
            <Link href="/account" className={`nav-item ${page === 'account' ? 'active' : ''}`}>
              <ShieldCheck size={18} />
              Account security
            </Link>
            <div className="profile">
              <span className="avatar">{initials(user.name)}</span>
              <div>
                <strong>{user.name}</strong>
                <small>{user.role.toLowerCase()}</small>
              </div>
              <button aria-label="Sign out" onClick={() => void logout()}>
                <LogOut size={17} />
              </button>
            </div>
          </div>
        </ResponsiveSidebar>
        <div className="main-shell">
          <header className="topbar">
            <div className="breadcrumb">
              <button
                className="icon-button menu-button"
                aria-label="Open navigation"
                aria-haspopup="dialog"
                aria-expanded={drawer}
                aria-controls="open-fieldwork-mobile-navigation"
                onClick={() => setDrawer(true)}
              >
                <Menu size={22} />
              </button>
              <span>Workspace</span>
              <span className="slash">/</span>
              <strong>
                {meta?.title === 'Your business, at a glance' ? 'Overview' : pageMeta[page]?.title || 'Page'}
              </strong>
              {id && (
                <>
                  <span className="slash">/</span>
                  <span>Details</span>
                </>
              )}
            </div>
            <div className="topbar-right">
              <MentionsBell user={user} />
              <span className="today-label">
                {date(new Date().toISOString(), { weekday: 'short', month: 'short', day: 'numeric' })}
              </span>
              <ConnectionLabel />
              <span className="avatar small">{initials(user.name)}</span>
            </div>
          </header>
          <main id="main-content" className="main-content">
            <SyncBanner />
            {!id && (
              <div className="page-heading">
                <div>
                  <div className="eyebrow">
                    {page ? 'YOUR WORK, CONNECTED' : `${greeting()}, ${user.name.split(' ')[0]}`.toUpperCase()}
                  </div>
                  <h1>{meta?.title || 'Page not found'}</h1>
                  <p>{meta?.description || 'This page is not part of your workspace.'}</p>
                </div>
                {page === '' && user.role !== 'FIELD' && can(user, { area: 'requests', level: 'EDIT' }) && (
                  <Link className="button primary" href="/requests?new=1">
                    <Plus size={18} />
                    New request
                  </Link>
                )}
              </div>
            )}
            {page === '' ? (
              <Dashboard {...props} />
            ) : page === 'clients' ? (
              <Clients {...props} id={id} />
            ) : page === 'properties' ? (
              <Properties {...props} id={id} />
            ) : ['requests', 'quotes', 'jobs', 'invoices'].includes(page) ? (
              id ? (
                <WorkDetail {...props} kind={page as 'requests' | 'quotes' | 'jobs' | 'invoices'} id={id} />
              ) : (
                <WorkList {...props} kind={page as 'requests' | 'quotes' | 'jobs' | 'invoices'} />
              )
            ) : page === 'invoicing' ? (
              <InvoicingWorkspace {...props} />
            ) : page === 'schedule' ? (
              <Schedule {...props} />
            ) : page === 'time' ? (
              <TimeTracking {...props} />
            ) : page === 'checklists' ? (
              <ChecklistsPage {...props} />
            ) : page === 'expenses' ? (
              <Expenses {...props} id={id} />
            ) : page === 'insights' ? (
              <Insights {...props} />
            ) : page === 'payments' ? (
              <Payments {...props} />
            ) : page === 'chemicals' && user.role !== 'FIELD' ? (
              <ChemicalsPage {...props} />
            ) : page === 'pipeline' && canUsePipeline(user) ? (
              <PipelinePage {...props} />
            ) : page === 'account' ? (
              <AccountSecurity {...props} />
            ) : ['pipeline', 'chemicals'].includes(page) ||
              (['team', 'settings', 'audit'].includes(page) && user.role !== 'ADMIN') ? (
              <section className="card">
                <Empty
                  title="You do not have access to this page"
                  text="Ask an administrator of your company if you need it."
                  action={
                    <Link href="/" className="button primary">
                      Back to overview
                    </Link>
                  }
                />
              </section>
            ) : meta ? (
              <Administration {...props} page={page} />
            ) : (
              <div className="card">
                <Link href="/" className="button primary">
                  Back to overview
                </Link>
              </div>
            )}
          </main>
          <footer className="workspace-footer">
            <Leaf size={14} />
            <span>Made for the work that matters.</span>
            <span className="footer-right">Open Fieldwork · Company workspace</span>
          </footer>
        </div>
        {toast && <Toast message={toast} onClose={closeToast} />}
        <SessionEnded user={user} onSignedIn={() => notify('You are signed in again.')} />
        {signingOut && (
          <Modal
            title="Sign out?"
            subtitle="Some changes on this device have not synced yet."
            onClose={() => setSigningOut(false)}
          >
            <p className="confirm-copy">
              Signing out discards{' '}
              {unsyncedCount(user.id) === 1 ? '1 change that has' : `${unsyncedCount(user.id)} changes that have`} not
              synced. Stay signed in until you are back online to keep them.
            </p>
            {signOutError && <ErrorMessage message={signOutError} />}
            <footer className="form-footer">
              <Button variant="secondary" onClick={() => setSigningOut(false)}>
                Stay signed in
              </Button>
              <Button variant="danger" onClick={() => void logout(true)}>
                Discard and sign out
              </Button>
            </footer>
          </Modal>
        )}
      </div>
    </SyncProvider>
  );
}

function Login({ onLogin, error }: { onLogin: () => Promise<void>; error: string }) {
  // With two-step sign-in on, a right password leads to a code step.
  const [challenge, setChallenge] = useState<string | null>(null);
  return (
    <div className="login-page">
      <div className="login-story">
        <Link href="/" className="brand">
          <span className="brand-mark">
            <Leaf size={26} />
          </span>
          <span>open fieldwork.</span>
        </Link>
        <div className="login-copy">
          <span className="eyebrow">GREAT SERVICE STARTS HERE</span>
          <h1>
            Less busywork.
            <br />
            More good work.
          </h1>
          <p>Your clients, your team, and everything in between. A clearer way to run your service business.</p>
          <div className="login-features">
            <span>
              <Check size={16} />
              Plan your day
            </span>
            <span>
              <Check size={16} />
              Keep work moving
            </span>
            <span>
              <Check size={16} />
              Get paid
            </span>
          </div>
        </div>
        <div className="login-decoration">
          <div className="decoration-card">
            <CalendarDays size={25} />
            <div>
              <strong>Everything in its place.</strong>
              <span>One workspace. A better workday.</span>
            </div>
            <span className="decoration-check">
              <Check size={20} />
            </span>
          </div>
          <div className="decoration-line" />
          <div className="decoration-dots" />
        </div>
        <p className="login-bottom">Built for people who take pride in their work.</p>
      </div>
      <div className="login-panel">
        <div className="login-form">
          <span className="pill">
            <ShieldCheck size={14} />
            Your company workspace
          </span>
          <h2>{challenge ? 'Two-step sign-in' : 'Welcome back'}</h2>
          <p>
            {challenge ? 'One more step to keep your account safe.' : 'Sign in and make room for a better workday.'}
          </p>
          {error && !challenge && <ErrorMessage message={error} />}
          {challenge ? (
            <MfaLoginStep
              challenge={challenge}
              onSignedIn={async () => {
                await clearOfflineData();
                await onLogin();
              }}
              onRestart={() => setChallenge(null)}
            />
          ) : (
            <Form
              submitLabel="Sign in to Open Fieldwork"
              onSubmit={async (data) => {
                const result = await save('auth/login', {
                  email: value(data, 'email'),
                  password: value(data, 'password'),
                });
                if (isMfaChallenge(result)) {
                  setChallenge(result.challenge);
                  return;
                }
                await clearOfflineData();
                await onLogin();
              }}
            >
              <Field label="Email address" required>
                <input name="email" type="email" autoComplete="username" placeholder="you@example.com" required />
              </Field>
              <Field label="Password" required>
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  required
                  minLength={8}
                />
              </Field>
            </Form>
          )}
          {!challenge && (
            <p className="login-help">
              <Link href="/forgot-password">Forgot your password?</Link>
            </p>
          )}
          <p className="login-help">Need access? Contact your company administrator.</p>
        </div>
      </div>
    </div>
  );
}
