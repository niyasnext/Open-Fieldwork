// What each person finds in the menu, in the tabs of a page and under "New". The API decides about access; these
// helpers only leave out what a person may not use. Pure and unit-tested.
import { can, canCreate, nameAndAddressOnly, onMenu, type Area, type Permissions } from './permissions';
import { canUsePipeline } from './pipeline';

type Person = {
  id?: string;
  role: string;
  permissions?: Permissions | null;
  company?: { chemicalTrackingEnabled?: boolean | null } | null;
};

export type MenuPage = { key: string; name: string };
export type MenuEntry = MenuPage & {
  /** The pages of this entry that the person may open. With more than one, they are tabs in the header. */
  pages: MenuPage[];
};

const page = (key: string, name: string): MenuPage => ({ key, name });
/** The menu, in groups: the day, the work from request to payment, the crew, and the business. */
const groups: { name: string; pages: MenuPage[] }[][] = [
  [
    { name: 'Home', pages: [page('', 'Home')] },
    { name: 'Schedule', pages: [page('schedule', 'Schedule')] },
  ],
  [
    { name: 'Clients', pages: [page('clients', 'Clients')] },
    { name: 'Requests', pages: [page('requests', 'Requests'), page('pipeline', 'Pipeline')] },
    { name: 'Quotes', pages: [page('quotes', 'Quotes')] },
    { name: 'Jobs', pages: [page('jobs', 'Jobs')] },
    {
      name: 'Invoices',
      pages: [page('invoices', 'Invoices'), page('invoicing', 'To invoice'), page('payments', 'Payments')],
    },
  ],
  [
    { name: 'Time tracking', pages: [page('time', 'Time tracking')] },
    { name: 'Expenses', pages: [page('expenses', 'Expenses')] },
    { name: 'Chemicals', pages: [page('chemicals', 'Chemicals')] },
  ],
  [
    { name: 'Products & services', pages: [page('products', 'Products & services')] },
    { name: 'Checklists & forms', pages: [page('checklists', 'Checklists & forms')] },
    { name: 'Reports', pages: [page('insights', 'Insights'), page('reports', 'Reports')] },
  ],
];
/** For administrators only, and in the profile menu instead of the main one. Team is part of Settings. */
export const companyPages = ['settings', 'team', 'audit'];
const recordAreas = ['clients', 'requests', 'quotes', 'jobs', 'invoices'];

/** Whether a page is in a person's menu. Pages left out by "Show on menu" can still be opened from a link. */
export function inMenu(user: Person, key: string): boolean {
  if (companyPages.includes(key)) return false;
  if (user.role === 'FIELD') return ['', 'schedule', 'jobs', 'time', 'expenses'].includes(key);
  if (key === 'chemicals' && !user.company?.chemicalTrackingEnabled) return false;
  if (user.role !== 'OFFICE') return true;
  // With client access at NAME_ADDRESS the menu is their own schedule, time and expenses, like a field crew's.
  if (nameAndAddressOnly(user))
    return ['', 'schedule', 'time'].includes(key) || (key === 'expenses' && can(user, { expenses: 'OWN' }));
  if (key === 'reports' || key === 'insights') return can(user, { switch: 'reports' });
  if (key === 'payments') return can(user, { switch: 'showPricing' });
  if (key === 'pipeline') return canUsePipeline(user);
  if (key === 'invoicing') return can(user, { area: 'invoices', level: 'VIEW' });
  if (key === 'expenses') return can(user, { expenses: 'OWN' });
  return !recordAreas.includes(key) || onMenu(user, key as Area);
}

/**
 * Whether a page, or any record in it, can show something to this person; the others say so instead of asking the
 * server in vain. Whether one record is theirs is for the API to say.
 */
export function mayOpen(user: Person, key: string): boolean {
  if (user.role === 'ADMIN' || key === 'account') return true;
  if (companyPages.includes(key)) return false;
  if (user.role === 'FIELD') return ['', 'schedule', 'jobs', 'time', 'expenses', 'checklists'].includes(key);
  if (recordAreas.includes(key)) return can(user, { area: key as Area, level: 'VIEW' });
  if (key === 'properties' || key === 'chemicals') return can(user, { area: 'clients', level: 'VIEW' });
  if (key === 'invoicing') return can(user, { area: 'invoices', level: 'VIEW' });
  if (key === 'reports' || key === 'insights') return can(user, { switch: 'reports' });
  if (key === 'payments') return can(user, { switch: 'showPricing' });
  if (key === 'pipeline') return canUsePipeline(user);
  if (key === 'expenses') return can(user, { expenses: 'OWN' });
  return true;
}

/** The menu of a person: groups of entries, without the empty ones. */
export function menuFor(user: Person): MenuEntry[][] {
  return groups
    .map((group) =>
      group.flatMap(({ name, pages }) => {
        const open = pages.filter((item) => inMenu(user, item.key));
        const first = open[0];
        if (!first) return [];
        // An entry that is left with another page than its own carries the name of that page.
        return [{ key: first.key, name: open.includes(pages[0]!) ? name : first.name, pages: open }];
      }),
    )
    .filter((group) => group.length > 0);
}

/** The entry a page belongs to. A property is part of its client. */
export const entryOf = (menu: MenuEntry[][], key: string) =>
  menu.flat().find((entry) => entry.pages.some((item) => item.key === (key === 'properties' ? 'clients' : key)));

const barSize = 5;
const barFirst = ['', 'schedule', 'clients', 'jobs', 'quotes', 'invoices', 'time', 'expenses'];
/**
 * The bar at the bottom of a phone. A short menu fits completely; a longer one shows what is used most, and `more`
 * opens the rest.
 */
export function phoneBar(menu: MenuEntry[][]): { entries: MenuEntry[]; more: boolean } {
  const all = menu.flat();
  if (all.length <= barSize) return { entries: all, more: false };
  const preferred = barFirst.flatMap((key) => all.filter((entry) => entry.key === key));
  return { entries: preferred.slice(0, barSize - 1), more: true };
}

/** What "New" offers: every kind of record this person may create, as an address that opens its form. */
export function createLinks(user: Person): { name: string; href: string }[] {
  if (user.role === 'FIELD') return [];
  return [
    { name: 'Client', href: '/clients?new=1', show: can(user, { area: 'clients', level: 'EDIT' }) },
    { name: 'Request', href: '/requests?new=1', show: canCreate(user, 'requests') },
    { name: 'Quote', href: '/quotes?new=1', show: canCreate(user, 'quotes') },
    { name: 'Job', href: '/jobs?new=1', show: canCreate(user, 'jobs') },
    { name: 'Invoice', href: '/invoices?new=1', show: canCreate(user, 'invoices') },
    { name: 'Expense', href: '/expenses?new=1', show: can(user, { expenses: 'OWN' }) },
  ]
    .filter((link) => link.show)
    .map(({ name, href }) => ({ name, href }));
}
