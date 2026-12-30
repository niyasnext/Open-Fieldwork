// Section names for the browser tab title, keyed by the first address segment.
const sections: Record<string, string> = {
  '': 'Overview',
  properties: 'Service properties',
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
  pipeline: 'Sales pipeline',
  chemicals: 'Chemical tracking',
  insights: 'Insights',
  reports: 'Reports',
  settings: 'Company settings',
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

/**
 * Turns an address into a browser tab title: the section name first, then the app name.
 * The client portal passes the company name so its tabs name the business, not Open Fieldwork.
 */
export function pageTitle(address: string, appName = 'Open Fieldwork'): string {
  const path = address.split(/[?#]/)[0] ?? '';
  const page = path.split('/').filter(Boolean)[0] ?? '';
  const section = sections[page];
  const name = appName.trim() || 'Open Fieldwork';
  return `${section ?? 'Page not found'} · ${name}`;
}
