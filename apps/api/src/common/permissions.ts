import { ForbiddenException, SetMetadata } from '@nestjs/common';
import { z } from 'zod';

// Granular office permissions. Administrators always have every permission and field users keep
// the fixed field-crew scope; only office users are customised. Settings can only narrow what the office role allows,
// so every stored combination is enforceable by the API.
// NONE is "Off": no list, record, report or nested view of the area. Clients are never off: their lowest
// level is NAME_ADDRESS: names and service addresses only.
export const recordLevels = ['NONE', 'VIEW', 'EDIT', 'DELETE'] as const;
export type RecordLevel = (typeof recordLevels)[number];
export const clientLevels = ['NAME_ADDRESS', 'VIEW', 'EDIT', 'DELETE'] as const;
export type ClientLevel = (typeof clientLevels)[number];
/** A stored area level; NAME_ADDRESS ranks with NONE, so no area check it meets ever passes. */
export type AreaLevel = RecordLevel | ClientLevel;
export const recordAreas = ['clients', 'requests', 'quotes', 'jobs', 'invoices'] as const;
export type RecordArea = (typeof recordAreas)[number];
export const switches = [
  'showPricing',
  'payments',
  'jobCosting',
  'reports',
  'clientCommunications',
  'filesAndMedia',
] as const;
export type Switch = (typeof switches)[number];

const level = z.enum(recordLevels);
const clientLevel = z.enum(clientLevels);
// DELETE_ALL adds deleting and cancelling work on the schedule.
export const scheduleLevels = ['VIEW_OWN', 'COMPLETE_OWN', 'EDIT_OWN', 'VIEW_ALL', 'EDIT_ALL', 'DELETE_ALL'] as const;
/** Time levels: start and stop their own timers (TIMERS); track and edit their own time; everyone's. */
export const timesheetLevels = ['TIMERS', 'OWN', 'ALL'] as const;
/** Off, their own, everyone's. */
export const expenseLevels = ['NONE', 'OWN', 'ALL'] as const;
const editsEveryonesSchedule = (level: string) => level === 'EDIT_ALL' || level === 'DELETE_ALL';
export type ScheduleLevel = (typeof scheduleLevels)[number];
/**
 * Notes levels: notes on jobs and visits only; all notes; view and edit all; view, edit and delete all. RECORDS
 * (migration 062) is the behaviour before notes levels: notes follow the record levels (read where the record can be
 * viewed, written and deleted where it can be edited). It keeps users who could edit some areas but not others where
 * they were.
 */
export const noteLevels = ['RECORDS', 'JOBS', 'VIEW_ALL', 'EDIT_ALL', 'DELETE_ALL'] as const;
export type NoteLevel = (typeof noteLevels)[number];
const noteScale: NoteLevel[] = ['JOBS', 'VIEW_ALL', 'EDIT_ALL', 'DELETE_ALL'];
export const notesAtLeast = (value: NoteLevel, wanted: NoteLevel) =>
  value !== 'RECORDS' && noteScale.indexOf(value) >= noteScale.indexOf(wanted);
/** "Show on menu" for each record area (presentation: the side navigation). */
export type Menu = Record<RecordArea, boolean>;
export const fullMenu = (): Menu => ({ clients: true, requests: true, quotes: true, jobs: true, invoices: true });
const menuSchema = z
  .object({
    clients: z.boolean(),
    requests: z.boolean(),
    quotes: z.boolean(),
    jobs: z.boolean(),
    invoices: z.boolean(),
  })
  .strict();
/**
 * Before notes levels, an office user read every note and wrote and deleted notes wherever they could edit the
 * record. The same, as a level (migrations 061 and 062): editing every area is DELETE_ALL; viewing only is VIEW_ALL;
 * anything in between follows the record levels.
 */
export const notesFromAreas = (p: Record<RecordArea, AreaLevel>): NoteLevel =>
  recordAreas.every((area) => atLeast(p[area], 'EDIT'))
    ? 'DELETE_ALL'
    : recordAreas.every((area) => !atLeast(p[area], 'EDIT'))
      ? 'VIEW_ALL'
      : 'RECORDS';
