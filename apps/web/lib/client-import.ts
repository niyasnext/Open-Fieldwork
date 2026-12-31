// Reading the spreadsheet in the browser and suggesting a column mapping. Pure helpers;
// the API validates every row, groups repeated clients and creates the records.
export type ImportTarget =
  | 'ignore'
  | 'name'
  | 'firstName'
  | 'lastName'
  | 'companyName'
  | 'isCompany'
  | 'title'
  | 'email'
  | 'mainPhone'
  | 'mobilePhone'
  | 'homePhone'
  | 'workPhone'
  | 'faxPhone'
  | 'otherPhone'
  | 'street'
  | 'city'
  | 'state'
  | 'postalCode'
  | 'country'
  | 'propertyName'
  | 'accessNotes'
  | 'billingStreet'
  | 'billingCity'
  | 'billingState'
  | 'billingPostalCode'
  | 'billingCountry'
  | 'notes'
  | 'tags'
  | 'leadSource'
  | 'archived'
  | 'quoteFollowups'
  | 'invoiceFollowups'
  | 'appointmentReminders'
  | 'jobFollowUps'
  | 'accountBalance'
  | 'customField';
export type ImportIssue = { column: string | null; message: string };
export type ImportItem = {
  line: number;
  status: 'NEW_CLIENT' | 'SAME_CLIENT' | 'EXISTING_CLIENT' | 'INVALID';
  property: 'NEW' | 'DUPLICATE' | 'NONE';
  errors: ImportIssue[];
  warnings: string[];
  name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
};
export type ImportSummary = {
  rows: number;
  valid: number;
  invalid: number;
  newClients: number;
  existingClients: number;
  newProperties: number;
  duplicateProperties: number;
  newTags: string[];
  newCustomFields: string[];
  openingBalances?: number;
  openingBalanceCents?: number;
};
export type ImportPreview = {
  summary: ImportSummary;
  columnErrors: ImportIssue[];
  items: ImportItem[];
  previewToken: string;
};
export type ImportResult = {
  rows: number;
  importedRows: number;
  skippedRows: number;
  clients: number;
  existingClients: number;
  properties: number;
  duplicateProperties: number;
  tags: number;
  customFields: number;
  openingBalances?: number;
  openingBalanceCents?: number;
};
export type Spreadsheet = { headers: string[]; rows: string[][] };

export const maxImportBytes = 2.5 * 1024 * 1024,
  maxImportRows = 5000,
  maxImportColumns = 100;

/** Field choices, grouped as the mapping select shows them. */
export const targetGroups: { label: string; targets: [ImportTarget, string][] }[] = [
  {
    label: 'Client',
    targets: [
      ['name', 'Full name'],
      ['firstName', 'First name'],
      ['lastName', 'Last name'],
      ['companyName', 'Company name'],
      ['isCompany', 'Is company? (TRUE/FALSE)'],
      ['title', 'Title (Mr., Ms., Mrs., Miss., Dr.)'],
      ['email', 'Email'],
      ['notes', 'Notes'],
      ['tags', 'Tags'],
      ['leadSource', 'Lead source'],
      ['archived', 'Archived (TRUE/FALSE)'],
    ],
  },
  {
    label: 'Phone',
    targets: [
      ['mainPhone', 'Main phone'],
      ['mobilePhone', 'Mobile phone'],
      ['homePhone', 'Home phone'],
      ['workPhone', 'Work phone'],
      ['faxPhone', 'Fax'],
      ['otherPhone', 'Other phone'],
    ],
  },
  {
    label: 'Service property',
    targets: [
      ['street', 'Street'],
      ['city', 'City'],
      ['state', 'State or province'],
      ['postalCode', 'Postal or ZIP code'],
      ['country', 'Country'],
      ['propertyName', 'Property name'],
      ['accessNotes', 'Access notes'],
    ],
  },
  {
    label: 'Billing address',
    targets: [
      ['billingStreet', 'Billing street'],
      ['billingCity', 'Billing city'],
      ['billingState', 'Billing state or province'],
      ['billingPostalCode', 'Billing postal or ZIP code'],
      ['billingCountry', 'Billing country'],
    ],
  },
  {
    label: 'Communication (TRUE/FALSE)',
    targets: [
      ['quoteFollowups', 'Quote follow-ups'],
      ['invoiceFollowups', 'Invoice reminders'],
      ['appointmentReminders', 'Visit and assessment reminders'],
      ['jobFollowUps', 'Job follow-ups'],
    ],
  },
  // A new client's initial balance.
  { label: 'Billing', targets: [['accountBalance', 'Account balance (opening balance)']] },
];
export const targetLabel = (target: ImportTarget) =>
  target === 'ignore'
    ? 'Ignore this column'
    : target === 'customField'
      ? 'Add as a client text field'
      : (targetGroups.flatMap((group) => group.targets).find(([key]) => key === target)?.[1] ?? target);

