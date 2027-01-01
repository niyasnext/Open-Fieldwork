import { reportTopic } from './report-list';
import { settingsSection } from './settings-sections';

// The names of the pages, for headings and the browser tab title, keyed by the first address segment.
const sections: Record<string, string> = {
  '': 'Home',
  properties: 'Properties',
  clients: 'Clients',
  requests: 'Requests',
  quotes: 'Quotes',
  jobs: 'Jobs',
  invoicing: 'To invoice',
  invoices: 'Invoices',
  schedule: 'Schedule',
  products: 'Products & services',
  team: 'Team',
  checklists: 'Checklists & forms',
  time: 'Time tracking',
  expenses: 'Expenses',
  payments: 'Payments',
  pipeline: 'Pipeline',
  chemicals: 'Chemicals',
  insights: 'Insights',
  reports: 'Reports',
  settings: 'Settings',
  audit: 'Activity log',
  account: 'Account security',
  portal: 'Client portal',
  request: 'Request form',
  feedback: 'Feedback',
  'client-hub': 'Client hub',
  legal: 'Legal',
  'test-checkout': 'Checkout',
  'forgot-password': 'Forgot password',
  'reset-password': 'Reset password',
};

/** The name of a page, or undefined for an address that does not exist. */
export const pageName = (page: string): string | undefined =>
  Object.hasOwn(sections, page) ? sections[page] : undefined;

/**
 * Turns an address into a browser tab title: the section name first, then the app name.
 * The client portal passes the company name so its tabs name the business, not Open Fieldwork.
 */
export function pageTitle(address: string, appName = 'Open Fieldwork'): string {
  const path = address.split(/[?#]/)[0] ?? '';
  const page = path.split('/').filter(Boolean)[0] ?? '';
  const part = path.split('/').filter(Boolean)[1];
  const topic = page === 'settings' ? settingsSection(part) : page === 'reports' ? reportTopic(part) : undefined;
  const section = topic?.name ?? pageName(page);
  const name = appName.trim() || 'Open Fieldwork';
  return `${section ?? 'Page not found'} · ${name}`;
}