const storedSchema = z
  .object({
    clients: clientLevel,
    requests: level,
    quotes: level,
    jobs: level,
    invoices: level,
    // Schedule levels: their own (view; view and complete; edit), or everyone's (view; edit).
    schedule: z.enum(scheduleLevels),
    timesheets: z.enum(timesheetLevels),
    // Stored rows always have it (migration 064); a request that leaves it out keeps everyone's expenses, as before.
    expenses: z.enum(expenseLevels).default('ALL'),
    showPricing: z.boolean(),
    payments: z.boolean(),
    jobCosting: z.boolean(),
    reports: z.boolean(),
    clientCommunications: z.boolean(),
    // "Files and Media: On/off". Stored rows always have it (migration055); a request that leaves it out turns it off.
    filesAndMedia: z.boolean().default(false),
    // Stored rows always have both (migration 061). A request that leaves them out keeps what the record levels allowed before
    // notes levels existed, and every area on the menu.
    notes: z.enum(noteLevels).optional(),
    menu: menuSchema.optional(),
  })
  .strict();
export const permissionsSchema = storedSchema.transform(({ notes, menu, ...rest }) => ({
  ...rest,
  notes: notes ?? notesFromAreas(rest),
  // A fixed key order, so stored settings (PostgreSQL orders JSON keys its own way) compare equal to presets.
  menu: {
    clients: menu?.clients ?? true,
    requests: menu?.requests ?? true,
    quotes: menu?.quotes ?? true,
    jobs: menu?.jobs ?? true,
    invoices: menu?.invoices ?? true,
  },
}));
export type Permissions = z.output<typeof permissionsSchema>;

export const presets = {
  // Everything an office user can do; the default for office users and the effective set for administrators.
  MANAGER: {
    clients: 'DELETE',
    requests: 'DELETE',
    quotes: 'DELETE',
    jobs: 'DELETE',
    invoices: 'DELETE',
    schedule: 'DELETE_ALL',
    timesheets: 'ALL',
    expenses: 'ALL',
    showPricing: true,
    payments: true,
    jobCosting: true,
    reports: true,
    clientCommunications: true,
    filesAndMedia: true,
    notes: 'DELETE_ALL',
    menu: fullMenu(),
  },
  // Runs everyone's schedule and timesheets and sells and bills, without reports or job costing.
  CREW_LEAD: {
    clients: 'EDIT',
    requests: 'EDIT',
    quotes: 'EDIT',
    jobs: 'EDIT',
    invoices: 'EDIT',
    schedule: 'DELETE_ALL',
    timesheets: 'ALL',
    expenses: 'ALL',
    showPricing: true,
    payments: true,
    jobCosting: false,
    reports: false,
    clientCommunications: true,
    filesAndMedia: true,
    notes: 'DELETE_ALL',
    menu: fullMenu(),
  },
  // Senior field crew: their own schedule (including editing its dates and times) and own time, with prices, client,
  // quote, job and invoice editing and payments; no one else's schedule, timesheets, reports or client communications.
  SENIOR_FIELD: {
    clients: 'EDIT',
    requests: 'EDIT',
    quotes: 'EDIT',
    jobs: 'EDIT',
    invoices: 'EDIT',
    schedule: 'EDIT_OWN',
    timesheets: 'OWN',
    expenses: 'ALL',
    showPricing: true,
    payments: true,
    jobCosting: false,
    reports: false,
    clientCommunications: false,
    filesAndMedia: true,
    notes: 'DELETE_ALL',
    menu: fullMenu(),
  },
  // A read-only office seat for coordinators who look things up but change nothing.
  VIEWER: {
    clients: 'VIEW',
    requests: 'VIEW',
    quotes: 'VIEW',
    jobs: 'VIEW',
    invoices: 'VIEW',
    schedule: 'VIEW_ALL',
    timesheets: 'OWN',
    expenses: 'ALL',
    showPricing: true,
    payments: false,
    jobCosting: false,
    reports: false,
    clientCommunications: false,
    filesAndMedia: false,
    notes: 'VIEW_ALL',
    menu: fullMenu(),
  },
} as const satisfies Record<string, Permissions>;
export type Preset = keyof typeof presets;

const rank = (value: AreaLevel) => (value === 'NAME_ADDRESS' ? 0 : recordLevels.indexOf(value));
export const atLeast = (value: AreaLevel, wanted: RecordLevel) => rank(value) >= rank(wanted);

