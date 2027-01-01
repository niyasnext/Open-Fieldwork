'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDownLeft,
  BarChart3,
  BriefcaseBusiness,
  CalendarDays,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  ClipboardCheck,
  Clock3,
  CreditCard,
  FileText,
  FlaskConical,
  History,
  Home,
  Leaf,
  Lightbulb,
  LogOut,
  Menu,
  Package,
  Plus,
  Receipt,
  Settings2,
  ShieldCheck,
  SquareKanban,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { initials, type User } from '@/lib/api';
import { createLinks, entryOf, phoneBar, type MenuEntry } from '@/lib/navigation';

const icons: Record<string, LucideIcon> = {
  '': Home,
  schedule: CalendarDays,
  clients: Users,
  requests: ArrowDownLeft,
  pipeline: SquareKanban,
  quotes: FileText,
  jobs: BriefcaseBusiness,
  invoices: Receipt,
  invoicing: ClipboardCheck,
  payments: CreditCard,
  time: Clock3,
  expenses: Wallet,
  chemicals: FlaskConical,
  products: Package,
  checklists: ClipboardCheck,
  insights: Lightbulb,
  reports: BarChart3,
};
function EntryIcon({ entry, size }: { entry: MenuEntry; size: number }) {
  const Icon = icons[entry.key === 'insights' ? 'reports' : entry.key] ?? Home;
  return <Icon size={size} aria-hidden="true" />;
}

/** Closes an open menu with Escape, which gives the focus back to its button, and with a press outside it. */
function useDismiss(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Inside the phone's menu, Escape closes this list first and not the whole menu.
      event.preventDefault();
      close();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', press);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', press);
      document.removeEventListener('keydown', key);
    };
  }, [open, close]);
  return { box, button };
}

const foldedKey = 'open-fieldwork.menu';
/** Whether the menu shows only icons: as last chosen on this device, and folded at first on a tablet. */
export function useFoldedMenu(): [boolean, () => void] {
  const [chosen, setChosen] = useState<boolean | null>(() => {
    try {
      const stored = localStorage.getItem(foldedKey);
      return stored ? stored === 'folded' : null;
    } catch {
      return null;
    }
  });
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1100px)').matches,
  );
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1100px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const folded = chosen ?? narrow;
  const toggle = useCallback(() => {
    setChosen(!folded);
    try {
      localStorage.setItem(foldedKey, folded ? 'open' : 'folded');
    } catch {}
  }, [folded]);
  return [folded, toggle];
}