const heading = (value: string) =>
  value.trim().toLowerCase().replace(/[?.:]/g, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
const synonyms: Record<string, ImportTarget> = {
  name: 'name',
  'full name': 'name',
  'client name': 'name',
  'display name': 'name',
  'first name': 'firstName',
  'given name': 'firstName',
  first: 'firstName',
  'last name': 'lastName',
  'family name': 'lastName',
  surname: 'lastName',
  last: 'lastName',
  'company name': 'companyName',
  company: 'companyName',
  'organization name': 'companyName',
  organization: 'companyName',
  organisation: 'companyName',
  org: 'companyName',
  'is company': 'isCompany',
  title: 'title',
  salutation: 'title',
  email: 'email',
  'e mail': 'email',
  'email address': 'email',
  emails: 'email',
  'main phone': 'mainPhone',
  phone: 'mainPhone',
  'phone number': 'mainPhone',
  telephone: 'mainPhone',
  'mobile phone': 'mobilePhone',
  mobile: 'mobilePhone',
  cell: 'mobilePhone',
  'cell phone': 'mobilePhone',
  'home phone': 'homePhone',
  'work phone': 'workPhone',
  'other phone': 'otherPhone',
  'fax phone': 'faxPhone',
  fax: 'faxPhone',
  'fax number': 'faxPhone',
  street: 'street',
  'street address': 'street',
  'service street': 'street',
  'property street': 'street',
  city: 'city',
  town: 'city',
  state: 'state',
  province: 'state',
  'province or state': 'state',
  region: 'state',
  'postal code': 'postalCode',
  'zip code': 'postalCode',
  zip: 'postalCode',
  postcode: 'postalCode',
  'postal code or zip code': 'postalCode',
  country: 'country',
  'property name': 'propertyName',
  property: 'propertyName',
  'access notes': 'accessNotes',
  'property notes': 'accessNotes',
  'billing street': 'billingStreet',
  'billing address': 'billingStreet',
  'billing city': 'billingCity',
  'billing state': 'billingState',
  'billing province': 'billingState',
  'billing province or billing state': 'billingState',
  'billing postal code': 'billingPostalCode',
  'billing zip': 'billingPostalCode',
  'billing zip code': 'billingPostalCode',
  'billing postal code or billing zip': 'billingPostalCode',
  'billing country': 'billingCountry',
  // What the client owed before Open Fieldwork.
  'account balance': 'accountBalance',
  balance: 'accountBalance',
  'opening balance': 'accountBalance',
  'initial balance': 'accountBalance',
  'balance owing': 'accountBalance',
  note: 'notes',
  notes: 'notes',
  tags: 'tags',
  tag: 'tags',
  'lead source': 'leadSource',
  source: 'leadSource',
  archived: 'archived',
  'receives automatic quote follow ups': 'quoteFollowups',
  'quote follow ups': 'quoteFollowups',
  'receives automatic invoice follow ups': 'invoiceFollowups',
  'invoice follow ups': 'invoiceFollowups',
  'invoice reminders': 'invoiceFollowups',
  'receives automatic visit reminders': 'appointmentReminders',
  'visit reminders': 'appointmentReminders',
  'visit and assessment reminders': 'appointmentReminders',
  'appointment reminders': 'appointmentReminders',
  // The client's "Job follow-ups" setting.
  'job follow-ups': 'jobFollowUps',
  'job follow ups': 'jobFollowUps',
  'receives automatic job follow ups': 'jobFollowUps',
  'job follow-up emails': 'jobFollowUps',
  'receives job follow-ups': 'jobFollowUps',
};
/** Headings Open Fieldwork recognises but does not import, with the reason shown beside them. */
const unsupported: Record<string, string> = {
  // The Created date column of a client export.
  'created date': 'Open Fieldwork records when each client is added.',
  'j id': 'Updating existing clients through an import is not supported.',
  'text message enabled phone number': 'Text messages are not sent from Open Fieldwork.',
};

/** The suggested field for each column; each field is used once. */
export function suggestMapping(headers: string[]) {
  const used = new Map<ImportTarget, number>();
  return headers.map((raw, index) => {
    const key = heading(raw);
    if (unsupported[key]) return { target: 'ignore' as ImportTarget, note: unsupported[key] };
    // "Street or anything beginning with Address".
    const target = synonyms[key] ?? (key.startsWith('address') ? 'street' : undefined);
    if (!target)
      return {
        target: 'ignore' as ImportTarget,
        note: raw.trim()
          ? 'Not matched. Choose a field, add it as a client text field, or ignore it.'
          : 'This column has no heading.',
      };
    if (used.has(target))
      return {
        target: 'ignore' as ImportTarget,
        note: `“${headers[used.get(target)!].trim()}” is already imported as ${targetLabel(target).toLowerCase()}.`,
      };
    used.set(target, index);
    return { target, note: null as string | null };
  });
}

/**
 * The text of a chosen file: UTF-8, or Windows-1252 when the bytes are not valid UTF-8, as Excel saves "CSV" on Windows.
 */
export function decodeText(bytes: ArrayBuffer | Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * The delimiter from the file type. A .csv file can also use semicolons (Excel, where the comma is the decimal sign) or
 * tabs, and a .txt file anything: the one that makes the most headings wins, and the first of them when two are equal.
 */
export function delimiterFor(fileName: string, text: string) {
  const name = fileName.toLowerCase();
  if (name.endsWith('.tsv') || name.endsWith('.tab')) return '\t';
  if (name.endsWith('.psv')) return '|';
  // The headings alone: 100 columns of at most 200 characters.
  const start = text.slice(0, 25_000);
  return (name.endsWith('.csv') ? [',', ';', '\t'] : ['\t', '|', ';', ','])
    .map((delimiter) => [delimiter, parseDelimited(start, delimiter)[0]?.length ?? 0] as const)
    .sort((a, b) => b[1] - a[1])[0][0];
}

/** RFC 4180 reading: quoted cells may hold delimiters, line breaks and doubled quotes. Blank rows are kept so row numbers match the spreadsheet. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      endRow();
    } else cell += char;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

/** The spreadsheet's heading row and data rows, or the reason it cannot be imported. */
export function readSpreadsheet(
  fileName: string,
  text: string,
  bytes: number,
): { sheet: Spreadsheet | null; problem: string | null } {
  if (bytes > maxImportBytes)
    return {
      sheet: null,
      problem: 'The file is larger than 2.5 MB. Split it into smaller files (about 5,000 rows each).',
    };
  const rows = parseDelimited(text, delimiterFor(fileName, text));
  const blank = (row: string[]) => row.every((value) => value.trim() === '');
  // The heading row is the first row; blank rows at the end are dropped, blank rows between clients are skipped by the API.
  while (rows.length && blank(rows[rows.length - 1])) rows.pop();
  if (!rows.length) return { sheet: null, problem: 'The file is empty.' };
  if (blank(rows[0])) return { sheet: null, problem: 'The first row must hold the column headings.' };
  const [headers, ...data] = rows;
  if (!data.some((row) => !blank(row))) return { sheet: null, problem: 'The file has a heading row but no clients.' };
  if (data.length > maxImportRows)
    return {
      sheet: null,
      problem: `The file has ${data.length.toLocaleString('en-US')} rows; import at most 5,000 at a time.`,
    };
  const width = Math.max(headers.length, ...data.map((row) => row.length));
  if (width > maxImportColumns) return { sheet: null, problem: 'The file has more than 100 columns.' };
  const pad = (row: string[]) => [...row, ...Array(width - row.length).fill('')];
  return { sheet: { headers: pad(headers).map((header) => header.trim()), rows: data.map(pad) }, problem: null };
}

export const readSpreadsheetFile = async (file: File) =>
  readSpreadsheet(file.name, decodeText(await file.arrayBuffer()), file.size);

/** Up to `count` non-empty values from a column, for the mapping preview. */
export const columnSamples = (sheet: Spreadsheet, index: number, count = 3) =>
  sheet.rows
    .map((row) => row[index]?.trim())
    .filter(Boolean)
    .slice(0, count) as string[];

export type ReviewFilter = 'all' | 'invalid' | 'warnings' | 'new' | 'same' | 'existing';
export const reviewFilters: [ReviewFilter, string][] = [
  ['all', 'All rows'],
  ['invalid', 'Invalid'],
  ['warnings', 'With notes'],
  ['new', 'New clients'],
  ['same', 'Extra properties'],
  ['existing', 'Already in Open Fieldwork'],
];
export function filterItems(items: ImportItem[], filter: ReviewFilter) {
  if (filter === 'invalid') return items.filter((item) => item.status === 'INVALID');
  if (filter === 'warnings') return items.filter((item) => item.warnings.length);
  if (filter === 'new') return items.filter((item) => item.status === 'NEW_CLIENT');
  if (filter === 'same') return items.filter((item) => item.status === 'SAME_CLIENT');
  if (filter === 'existing') return items.filter((item) => item.status === 'EXISTING_CLIENT');
  return items;
}
export const statusLabels: Record<ImportItem['status'], string> = {
  NEW_CLIENT: 'New client',
  SAME_CLIENT: 'Same client as an earlier row',
  EXISTING_CLIENT: 'Already in Open Fieldwork',
  INVALID: 'Invalid',
};
export const propertyLabels: Record<ImportItem['property'], string> = {
  NEW: 'New property',
  DUPLICATE: 'Property already listed',
  NONE: 'No property',
};

/** One sentence for the import button and the result. */
export function summaryLine(summary: Pick<ImportSummary, 'newClients' | 'existingClients' | 'newProperties'>) {
  const count = (value: number, one: string, many: string) =>
    `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
  return `${count(summary.newClients, 'new client', 'new clients')} and ${count(summary.newProperties, 'property', 'properties')}${summary.existingClients ? ` (${count(summary.existingClients, 'client is', 'clients are')} already in Open Fieldwork)` : ''}`;
}

/** A small sample file: one client with two properties (two rows) and a company. */
export const sampleCsv =
  [
    'First name,Last name,Company name,Email,Main phone,Street,City,State,Postal code,Billing street,Billing city,Billing postal code,Tags,Notes',
    'Meera,Sharma,,meera@example.invalid,555-0121,18 Garden Avenue,Chennai,TN,600001,18 Garden Avenue,Chennai,600001,VIP,Prefers mornings',
    'Meera,Sharma,,meera@example.invalid,555-0121,4 Lake Lane,Chennai,TN,600002,18 Garden Avenue,Chennai,600001,VIP,Prefers mornings',
    ',,Cedar Clinic,office@cedar.example.invalid,555-0122,40 West Road,Chennai,TN,600010,,,,Commercial,',
  ].join('\r\n') + '\r\n';