type Requirement = { key: keyof Permissions; label: string; met: (p: Permissions) => boolean };
const pricing: Requirement = { key: 'showPricing', label: 'Show pricing', met: (p) => p.showPricing };
/**
 * With client access at NAME_ADDRESS the user sees the client name and service address of their assigned visits and
 * nothing else of any client. The client list, requests, quotes, jobs, invoices and reports are off. There are no
 * prices, payments, files, client communications or confidential notes, and no unrelated clients, so everyone's
 * schedule, timesheets and expenses and every notes level above "jobs and visits" go too.
 */
const fullClient: Requirement = {
  key: 'clients',
  label: 'View full client and property info',
  met: (p) => p.clients !== 'NAME_ADDRESS',
};
const fullClientAreas = (['requests', 'quotes', 'jobs', 'invoices'] as const).map((area) => ({
  key: area as keyof Permissions,
  label: `Viewing ${area}`,
  active: (p: Permissions) => atLeast(p[area], 'VIEW'),
  off: () => ({ [area]: 'NONE' }) as Partial<Permissions>,
  requires: [fullClient],
}));
// Dependencies, plus "reports need pricing" (every Open Fieldwork report shows money).
export const dependencies: {
  key: keyof Permissions;
  label: string;
  active: (p: Permissions) => boolean;
  off: (p: Permissions) => Partial<Permissions>;
  requires: Requirement[];
}[] = [
  ...fullClientAreas,
  {
    key: 'menu',
    label: 'Show clients on the menu',
    active: (p) => p.menu.clients,
    off: (p) => ({ menu: { ...p.menu, clients: false } }),
    requires: [fullClient],
  },
  {
    key: 'showPricing',
    label: 'Show pricing',
    active: (p) => p.showPricing,
    off: () => ({ showPricing: false }),
    requires: [fullClient],
  },
  {
    key: 'clientCommunications',
    label: 'Client communications',
    active: (p) => p.clientCommunications,
    off: () => ({ clientCommunications: false }),
    requires: [fullClient],
  },
  {
    key: 'filesAndMedia',
    label: 'Files and media',
    active: (p) => p.filesAndMedia,
    off: () => ({ filesAndMedia: false }),
    requires: [fullClient],
  },
  {
    key: 'schedule',
    label: "Everyone's schedule",
    active: (p) => !p.schedule.endsWith('_OWN'),
    off: (p) => ({ schedule: p.schedule === 'VIEW_ALL' ? 'VIEW_OWN' : 'EDIT_OWN' }),
    requires: [fullClient],
  },
  {
    key: 'timesheets',
    label: "Everyone's timesheets",
    active: (p) => p.timesheets === 'ALL',
    off: () => ({ timesheets: 'OWN' }),
    requires: [fullClient],
  },
  {
    key: 'expenses',
    label: "Everyone's expenses",
    active: (p) => p.expenses === 'ALL',
    off: () => ({ expenses: 'OWN' }),
    requires: [fullClient],
  },
  {
    key: 'notes',
    label: 'Notes beyond jobs and visits',
    active: (p) => p.notes !== 'JOBS',
    off: () => ({ notes: 'JOBS' }),
    requires: [fullClient],
  },
  {
    key: 'quotes',
    label: 'Editing quotes',
    active: (p) => atLeast(p.quotes, 'EDIT'),
    off: () => ({ quotes: 'VIEW' }),
    requires: [pricing],
  },
  {
    key: 'invoices',
    label: 'Editing invoices',
    active: (p) => atLeast(p.invoices, 'EDIT'),
    off: () => ({ invoices: 'VIEW' }),
    requires: [pricing],
  },
  // Editing jobs needs at least editing one's own schedule.
  {
    key: 'jobs',
    label: 'Editing jobs',
    active: (p) => atLeast(p.jobs, 'EDIT'),
    off: () => ({ jobs: 'VIEW' }),
    requires: [
      {
        key: 'schedule',
        label: 'Edit their own schedule',
        met: (p) => p.schedule === 'EDIT_OWN' || editsEveryonesSchedule(p.schedule),
      },
    ],
  },
  {
    key: 'payments',
    label: 'Payments',
    active: (p) => p.payments,
    off: () => ({ payments: false }),
    requires: [
      pricing,
      { key: 'clients', label: 'Edit clients', met: (p) => atLeast(p.clients, 'EDIT') },
      {
        key: 'quotes',
        label: 'Edit quotes or invoices',
        met: (p) => atLeast(p.quotes, 'EDIT') || atLeast(p.invoices, 'EDIT'),
      },
    ],
  },
  // Job costing needs viewing all jobs.
  {
    key: 'jobCosting',
    label: 'Job costing',
    active: (p) => p.jobCosting,
    off: () => ({ jobCosting: false }),
    requires: [
      pricing,
      { key: 'timesheets', label: "Everyone's timesheets", met: (p) => p.timesheets === 'ALL' },
      { key: 'jobs', label: 'View jobs', met: (p) => atLeast(p.jobs, 'VIEW') },
      { key: 'expenses', label: "Everyone's expenses", met: (p) => p.expenses === 'ALL' },
    ],
  },
  { key: 'reports', label: 'Reports', active: (p) => p.reports, off: () => ({ reports: false }), requires: [pricing] },
];

