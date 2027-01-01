// The topics of Settings: their addresses, their order and the words that find them. Pure and unit-tested.

export type SettingsSection = {
  /** The last part of the address: /settings/<key>. Team keeps its own address, /team. */
  key: string;
  name: string;
  description: string;
  /** Other words people look for. */
  words: string;
};

export const settingsGroups: { name: string; sections: SettingsSection[] }[] = [
  {
    name: 'Your company',
    sections: [
      {
        key: 'company',
        name: 'Company details',
        description: 'Name, contact details, address and tax registration',
        words: 'profile phone email website private address gst vat ein number business name',
      },
      {
        key: 'region',
        name: 'Region and hours',
        description: 'Country, currency, time zone, formats and business hours',
        words: 'date format time format week start monday sunday opening hours closed timezone money dollar euro',
      },
      {
        key: 'branding',
        name: 'Branding',
        description: 'Logo, colors and the look of your PDFs',
        words: 'color header footer layout envelope style image',
      },
      {
        key: 'team',
        name: 'Team',
        description: 'People, roles and permissions',
        words: 'users staff members employees access invite role permission password labor cost',
      },
    ],
  },
  {
    name: 'Requests and work',
    sections: [
      {
        key: 'requests',
        name: 'Requests and bookings',
        description: 'Request forms for your website and online booking',
        words: 'form link qr code availability book visit service area website public',
      },
      {
        key: 'custom-fields',
        name: 'Custom fields',
        description: 'Your own fields on clients, properties and work',
        words: 'extra field additional data',
      },
      {
        key: 'chemicals',
        name: 'Chemical tracking',
        description: 'Record treatments and the chemicals used',
        words: 'pesticide fertilizer treatment epa',
      },
    ],
  },
  {
    name: 'Quotes, invoices and payments',
    sections: [
      {
        key: 'documents',
        name: 'Client documents',
        description: 'What quotes, invoices and job PDFs show',
        words: 'pdf disclaimer contract deposit language signature stub client view quantities prices',
      },
      {
        key: 'payment-terms',
        name: 'Terms and statements',
        description: 'When invoices are due, and client statements',
        words: 'payment terms due date net 30 residential commercial billing history',
      },
      {
        key: 'taxes',
        name: 'Taxes',
        description: 'Tax rates, tax groups and the default tax',
        words: 'sales tax vat gst rate percent group default',
      },
      {
        key: 'online-payments',
        name: 'Online payments',
        description: 'Let clients pay by card or bank',
        words: 'stripe card bank deposit partial gateway checkout',
      },
    ],
  },
  {
    name: 'Clients and messages',
    sections: [
      {
        key: 'client-hub',
        name: 'Client hub',
        description: 'What clients see and do when they sign in',
        words: 'portal sign-in page login website link',
      },
      {
        key: 'legal',
        name: 'Legal documents',
        description: 'Terms and privacy texts that clients accept',
        words: 'terms conditions privacy policy publish version',
      },
      {
        key: 'email',
        name: 'Email replies and delivery',
        description: 'Who gets replies and notices, and failed addresses',
        words: 'reply-to notifications bounced spam blocked delivery problems',
      },
      {
        key: 'email-templates',
        name: 'Email templates',
        description: 'The subject and text of each client email',
        words: 'message wording subject quote invoice email text',
      },
      {
        key: 'reminders',
        name: 'Quote and invoice reminders',
        description: 'Follow up on open quotes and unpaid invoices',
        words: 'follow-up payment reminder overdue chase automatic',
      },
      {
        key: 'appointment-reminders',
        name: 'Appointment reminders',
        description: 'Tell clients about visits and assessments',
        words: 'visit reminder assessment schedule email sms',
      },
      {
        key: 'follow-ups',
        name: 'Job follow-ups',
        description: 'Thank clients after the work, with a survey',
        words: 'survey feedback rating question closed job',
      },
      {
        key: 'automations',
        name: 'Automations',
        description: 'Steps that run by themselves when something happens',
        words: 'rule trigger workflow automatic',
      },
    ],
  },
];

/** Settings that stay on the page of the work they belong to. The search finds them too. */
export const settingsElsewhere: (Omit<SettingsSection, 'key'> & { href: string })[] = [
  {
    href: '/time',
    name: 'Timesheet settings',
    description: 'On the Time tracking page',
    words: 'time tracking hours approval timer gps location',
  },
  {
    href: '/expenses',
    name: 'Expense codes',
    description: 'On the Expenses page',
    words: 'accounting code category payroll reimburse',
  },
  {
    href: '/invoicing',
    name: 'Default assignee for invoicing',
    description: 'On the To invoice page',
    words: 'reminder assign invoice',
  },
  {
    href: '/products',
    name: 'Products & services',
    description: 'In the main menu',
    words: 'price list catalog items services cost markup',
  },
  {
    href: '/checklists',
    name: 'Checklists & forms',
    description: 'In the main menu',
    words: 'job form template inspection',
  },
];

export const settingsAddress = (key: string) => (key === 'team' ? '/team' : `/settings/${key}`);
export const settingsSection = (key: string | undefined): SettingsSection | undefined =>
  settingsGroups.flatMap((group) => group.sections).find((section) => section.key === key);

/** Whether every typed word begins a word of the topic. */
const matches = (topic: { name: string; description: string; words: string }, search: string) => {
  const words = `${topic.name} ${topic.description} ${topic.words}`.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return search
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((part) => words.some((word) => word.startsWith(part)));
};
/** The topics that answer a search, in their groups; everything while nothing is typed. */
export function findSettings(search: string) {
  const typed = search.trim();
  return {
    groups: settingsGroups
      .map((group) => ({ ...group, sections: group.sections.filter((section) => matches(section, typed)) }))
      .filter((group) => group.sections.length),
    elsewhere: typed ? settingsElsewhere.filter((item) => matches(item, typed)) : [],
  };
}
