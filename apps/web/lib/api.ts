import type { BusinessHours } from './company-settings';
import type { InvoiceSourceJob } from './batch-invoicing-types';
import type { Deposit, InvoiceDepositApplication } from './deposit-presentation';
import type { QuoteVersionSummary } from './quote-approval';
import type { ProgressSummary, QuoteSchedule } from './payment-schedule';
import type { EmailRow, EmailType, PhoneRow, PhoneType } from './contact-methods';
import type { StoredRecurrence } from './recurrence';
export class ApiError extends Error {
  /** body: the refusal as the API sent it, e.g. an expired portal link with its sign-in page key. */
  constructor(
    message: string,
    public status: number,
    public body?: unknown,
  ) {
    super(message);
  }
}
/** The request got no answer at all. */
export class ConnectionError extends Error {
  constructor() {
    super('The server could not be reached. Check your connection and try again.');
  }
}
/** Whether a request failed because of the connection or a server that is restarting, not because of what it asked. */
export const outOfReach = (error: unknown) =>
  error instanceof ConnectionError || (error instanceof ApiError && [502, 503, 504].includes(error.status));

const unreachable = () => {
  throw new ConnectionError();
};
/** `fetch` that says in plain words when the server cannot be reached; browsers only give technical texts. */
export const reachServer = (url: string, options?: RequestInit) => fetch(url, options).catch(unreachable);