/** Missing prerequisites of every active permission. */
export function unmet(p: Permissions) {
  return dependencies
    .filter((d) => d.active(p))
    .map((d) => ({ key: d.key, label: d.label, missing: d.requires.filter((r) => !r.met(p)).map((r) => r.label) }))
    .filter((d) => d.missing.length);
}

/** Turns off every permission whose prerequisites are missing, repeating until stable (e.g. losing pricing ends quote editing, which can end payments). */
export function closure(p: Permissions) {
  let current = { ...p };
  const turnedOff: string[] = [];
  for (let pass = 0; pass < dependencies.length + 1; pass++) {
    const broken = dependencies.filter((d) => d.active(current) && d.requires.some((r) => !r.met(current)));
    if (!broken.length) break;
    for (const d of broken) {
      current = { ...current, ...d.off(current) };
      turnedOff.push(d.label);
    }
  }
  return { permissions: current, turnedOff };
}

/**
 * Update rule: removing a prerequisite turns its dependants off and reports them; newly enabling a permission
 * whose prerequisites are missing is refused, naming them.
 */
export function applyUpdate(previous: Permissions, next: Permissions) {
  // By label: several rules can concern one key.
  const prior = new Set(dependencies.filter((d) => d.active(previous)).map((d) => d.label));
  const refused = unmet(next).filter((d) => !prior.has(d.label));
  if (refused.length) return { ok: false as const, refused };
  const { permissions, turnedOff } = closure(next);
  return { ok: true as const, permissions, turnedOff };
}

export function presetOf(p: Permissions): Preset | 'CUSTOM' {
  return (
    (Object.keys(presets) as Preset[]).find(
      (name) => JSON.stringify(normalize(presets[name])) === JSON.stringify(normalize(p)),
    ) ?? 'CUSTOM'
  );
}
const normalize = (p: Permissions) =>
  Object.fromEntries(
    Object.keys(presets.MANAGER).map((key) => [
      key,
      key === 'menu' ? recordAreas.map((area) => p.menu[area]) : p[key as keyof Permissions],
    ]),
  );

/** What the API enforces for a user; stored settings are re-closed so an inconsistent row can never grant a dependant. */
export function effectivePermissions(user: { role: string; permissions?: unknown }): Permissions {
  if (user.role === 'ADMIN') return { ...presets.MANAGER };
  if (user.role === 'FIELD')
    return {
      clients: 'VIEW',
      requests: 'VIEW',
      quotes: 'VIEW',
      jobs: 'VIEW',
      invoices: 'VIEW',
      schedule: 'VIEW_ALL',
      timesheets: 'OWN',
      expenses: 'OWN',
      showPricing: false,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
      filesAndMedia: false,
      notes: 'JOBS',
      menu: fullMenu(),
    };
  const stored = permissionsSchema.safeParse(user.permissions);
  return closure(stored.success ? stored.data : { ...presets.MANAGER }).permissions;
}