/** The menu itself: the same in the sidebar and, on phones, behind "More". */
export function MainMenu({
  user,
  menu,
  page,
  folded,
  children,
}: {
  user: User;
  menu: MenuEntry[][];
  page: string;
  folded?: boolean;
  children?: ReactNode;
}) {
  const active = entryOf(menu, page);
  return (
    <>
      <Link href="/" className="menu-company" title={folded ? user.company?.name : undefined}>
        <span className="brand-mark">
          <Leaf size={22} strokeWidth={2.4} aria-hidden="true" />
        </span>
        <span className="menu-label">
          <strong>{user.company?.name || 'My company'}</strong>
          <small>Open Fieldwork</small>
        </span>
      </Link>
      <nav aria-label="Pages">
        {menu.map((group) => (
          <ul key={group[0]!.key}>
            {group.map((entry) => (
              <li key={entry.key}>
                <Link
                  href={`/${entry.key}`}
                  className={`nav-item ${entry === active ? 'active' : ''}`}
                  aria-current={entry === active ? 'page' : undefined}
                  title={folded ? entry.name : undefined}
                >
                  <EntryIcon entry={entry} size={18} />
                  <span className="menu-label">{entry.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        ))}
      </nav>
      {children}
    </>
  );
}

export function FoldButton({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  const Icon = folded ? ChevronsRight : ChevronsLeft;
  const label = folded ? 'Show the menu names' : 'Fold the menu';
  return (
    <button type="button" className="nav-item fold-button" aria-label={label} title={label} onClick={onToggle}>
      <Icon size={18} aria-hidden="true" />
      <span className="menu-label">Fold menu</span>
    </button>
  );
}

/** The person who is signed in, with everything that is not daily work: company pages, their account, sign out. */
export function ProfileMenu({
  user,
  page,
  placement,
  onSignOut,
}: {
  user: User;
  page: string;
  placement: 'sidebar' | 'top';
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { box, button } = useDismiss(open, close);
  const admin = user.role === 'ADMIN';
  const link = (key: string, name: string, Icon: LucideIcon) => (
    <li>
      <Link
        href={`/${key}`}
        aria-current={page === key || (key === 'settings' && page === 'team') ? 'page' : undefined}
        onClick={close}
      >
        <Icon size={17} aria-hidden="true" />
        {name}
      </Link>
    </li>
  );
  return (
    <div className={`profile-menu ${placement === 'top' ? 'top' : 'side'}`} ref={box}>
      <button
        type="button"
        ref={button}
        className={`profile-button ${['settings', 'team', 'audit', 'account'].includes(page) ? 'active' : ''}`}
        aria-expanded={open}
        aria-label={`${user.name}: ${admin ? 'settings and account' : 'your account'}`}
        title={placement === 'top' ? undefined : user.name}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="avatar">{initials(user.name)}</span>
        {placement === 'sidebar' && (
          <>
            <span className="menu-label">
              <strong>{user.name}</strong>
              <small>{admin ? 'Settings & account' : 'Your account'}</small>
            </span>
            <ChevronsUpDown size={16} aria-hidden="true" className="menu-label" />
          </>
        )}
      </button>
      {open && (
        <div className="menu-popover">
          <p className="menu-person">
            <strong>{user.name}</strong>
            <small>{user.email}</small>
          </p>
          {admin && (
            <>
              <h2>Company</h2>
              <ul>
                {link('settings', 'Settings', Settings2)}
                {link('audit', 'Activity log', History)}
              </ul>
            </>
          )}
          <h2>Your account</h2>
          <ul>
            {link('account', 'Account security', ShieldCheck)}
            <li>
              <button
                type="button"
                onClick={() => {
                  close();
                  onSignOut();
                }}
              >
                <LogOut size={17} aria-hidden="true" />
                Sign out
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}

/** "New": every record this person may create, from any page. */
export function CreateMenu({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { box, button } = useDismiss(open, close);
  const links = createLinks(user);
  if (!links.length) return null;
  return (
    <div className="create-menu" ref={box}>
      <button
        type="button"
        ref={button}
        className="button secondary"
        aria-expanded={open}
        aria-label="New record"
        onClick={() => setOpen((value) => !value)}
      >
        <Plus size={17} aria-hidden="true" />
        <span>New</span>
      </button>
      {open && (
        <div className="menu-popover">
          <ul>
            {links.map((item) => {
              const Icon = icons[item.href.slice(1).split('?')[0]!] ?? Plus;
              return (
                <li key={item.href}>
                  <Link href={item.href} onClick={close}>
                    <Icon size={17} aria-hidden="true" />
                    {item.name}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The pages that belong together, such as invoices, work to invoice and payments. */
export function PageTabs({ entry, page }: { entry: MenuEntry | undefined; page: string }) {
  if (!entry || entry.pages.length < 2) return null;
  return (
    <nav className="page-tabs" aria-label={`${entry.name} pages`}>
      {entry.pages.map((item) => (
        <Link key={item.key} href={`/${item.key}`} aria-current={item.key === page ? 'page' : undefined}>
          {item.name}
        </Link>
      ))}
    </nav>
  );
}

/** The bar at the bottom of a phone. */
export function PhoneBar({
  menu,
  page,
  open,
  onMore,
}: {
  menu: MenuEntry[][];
  page: string;
  open: boolean;
  onMore: () => void;
}) {
  const { entries, more } = phoneBar(menu);
  const active = entryOf(menu, page);
  return (
    <nav className="phone-bar" aria-label="Main navigation">
      {entries.map((entry) => (
        <Link key={entry.key} href={`/${entry.key}`} aria-current={entry === active ? 'page' : undefined}>
          <EntryIcon entry={entry} size={21} />
          <span>{entry.key === 'time' ? 'Time' : entry.name}</span>
        </Link>
      ))}
      {more && (
        <button
          type="button"
          className={active && !entries.includes(active) ? 'active' : ''}
          aria-label="More pages"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls="open-fieldwork-mobile-navigation"
          onClick={onMore}
        >
          <Menu size={21} aria-hidden="true" />
          <span>More</span>
        </button>
      )}
    </nav>
  );
}
