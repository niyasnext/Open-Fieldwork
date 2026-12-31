'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CalendarDays, Check, Leaf, ShieldCheck } from 'lucide-react';
import {
  api,
  ApiError,
  save,
  setCurrency,
  setPricingVisible,
  setRegionalFormat,
  setTimeZone,
  type User,
} from '@/lib/api';
import { reportTopic } from '@/lib/report-list';
import { regionalFormat } from '@/lib/company-settings';
import { storedToast, toastKey, toastRecord } from '@/lib/toast';
import { companyPages, entryOf, mayOpen, menuFor } from '@/lib/navigation';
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
import { settingsTitle } from './settings';
import { ResponsiveSidebar } from './responsive-sidebar';
import { CreateMenu, FoldButton, MainMenu, PageTabs, PhoneBar, ProfileMenu, useFoldedMenu } from './navigation';
import { MentionsBell } from './mentions-bell';
import { SessionEnded } from './session-ended';
import { setMailDelivery } from '@/lib/mail-delivery';
import { pageName, pageTitle } from '@/lib/page-title';

export type PageProps = { refresh: number; notify: (message: string) => void; user: User };

export function Workspace() {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [folded, toggleFolded] = useFoldedMenu();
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
  const menu = menuFor(user);
  const entry = entryOf(menu, page);
  const settings = page === 'team' || (page === 'settings' && !!id);
  const report = page === 'reports' && !!id;
  const name = settings ? settingsTitle(page, id) : report ? (reportTopic(id)?.name ?? 'Report') : pageName(page);
  // A list or tool page that this person cannot use says so. The page of one record asks the server.
  const refused = !!name && !mayOpen(user, page) && (!id || report || companyPages.includes(page));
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
      <div className={`app-shell ${folded ? 'folded' : ''}`}>
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <ResponsiveSidebar open={drawer} onClose={closeDrawer}>
          <MainMenu user={user} menu={menu} page={page} folded={folded} />
          <div className="sidebar-bottom">
            <FoldButton folded={folded} onToggle={toggleFolded} />
            <ProfileMenu user={user} page={page} placement="sidebar" onSignOut={() => void logout()} />
          </div>
        </ResponsiveSidebar>
        <div className="main-shell">
          <header className="topbar">
            {(settings || report) && name && !refused ? (
              <>
                <Link className="topbar-back" href={report ? '/reports' : '/settings'}>
                  <ArrowLeft size={17} aria-hidden="true" />
                  <span>{report ? 'Reports' : 'Settings'}</span>
                </Link>
                <h1>{name}</h1>
              </>
            ) : id && name && !refused ? (
              <Link className="topbar-back" href={`/${page === 'properties' ? 'clients' : page}`}>
                <ArrowLeft size={17} aria-hidden="true" />
                {page === 'properties' ? 'Clients' : name}
              </Link>
            ) : (
              <h1>{name ?? 'Page not found'}</h1>
            )}
            {!id && !refused && <PageTabs entry={entry} page={page} />}
            <div className="topbar-right">
              <ConnectionLabel />
              <CreateMenu user={user} />
              <MentionsBell user={user} />
              <ProfileMenu user={user} page={page} placement="top" onSignOut={() => void logout()} />
            </div>
          </header>
          <main id="main-content" className="main-content">
            <SyncBanner />
            {refused ? (
              <NoAccess />
            ) : page === '' ? (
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
            ) : page === 'chemicals' ? (
              <ChemicalsPage {...props} />
            ) : page === 'pipeline' ? (
              <PipelinePage {...props} />
            ) : page === 'account' ? (
              <AccountSecurity {...props} />
            ) : name ? (
              <Administration {...props} page={page} id={id} />
            ) : (
              <section className="card">
                <Empty
                  title="This page does not exist"
                  text="The address may be mistyped or out of date."
                  action={
                    <Link href="/" className="button primary">
                      Go to Home
                    </Link>
                  }
                />
              </section>
            )}
          </main>
        </div>
        <PhoneBar menu={menu} page={page} open={drawer} onMore={() => setDrawer(true)} />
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

function NoAccess() {
  return (
    <section className="card">
      <Empty
        title="You do not have access to this page"
        text="Ask an administrator of your company if you need it."
        action={
          <Link href="/" className="button primary">
            Go to Home
          </Link>
        }
      />
    </section>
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