/** Schedule requirements: EDIT_ALL is everyone's; EDIT_OWN is at least their own (checked against assignment by the route); COMPLETE_OWN rules out view-only. */
export type PermissionRequirement =
  | { area: RecordArea; level: RecordLevel }
  | { switch: Switch }
  | { schedule: 'DELETE_ALL' | 'EDIT_ALL' | 'EDIT_OWN' | 'COMPLETE_OWN' }
  | { timesheets: 'ALL' | 'OWN' }
  | { expenses: 'ALL' | 'OWN' };
export const PERMISSION_KEY = 'openFieldworkPermission';
/** Route requirement checked by the auth guard for office users (field users are limited by their own route checks). */
export const RequirePermission = (...requirements: PermissionRequirement[]) =>
  SetMetadata(PERMISSION_KEY, requirements);

export function satisfies(p: Permissions, requirement: PermissionRequirement) {
  if ('area' in requirement) return atLeast(p[requirement.area], requirement.level);
  if ('switch' in requirement) return p[requirement.switch];
  if ('schedule' in requirement)
    return requirement.schedule === 'DELETE_ALL'
      ? p.schedule === 'DELETE_ALL'
      : requirement.schedule === 'EDIT_ALL'
        ? editsEveryonesSchedule(p.schedule)
        : requirement.schedule === 'EDIT_OWN'
          ? p.schedule === 'EDIT_OWN' || editsEveryonesSchedule(p.schedule)
          : p.schedule !== 'VIEW_OWN';
  if ('expenses' in requirement) return requirement.expenses === 'ALL' ? p.expenses === 'ALL' : p.expenses !== 'NONE';
  // OWN: track and edit their own time (not timers only); ALL: everyone's.
  return requirement.timesheets === 'ALL' ? p.timesheets === 'ALL' : p.timesheets !== 'TIMERS';
}
const areaNames: Record<RecordArea, string> = {
  clients: 'clients',
  requests: 'requests',
  quotes: 'quotes',
  jobs: 'jobs',
  invoices: 'invoices',
};
const switchNames: Record<Switch, string> = {
  showPricing: 'Show pricing',
  payments: 'Payments',
  jobCosting: 'Job costing',
  reports: 'Reports',
  clientCommunications: 'Client communications',
  filesAndMedia: 'Files and media',
};
export function describe(requirement: PermissionRequirement) {
  if ('area' in requirement)
    return `${requirement.level === 'DELETE' ? 'Delete' : requirement.level === 'EDIT' ? 'Edit' : 'View'} ${areaNames[requirement.area]} permission required`;
  if ('switch' in requirement) return `${switchNames[requirement.switch]} permission required`;
  if ('schedule' in requirement)
    return requirement.schedule === 'DELETE_ALL'
      ? "Edit and delete everyone's schedule permission required"
      : requirement.schedule === 'EDIT_ALL'
        ? 'Edit schedule permission required'
        : requirement.schedule === 'EDIT_OWN'
          ? 'Edit own schedule permission required'
          : 'Complete own schedule permission required';
  if ('expenses' in requirement)
    return requirement.expenses === 'ALL' ? "Everyone's expenses permission required" : 'Expenses permission required';
  return requirement.timesheets === 'ALL'
    ? "Everyone's timesheets permission required"
    : 'Track and edit their own time permission required';
}

/** Inline check for requirements that depend on the request body (field users keep their own route checks). */
export function requirePermission(
  actor: { role: string; permissions?: unknown },
  ...requirements: PermissionRequirement[]
) {
  if (actor.role !== 'OFFICE') return;
  const effective = effectivePermissions(actor);
  const missing = requirements.find((requirement) => !satisfies(effective, requirement));
  if (missing) throw new ForbiddenException(describe(missing));
}
/**
 * Whose schedule a user works with. Field users and office users limited to their own schedule see and
 * act on the visits and assessments they are assigned to; administrators and other office users see everyone's.
 */
export const ownScheduleOnly = (actor: { role: string; permissions?: unknown }) =>
  actor.role === 'FIELD' || (actor.role === 'OFFICE' && effectivePermissions(actor).schedule.endsWith('_OWN'));
/** True when the actor may see prices and other money values. */
export const seesPricing = (actor: { role: string; permissions?: unknown }) =>
  actor.role === 'ADMIN' || (actor.role === 'OFFICE' && effectivePermissions(actor).showPricing);