async function apiResponse<T>(path: string, options?: RequestInit): Promise<{ data: T; totalCount: number | null }> {
  const response = await fetch(`/api/v1/${path.replace(/^\//, '')}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  }).catch(unreachable);
  const body = (await response.json().catch(() => null)) as {
    message?: string | string[];
    errors?: { fieldErrors?: Record<string, string[]>; formErrors?: string[] };
  } | null;
  if (response.status === 401 && sessionListener && !sessionPaths.test(path)) {
    const saving = !!options?.method && options.method !== 'GET';
    sessionListener(saving);
    throw new ApiError(`Your session has ended. Sign in again${saving ? ', then save once more' : ''}.`, 401, body);
  }
  if (!response.ok) {
    const message = Array.isArray(body?.message) ? body.message.join('. ') : body?.message;
    const fields = body?.errors?.fieldErrors;
    const detail = fields
      ? Object.entries(fields)
          .map(([field, errors]) => `${field}: ${errors.join(', ')}`)
          .join('. ')
      : '';
    throw new ApiError(
      detail ||
        body?.errors?.formErrors?.join('. ') ||
        message ||
        `Request failed (${response.status}). Please try again.`,
      response.status,
      body,
    );
  }
  const count = response.headers.get('X-Total-Count');
  return { data: body as T, totalCount: count === null ? null : Number(count) };
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  return (await apiResponse<T>(path, options)).data;
}
export async function apiCollection<T>(path: string): Promise<{ items: T[]; total: number }> {
  const result = await apiResponse<T[]>(path);
  return { items: result.data, total: result.totalCount ?? result.data.length };
}
/** Every row of a paged list: its first page, then the pages after it. */
export async function apiAll<T>(path: string): Promise<T[]> {
  const { items, total } = await apiCollection<T>(path);
  while (items.length < total) {
    const next = await api<T[]>(`${path}${path.includes('?') ? '&' : '?'}offset=${items.length}`);
    if (!next.length) break;
    items.push(...next);
  }
  return items;
}

export function save<T>(path: string, data?: unknown, method = 'POST'): Promise<T> {
  return api<T>(path, { method, body: data === undefined ? undefined : JSON.stringify(data) });
}

type SessionListener = (saving: boolean) => void;
let sessionListener: SessionListener | null = null;
/** Requests that are refused for a wrong password, or that start or end a session themselves. */
const sessionPaths = /^\/?auth\/(login|logout|me)\b/;
/**
 * Tells the listener when a request is refused because the session has ended, and whether it was to save something.
 * Only the signed-in workspace listens: elsewhere, a refusal has other reasons. Returns how to stop listening.
 */
export function onSessionEnded(listener: SessionListener) {
  sessionListener = listener;
  return () => {
    if (sessionListener === listener) sessionListener = null;
  };
}
/** Opens the same question for somebody who chooses to sign in again. */
export const askToSignIn = () => sessionListener?.(true);

import type { Permissions } from './permissions';
let activeCurrency = 'USD';
// Without Show pricing the API omits money values; they read as a dash rather than zero.
let pricingVisible = true;
export const setPricingVisible = (visible: boolean) => {
  pricingVisible = visible;
};
export const setCurrency = (currency?: string) => {
  activeCurrency = currency || 'USD';
};
let activeTimeZone = 'UTC';
export const setTimeZone = (timeZone?: string) => {
  activeTimeZone = timeZone || 'UTC';
};
export const getTimeZone = () => activeTimeZone;
/** The company's clock (12- or 24-hour), for the schedule's hour labels. */
export const getHourCycle = () => activeHourCycle;
// The company's date order and clock; undefined keeps the browser's own.
let activeLocale: string | undefined;
let activeHourCycle: 'h12' | 'h23' | undefined;
let activeNumericDates = false;
export const setRegionalFormat = (format: { locale?: string; hourCycle?: 'h12' | 'h23'; numericDates?: boolean }) => {
  activeLocale = format.locale;
  activeHourCycle = format.hourCycle;
  activeNumericDates = !!format.numericDates;
};
export const localDateInput = (value: Date) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
export function companyDateKey(value: string | Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: activeTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  return `${parts.find((part) => part.type === 'year')!.value}-${parts.find((part) => part.type === 'month')!.value}-${parts.find((part) => part.type === 'day')!.value}`;
}
/** A date field's value for a stored due date, and what it stores for a chosen day: noon in the company's time zone. */
export const dueDateInput = (dueAt?: string | null) => (dueAt ? companyDateKey(dueAt) : '');
export const dueDateToIso = (day: string) => (day ? localInputToIso(`${day}T12:00:00`) : null);
export function companyDateTimeInput(value: string | Date) {
  const fields = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: activeTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(value))
      .map((part) => [part.type, part.value]),
  );
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}
export function localInputToIso(value: string) {
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!parts) throw new Error('Enter a valid local date and time.');
  const values = parts.slice(1).map((part) => Number(part || 0));
  const target = Date.UTC(values[0], values[1] - 1, values[2], values[3], values[4], values[5]);
  const targetDate = new Date(target);
  if (
    targetDate.getUTCFullYear() !== values[0] ||
    targetDate.getUTCMonth() !== values[1] - 1 ||
    targetDate.getUTCDate() !== values[2] ||
    targetDate.getUTCHours() !== values[3] ||
    targetDate.getUTCMinutes() !== values[4] ||
    targetDate.getUTCSeconds() !== values[5]
  )
    throw new Error('Enter a valid local date and time.');
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: activeTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const represented = (timestamp: number) => {
    const fields = Object.fromEntries(formatter.formatToParts(timestamp).map((part) => [part.type, part.value]));
    return Date.UTC(+fields.year, +fields.month - 1, +fields.day, +fields.hour, +fields.minute, +fields.second);
  };
  const offsets = new Set(
    [-36, -24, -12, 0, 12, 24, 36].map((hours) => {
      const timestamp = target + hours * 3600000;
      return represented(timestamp) - timestamp;
    }),
  );
  const matches = [...offsets]
    .map((offset) => target - offset)
    .filter((candidate) => represented(candidate) === target);
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? 'This local time occurs twice because of daylight saving time. Choose an unambiguous time.'
        : 'This local time does not exist because of daylight saving time. Choose another time.',
    );
  return new Date(matches[0]).toISOString();
}
/** The first instant of a company day, as the API counts it. Daylight saving time can skip midnight or repeat it. */
export function dayStartIso(day: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: activeTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const dayAt = (instant: number) => {
    const fields = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
    return `${fields.year}-${fields.month}-${fields.day}`;
  };
  const utc = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(utc)) throw new Error('Enter a valid date.');
  let low = utc - 36 * 3600000,
    high = utc + 36 * 3600000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (dayAt(middle) < day) low = middle + 1;
    else high = middle;
  }
  return new Date(low).toISOString();
}
/** The greeting for the time of day at the company. */
export function greeting(now = new Date()) {
  const hour = Number(companyDateTimeInput(now).slice(11, 13));
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}
/** An amount as the start value of a field: "180", but "194.40" and never "194.4". */
export const amountField = (cents: number) => (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100));
export const money = (cents: number | undefined | null, currency = activeCurrency) =>
  !pricingVisible && (cents === undefined || cents === null || Number.isNaN(cents))
    ? '—'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(
        (cents || 0) / 100,
      );
// A full date (no options) follows the company's numeric format when it has one.
const dateText = (value: string, timeZone: string, options?: Intl.DateTimeFormatOptions) =>
  new Date(value).toLocaleDateString(activeLocale, {
    ...(options ||
      (activeNumericDates
        ? { year: 'numeric', month: '2-digit', day: '2-digit' }
        : { month: 'short', day: 'numeric', year: 'numeric' })),
    timeZone,
  });
export const date = (value?: string | null, options?: Intl.DateTimeFormatOptions) =>
  value ? dateText(value, activeTimeZone, options) : '—';
/** A date without a time ("2026-10-15"): the same day in every time zone. */
export const calendarDate = (day: string, options?: Intl.DateTimeFormatOptions) =>
  dateText(`${day}T00:00:00Z`, 'UTC', options);
/** A visit's clock time, "Anytime" for a date without a time, or "Unscheduled". */
export const visitTime = (visit: { startAt?: string | null; anytime?: boolean }) =>
  !visit.startAt ? 'Unscheduled' : visit.anytime ? 'Anytime' : time(visit.startAt);
export const visitTimeRange = (visit: { startAt?: string | null; endAt?: string | null; anytime?: boolean }) =>
  !visit.startAt ? 'Schedule later' : visit.anytime ? 'Anytime' : `${time(visit.startAt)} – ${time(visit.endAt)}`;
export const time = (value?: string | null) =>
  value
    ? new Date(value).toLocaleTimeString(activeLocale, {
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: activeHourCycle,
        timeZone: activeTimeZone,
      })
    : 'Unscheduled';
export const humanize = (value?: string) =>
  (value || 'Draft')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase());
export const initials = (name?: string) =>
  (name || '?')
    .split(' ')
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();

export type User = {
  id: string;
  name: string;
  email: string;
  role: string;
  /** On the team list only. */ mfaEnabled?: boolean;
  /** How email leaves this Open Fieldwork installation (the session only). */ mailDelivery?:
    'LOCAL_MAILPIT' | 'SMTP_RELAY' | 'DISABLED';
  company?: {
    name: string;
    currency: string;
    timeZone: string;
    taxBps: number;
    dateFormat?: 'MDY' | 'DMY' | 'MDY_NUMERIC' | 'DMY_NUMERIC' | 'YMD' | null;
    timeFormat?: '12' | '24' | null;
    /** Business hours light the schedule's time grid. */ businessHours?: BusinessHours | null;
    /** The Chemicals page shows while chemical tracking is on. */ chemicalTrackingEnabled?: boolean;
  };
  active?: boolean;
  hourlyCostCents?: number;
  /** Effective office permissions (signed-in user) and preset name (team list). */ permissions?: Permissions | null;
  permissionPreset?: string | null;
};
export type Property = {
  updatedAt?: string;
  /** Custom tax; null follows the company default. */ taxId?: string | null;
  id: string;
  address?: string;
  line1?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  name?: string;
  clientId?: string;
  client?: Client;
  accessNotes?: string;
  contacts?: Contact[];
  requests?: Work[];
  quotes?: Work[];
  jobs?: Work[];
  invoices?: Work[];
  visits?: Visit[];
  assessments?: Assessment[];
  /** Each product or service with the price it last had at this property; null without Show pricing. */
  recentPricing?:
    | {
        name: string;
        unitPriceCents: number;
        quantity: number;
        at: string;
        source: { kind: 'QUOTE' | 'JOB' | 'INVOICE'; id: string; number: number };
      }[]
    | null;
  /** MANUAL, GEOCODED (from the maps provider, kept 30 days) or NOT_FOUND. */
  latitude?: number | null;
  longitude?: number | null;
  locationSource?: 'MANUAL' | 'GEOCODED' | 'NOT_FOUND' | null;
  locatedAt?: string | null;
  locationPlaceId?: string | null;
};
export type Client = {
  updatedAt?: string;
  quoteFollowupsEnabled?: boolean;
  invoiceRemindersEnabled?: boolean;
  appointmentRemindersEnabled?: boolean;
  jobFollowUpsEnabled?: boolean;
  id: string;
  name: string;
  email?: string;
  phone?: string;
  /** Name parts; name is the name they make. */ title?: 'MR' | 'MS' | 'MRS' | 'MISS' | 'DR' | null;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  companyNamePrimary?: boolean;
  /** The first phone and email's types and the other phones and emails. */ phoneType?: PhoneType;
  phoneReceivesMessages?: boolean;
  emailType?: EmailType;
  otherPhones?: PhoneRow[];
  otherEmails?: EmailRow[];
  /** Its own payment term key (null: the company default). */ paymentTermKey?: string | null;
  notes?: string;
  createdAt?: string;
  properties?: Property[];
  archived?: boolean;
  billingAddress?: string;
  contacts?: Contact[];
  tags?: Classification[];
  leadSourceId?: string | null;
  /** A lead until a job, a sent invoice or an approved quote. */ lead?: boolean;
  lastActivityAt?: string;
  lifetimeValueCents?: number;
  leadSource?: Classification | null;
  requests?: Work[];
  quotes?: Work[];
  jobs?: Work[];
  invoices?: Work[];
};
export type LineItem = {
  id?: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  unitCostCents?: number;
  totalCents?: number;
  taxable?: boolean;
  serviceDate?: string;
  /** Quote items only. */ optional?: boolean;
  selected?: boolean;
  /** On a progress invoice, the share due on this invoice (totalCents is the item total). */ dueCents?: number | null;
  /** A quote item's image, read-only on jobs. */ imageId?: string | null;
};
export type Work = {
  updatedAt?: string;
  /** Quote salesperson (carried to jobs and invoices), client message, disclaimer and client view. */ salespersonId?:
    string | null;
  salesperson?: { id: string; name: string } | null;
  clientMessage?: string | null;
  disclaimer?: string | null;
  showQuantities?: boolean;
  showUnitPrices?: boolean;
  showLineTotals?: boolean;
  showTotals?: boolean;
  /** A quote signature line; an invoice late stamp and account balance. */ showSignatureLine?: boolean;
  showLateStamp?: boolean;
  showAccountBalance?: boolean;
  clientView?: { showQuantities: boolean; showUnitPrices: boolean; showLineTotals: boolean; showTotals: boolean };
  /** The client's latest portal change request. */ changeRequest?: string | null;
  changesRequestedAt?: string | null;
  pricingMode?: 'DOCUMENT' | 'SOURCE_SUM' | 'PROGRESS';
  /** The client may pay part of this invoice online. */ allowPartialOnline?: boolean;
  /** The job a progress invoice bills. */ jobId?: string | null;
  /** Installments and how many are left to invoice. */ paymentSchedule?: {
    installments: number;
    remaining: number;
  } | null;
  /** Its place in the job's payment schedule. */ progress?: ProgressSummary;
  /** The deposit is the payment schedule's first installment. */ scheduleDeposit?: boolean;
  /** Its payment schedule. */ quoteSchedule?: QuoteSchedule | null;
  sourceJobs?: InvoiceSourceJob[];
  capabilities?: {
    canEditAmounts: boolean;
    canCloseAsBadDebt?: boolean;
    canReopen?: boolean;
    canVoid?: boolean;
    canApplyDeposit?: boolean;
    /** A draft never sent. */ canDelete?: boolean;
  };
  /** Quotes: required deposit; invoices: applied deposits, part of paidCents. */ /** Quotes: accepted versions; an edited approved quote keeps its status without a standing acceptance. */ versions?: QuoteVersionSummary[];
  acceptance?: QuoteVersionSummary | null;
  acceptanceRemoved?: boolean;
  depositKind?: 'NONE' | 'FIXED' | 'PERCENT';
  depositValue?: number;
  depositCents?: number;
  deposits?: Deposit[];
  depositApplications?: InvoiceDepositApplication[];
  voidedAt?: string | null;
  voidReason?: 'DUPLICATE' | 'CREATED_IN_ERROR' | 'CLIENT_REQUEST' | null;
  badDebtAt?: string | null;
  badDebtCents?: number | null;
  badDebtReason?: string | null;
  invoicing?: { requiresInvoicing: boolean; openCount: number; dueCount: number; nextDueDate: string | null };
  id: string;
  number?: number | string;
  title: string;
  status: string;
  clientId: string;
  client?: Client;
  propertyId?: string;
  property?: Property;
  description?: string;
  notes?: string;
  lineItems?: LineItem[];
  subtotalCents?: number;
  taxBps?: number;
  taxCents?: number;
  discountCents?: number;
  /** Percentage discount in basis points. */ discountBps?: number | null;
  /** Named tax snapshot. */ taxName?: string | null;
  taxComponents?: { name: string; rateBps: number }[] | null;
  /** The status a request or job shows (Unscheduled, Today, Upcoming, Overdue/Late, Action required …). */ displayStatus?: string;
  /** Jobs list flag for a due invoicing reminder. */ requiresInvoicing?: boolean;
  /** Conversion links (a converted quote's job, a job's source quote). */ job?: { id: string; number: number } | null;
  quote?: { id: string; number: number; title: string } | null;
  totalCents?: number;
  paidCents?: number;
  createdAt?: string;
  dueAt?: string | null;
  /** The payment term that set the due date when the invoice was sent. */ paymentTermName?: string | null;
  approvedAt?: string;
  requestedAt?: string;
  /** Booked online; a held booking awaits approval. */ bookedAt?: string | null;
  approvalPending?: boolean;
  lostReason?: string | null;
  assessment?: Assessment | null;
  visits?: Visit[];
  payments?: Payment[];
  recurrenceRule?: string;
  recurringRule?: string;
  /** The repeating schedule (a series from 2026-10-18 on, or an older weekly, two-weekly or monthly count). */ recurrence?: StoredRecurrence | null;
  invoice?: { id: string };
  invoices?: Work[];
  billingBasis?: 'MANUAL' | 'PER_VISIT' | 'FIXED_PERIOD' | null;
  periodStart?: string;
  periodEnd?: string;
  checklistItems?: { id: string; label: string; required: boolean; completed: boolean }[];
};
export type Visit = {
  id: string;
  title?: string;
  jobId: string;
  job?: Work;
  /** null for an unscheduled visit; an anytime visit spans its local day. */ startAt: string | null;
  endAt: string | null;
  anytime?: boolean;
  completedAt?: string | null;
  createdAt?: string;
  completedById?: string | null;
  completedBy?: { id: string; name: string } | null;
  status: string;
  assignedUserIds?: string[];
  assignments?: { user: User; userId: string }[];
  notes?: string;
  /** Confirmed by the client in the portal. */ clientConfirmedAt?: string | null;
  /** Place in the company's manual order of unscheduled visits. */ queuePosition?: number | null;
  /** Minutes before a timed start, or null. */ teamReminderMinutes?: number | null;
};
export type Product = {
  id: string;
  name: string;
  description?: string;
  type?: string;
  unitPriceCents: number;
  unitCostCents?: number;
  active?: boolean;
  taxable?: boolean;
  /** The image new quote items take. */ imageId?: string | null;
  /** Online booking defaults. */ bookable?: boolean;
  bookingMinutes?: number | null;
  allowQuantity?: boolean;
  minQuantity?: number;
  maxQuantity?: number;
};
/** Timed, anytime (a date without a time) or unscheduled (no date, "Schedule later"); optional team instructions. */
export type Assessment = {
  id: string;
  requestId?: string;
  startAt: string | null;
  endAt: string | null;
  anytime?: boolean;
  instructions?: string | null;
  createdAt?: string;
  status: string;
  /** When the client confirmed this time in the client hub. */ clientConfirmedAt?: string | null;
  /** Minutes before a timed start, or null. */ teamReminderMinutes?: number | null;
  request?: Work;
  assignments?: { userId: string; user: User }[];
};
export type Payment = {
  id: string;
  amountCents: number;
  method: string;
  reference?: string;
  createdAt: string;
  /** Paid online in the client hub, and through the test gateway */ paidOnline?: boolean;
  testPayment?: boolean;
  refundedCents?: number;
  refundableCents?: number;
  refundStatus?: 'REFUNDED' | 'PARTIALLY_REFUNDED' | null;
  refunds?: {
    id: string;
    amountCents: number;
    method: string;
    reference?: string | null;
    note?: string | null;
    refundedAt: string;
  }[];
};
export type Company = {
  /** The client hub sign-in page address for the website (settings only). */ clientHubSignInUrl?: string;
  /** The country that sets the currency; Australian companies with a tax ID say "Tax Invoice". */ country?:
    string | null;
  taxInvoice?: boolean;
  /** Client hub settings. */ portalQuotesInvoicesMenu?: boolean;
  portalRequireSignature?: boolean;
  portalChangeRequests?: boolean;
  portalAppointmentTimes?: boolean;
  /** Client hub wording and deposit language. */ quoteAsEstimate?: boolean;
  quoteDepositText?: string | null;
  id?: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  currency?: string;
  timeZone?: string;
  taxBps?: number;
  defaultTaxBps?: number;
  /** Receives quote approvals and change requests; null = administrators. */ quoteReplyUserId?: string | null;
  /** Default contract/disclaimer for new quotes. */ quoteDisclaimer?: string | null;
  /** Default named tax. */ defaultTaxId?: string | null;
  website?: string | null;
  keepAddressPrivate?: boolean;
  businessHours?: BusinessHours | null;
  showBusinessHours?: boolean;
  taxRegistrationName?: string | null;
  taxRegistrationNumber?: string | null;
  dateFormat?: 'MDY' | 'DMY' | 'MDY_NUMERIC' | 'DMY_NUMERIC' | 'YMD' | null;
  timeFormat?: '12' | '24' | null;
  brandColor?: string | null;
  accentColor?: string | null;
  documentHeaderColor?: string | null;
  logoSize?: 'SMALL' | 'MEDIUM' | 'LARGE';
  pdfShowCompanyPhone?: boolean;
  pdfShowCompanyEmail?: boolean;
  pdfShowWebsite?: boolean;
  pdfShowClientPhone?: boolean;
  /** Style and Invoices */ documentHeaderLayout?: 'BASIC' | 'COMPACT' | 'ENVELOPE_SINGLE' | 'ENVELOPE_DUAL';
  documentHeaderStyle?: 'CLEAN' | 'MODERN';
  documentFooterSize?: 'SMALL' | 'MEDIUM' | 'LARGE';
  pdfShowClientCustomFields?: boolean;
  invoicePaymentStub?: boolean;
  logo?: { id: string; fileName: string; width: number | null; height: number | null } | null;
  hasLogo?: boolean;
};
export type Audit = {
  id: string;
  action: string;
  entityType?: string;
  entityId?: string;
  user?: User;
  actor?: User;
  createdAt: string;
  metadata?: unknown;
};

export type Classification = { id: string; name: string; active: boolean };
export type Contact = {
  quoteFollowupsEnabled?: boolean;
  invoiceRemindersEnabled?: boolean;
  appointmentRemindersEnabled?: boolean;
  jobFollowUpsEnabled?: boolean;
  id: string;
  name: string;
  role?: string;
  email?: string;
  phone?: string;
  isBillingContact: boolean;
  active: boolean;
  propertyIds?: string[];
};