/**
 * What an office user may do with notes. Administrators have every level; field users write notes on their assigned
 * jobs through their own route. A note's record must be viewable; "jobs and visits only" sees job notes alone. Adding
 * a note needs "view and edit all" or editing the record (Field crew adds notes on their jobs); changing someone
 * else's note needs EDIT_ALL; deleting someone else's needs DELETE_ALL. Authors may change or delete their own notes
 * where they may add them. With "as their record permissions", any note on a record they can edit.
 */
export type NoteKind = 'CLIENT' | 'REQUEST' | 'QUOTE' | 'JOB' | 'INVOICE';
const noteArea: Record<NoteKind, RecordArea> = {
  CLIENT: 'clients',
  REQUEST: 'requests',
  QUOTE: 'quotes',
  JOB: 'jobs',
  INVOICE: 'invoices',
};
const notesOf = (actor: { role: string; permissions?: unknown }) =>
  actor.role === 'ADMIN' ? 'DELETE_ALL' : effectivePermissions(actor).notes;
export function mayReadNotes(actor: { role: string; permissions?: unknown }, kind: NoteKind) {
  const level = notesOf(actor);
  if (notesAtLeast(level, 'VIEW_ALL')) return true;
  // JOBS reads notes only in the areas the user can view; record permissions likewise.
  const views = actor.role === 'ADMIN' || atLeast(effectivePermissions(actor)[noteArea[kind]], 'VIEW');
  return views && (kind === 'JOB' || level === 'RECORDS');
}
const editsArea = (actor: { role: string; permissions?: unknown }, kind: NoteKind) =>
  atLeast(effectivePermissions(actor)[noteArea[kind]], 'EDIT');
export function mayAddNote(actor: { role: string; permissions?: unknown }, kind: NoteKind) {
  if (actor.role === 'ADMIN') return true;
  return mayReadNotes(actor, kind) && (notesAtLeast(notesOf(actor), 'EDIT_ALL') || editsArea(actor, kind));
}
export function mayChangeNote(
  actor: { id: string; role: string; permissions?: unknown },
  kind: NoteKind,
  authorId: string,
) {
  if (actor.role === 'ADMIN') return true;
  const level = notesOf(actor);
  return (
    mayReadNotes(actor, kind) &&
    (notesAtLeast(level, 'EDIT_ALL') ||
      (level === 'RECORDS' && editsArea(actor, kind)) ||
      (authorId === actor.id && mayAddNote(actor, kind)))
  );
}
export function mayDeleteNote(
  actor: { id: string; role: string; permissions?: unknown },
  kind: NoteKind,
  authorId: string,
) {
  if (actor.role === 'ADMIN') return true;
  const level = notesOf(actor);
  return (
    mayReadNotes(actor, kind) &&
    (level === 'DELETE_ALL' ||
      (level === 'RECORDS' && editsArea(actor, kind)) ||
      (authorId === actor.id && mayChangeNote(actor, kind, authorId)))
  );
}

/**
 * The routes that show an area's records, as declared (`routeOf`), first match wins. Office users need at least
 * viewing every area listed; administrators and field users are not affected (field users keep their own scope).
 * Routes that show records of several areas inside others (a client's page, schedule and billing, the dashboard, a
 * checklist, a job's files) filter or check in their handlers.
 */
export const areaRoutes: [RegExp, RecordArea[]][] = [
  [/^\/reports\/requests(\/|$)/, ['requests']],
  [/^\/reports\/(quotes|salesperson-performance)(\/|$)/, ['quotes']],
  [/^\/reports\/(visits|one-off-jobs|recurring-jobs|team-productivity|job-follow-ups)(\/|$)/, ['jobs']],
  [
    /^\/reports\/(taxation|invoices|client-balances|aged-receivables|receivables|projected-income|transactions)(\/|$)/,
    ['invoices'],
  ],
  [/^\/reports\/(clients|products-services)(\/|$)/, ['quotes', 'jobs', 'invoices']],
  [/^\/reports\/lead-sources(\/|$)/, ['requests', 'quotes', 'jobs', 'invoices']],
  [/^\/reports$/, ['jobs', 'invoices']],
  [/^\/(requests|assessments)(\/|$)/, ['requests']],
  [/^\/pipeline\/requests(\/|$)/, ['requests']],
  [/^\/pipeline\/quotes(\/|$)/, ['quotes']],
  [/^\/(pipeline|opportunity-tasks)(\/|$)/, ['requests', 'quotes']],
  [/^\/(quotes|quote-templates|deposits)(\/|$)/, ['quotes']],
  [/^\/jobs\/[^/]+\/(payment-schedule|billing)$/, ['jobs', 'invoices']],
  [/^\/(jobs|visits|chemical-treatments|checklist-reports|schedule)(\/|$)/, ['jobs']],
  // invoicing-options: the job search for new invoices, which names jobs and clients.
  [
    /^\/(invoices|invoice-batches|invoice-deliveries|invoicing-reminders|invoicing-options|payments)(\/|$)/,
    ['invoices'],
  ],
  [/^\/clients\/[^/]+\/(billing|statement|payments)(\/|$)/, ['invoices']],
  // Everything the client sees in the client hub.
  [/^\/clients\/[^/]+\/portal-preview$/, ['requests', 'quotes', 'jobs', 'invoices']],
];
/** The areas a route shows, by its declared path (or its path in the API description, with or without /api/v1). */
export function areasForPath(path: string): RecordArea[] {
  const route = path.split('?')[0].replace(/^\/api\/v1/, '') || '/';
  return areaRoutes.find(([pattern]) => pattern.test(route))?.[1] ?? [];
}
/** Whether an office user may see an area (administrators and field users always: field users keep their own scope). */
export const viewsArea = (actor: { role: string; permissions?: unknown }, area: RecordArea) =>
  actor.role !== 'OFFICE' || atLeast(effectivePermissions(actor)[area], 'VIEW');
/** Expense routes: off for an office user means none of them. */
const expenseRoutes = /^\/(expenses|expense-receipts|expense-reports|expense-options|expense-codes)(\/|$)/;
/** An office user with client access at NAME_ADDRESS (see fullClient above). */
export const nameAndAddressOnly = (actor: { role: string; permissions?: unknown }) =>
  actor.role === 'OFFICE' && effectivePermissions(actor).clients === 'NAME_ADDRESS';
/** Every route that shows a client or property record, its contacts, files or history, or the client base. */
const clientRecordRoutes =
  /^\/(clients|properties|contacts|client-imports|client-exports|chemical-treatments|reports\/(clients|client-contacts|properties|client-reengagement|client-balances|client-communications|lead-sources))(\/|$)/;
/**
 * The visit routes such a user keeps, with the jobs area off: their own schedule (the list, scoped to their assigned
 * visits and reduced to the client's name and service address) and starting, completing or retiming an assigned visit
 * as their schedule level allows. Everything else under jobs stays off.
 */
const ownVisitRoute = (method: string, route: string) =>
  (method === 'GET' && route === '/visits') ||
  (method === 'PATCH' && /^\/visits\/[^/]+$/.test(route) && route !== '/visits/unscheduled-order');
export function requireAreaAccess(actor: { role: string; permissions?: unknown }, path: string, method = 'GET') {
  if (actor.role !== 'OFFICE') return;
  const route = path.split('?')[0].replace(/^\/api\/v1/, '');
  if (expenseRoutes.test(route) && effectivePermissions(actor).expenses === 'NONE')
    throw new ForbiddenException('Expenses permission required');
  if (nameAndAddressOnly(actor)) {
    if (clientRecordRoutes.test(route))
      throw new ForbiddenException('View full client and property info permission required');
    // Tax rates belong to pricing quotes and invoices, which this level rules out.
    if (/^\/taxes(\/|$)/.test(route)) throw new ForbiddenException('Show pricing permission required');
    if (ownVisitRoute(method.toUpperCase(), route)) return;
  }
  const missing = areasForPath(path).find((area) => !viewsArea(actor, area));
  if (missing) throw new ForbiddenException(`View ${areaNames[missing]} permission required`);
}

/** An office user whose menu hides clients has no client list (see crm/client-scope.ts). */
export const clientListOff = (actor: { role: string; permissions?: unknown }) =>
  actor.role === 'OFFICE' && effectivePermissions(actor).menu.clients === false;
