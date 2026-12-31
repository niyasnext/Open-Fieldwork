// Office permissions. The API enforces them; these helpers only shape the UI: hide actions a
// user cannot take, and explain dependencies while an administrator edits settings. Pure and unit-tested.
/**
 * NONE is "Off". Clients are never off: their lowest level, NAME_ADDRESS, is "View client
 * name and address only": the client name and service address of their assigned visits only.
 */
export type Level = 'NAME_ADDRESS' | 'NONE' | 'VIEW' | 'EDIT' | 'DELETE';
export type Area = 'clients' | 'requests' | 'quotes' | 'jobs' | 'invoices';
export type Switch = 'showPricing' | 'payments' | 'jobCosting' | 'reports' | 'clientCommunications' | 'filesAndMedia';
/** Schedule levels: their own schedule (view; view and complete; edit), or everyone's (view; edit; edit and delete). */
export type ScheduleLevel = 'VIEW_OWN' | 'COMPLETE_OWN' | 'EDIT_OWN' | 'VIEW_ALL' | 'EDIT_ALL' | 'DELETE_ALL';
/** Time: their own timers only; their own time; everyone's. */
export type TimesheetLevel = 'TIMERS' | 'OWN' | 'ALL';
/** Off; their own; everyone's. */
export type ExpenseLevel = 'NONE' | 'OWN' | 'ALL';
/** Notes levels and "Show on menu" per record area. */
export type NoteLevel = 'RECORDS' | 'JOBS' | 'VIEW_ALL' | 'EDIT_ALL' | 'DELETE_ALL';
export type Menu = Record<Area, boolean>;
export type Permissions = Record<Area, Level> & {
  schedule: ScheduleLevel;
  timesheets: TimesheetLevel;
  expenses: ExpenseLevel;
  notes: NoteLevel;
  menu: Menu;
} & Record<Switch, boolean>;
/** schedule: edit everyone's; scheduleDelete: edit and delete everyone's; timesheets: everyone's; ownTime: enter and edit their own time by hand. */
export type Requirement =
  | { area: Area; level: Level }
  | { switch: Switch }
  | { schedule: true }
  | { scheduleDelete: true }
  | { timesheets: true }
  | { ownTime: true }
  | { expenses: 'OWN' | 'ALL' };
type Person = { id?: string; role: string; permissions?: Permissions | null } | null | undefined;
export const noteOptions: { value: NoteLevel; label: string }[] = [
  { value: 'RECORDS', label: 'As their record permissions (view all; edit where they can edit the record)' },
  { value: 'JOBS', label: 'View notes on jobs and visits only' },
  { value: 'VIEW_ALL', label: 'View all notes' },
  { value: 'EDIT_ALL', label: 'View and edit all notes' },
  { value: 'DELETE_ALL', label: 'View, edit and delete all notes' },
];
// RECORDS sits off the level scale: it reads like "view all" and writes where the record can be edited.
const noteRank: Record<NoteLevel, number> = { RECORDS: -1, JOBS: 0, VIEW_ALL: 1, EDIT_ALL: 2, DELETE_ALL: 3 };

export const areas: { key: Area; label: string; note?: string }[] = [
  {
    key: 'clients',
    label: 'Clients and properties',
    note: 'Name and address only shows just the client name and service address of their own visits. Archiving clients stays with administrators.',
  },
  { key: 'requests', label: 'Requests', note: 'Delete covers archiving requests.' },
  { key: 'quotes', label: 'Quotes', note: 'Delete covers archiving quotes.' },
  { key: 'jobs', label: 'Jobs', note: 'Delete covers deleting jobs that have no records yet.' },
  { key: 'invoices', label: 'Invoices', note: 'Delete covers voiding and closing as bad debt.' },
];
export const levelLabels: Record<Level, string> = {
  NAME_ADDRESS: 'Client name and address only',
  NONE: 'Off',
  VIEW: 'View',
  EDIT: 'View and edit',
  DELETE: 'View, edit and delete',
};
/** The levels each area offers: clients cannot be turned off, only narrowed to name and address. */
export const levelsFor = (area: Area): Level[] =>
  area === 'clients' ? ['NAME_ADDRESS', 'VIEW', 'EDIT', 'DELETE'] : ['NONE', 'VIEW', 'EDIT', 'DELETE'];
export const switchList: { key: Switch; label: string; hint: string }[] = [
  {
    key: 'showPricing',
    label: 'Show pricing',
    hint: 'Prices, totals, balances, payments and costs everywhere, including PDFs.',
  },
  { key: 'payments', label: 'Payments', hint: 'Record payments and deposits and apply client credit.' },
  { key: 'jobCosting', label: 'Job costing', hint: 'Job costs and profit in reports.' },
  { key: 'reports', label: 'Reports', hint: 'Business, expense and checklist reports and their downloads.' },
  {
    key: 'clientCommunications',
    label: 'Client communications',
    hint: 'Message history, reminder history and resending.',
  },
  {
    key: 'filesAndMedia',
    label: 'Files and media',
    hint: 'The client Files and media tab, and files added to clients.',
  },
];
export const presetLabels: Record<string, string> = {
  MANAGER: 'Manager',
  CREW_LEAD: 'Crew lead',
  SENIOR_FIELD: 'Senior field crew',
  VIEWER: 'Viewer',
  CUSTOM: 'Custom',
};
export const scheduleOptions: { value: ScheduleLevel; label: string }[] = [
  { value: 'VIEW_OWN', label: 'View their own schedule' },
  { value: 'COMPLETE_OWN', label: 'View and complete their own schedule' },
  { value: 'EDIT_OWN', label: 'Edit their own schedule (dates and times)' },
  { value: 'VIEW_ALL', label: "View everyone's schedule" },
  { value: 'EDIT_ALL', label: "View and edit everyone's schedule" },
  { value: 'DELETE_ALL', label: "View, edit and delete everyone's schedule" },
];
export const timesheetOptions: { value: TimesheetLevel; label: string }[] = [
  { value: 'TIMERS', label: 'Start and stop their own timers' },
  { value: 'OWN', label: 'Track, enter and edit their own time' },
  { value: 'ALL', label: "Track, edit and approve everyone's time" },
];
export const expenseOptions: { value: ExpenseLevel; label: string }[] = [
  { value: 'NONE', label: 'Off' },
  { value: 'OWN', label: 'View, record and edit their own' },
  { value: 'ALL', label: "View, record and edit everyone's" },
];
const editsEveryones = (schedule: ScheduleLevel) => schedule === 'EDIT_ALL' || schedule === 'DELETE_ALL';

const rank: Record<Level, number> = { NAME_ADDRESS: -1, NONE: -1, VIEW: 0, EDIT: 1, DELETE: 2 };
const edits = (level: Level) => rank[level] >= rank.EDIT;
type Rule = {
  key: keyof Permissions;
  label: string;
  active: (p: Permissions) => boolean;
  off: Partial<Permissions> | ((p: Permissions) => Partial<Permissions>);
  requires: { label: string; met: (p: Permissions) => boolean }[];
};
const pricing = { label: 'Show pricing', met: (p: Permissions) => p.showPricing };
/** Name and address only rules out every other view of clients, as the settings form says. */
const fullClient = {
  label: 'View full client and property info',
  met: (p: Permissions) => p.clients !== 'NAME_ADDRESS',
};
const fullClientAreas: Rule[] = (['requests', 'quotes', 'jobs', 'invoices'] as const).map((area) => ({
  key: area,
  label: `Viewing ${area}`,
  active: (p: Permissions) => rank[p[area]] >= rank.VIEW,
  off: { [area]: 'NONE' },
  requires: [fullClient],
}));
// Mirrors apps/api/src/common/permissions.ts; the API re-validates every save.
export const rules: Rule[] = [
  ...fullClientAreas,
  {
    key: 'menu',
    label: 'Show clients on the menu',
    active: (p) => !!p.menu?.clients,
    off: (p) => ({ menu: { ...p.menu, clients: false } }),
    requires: [fullClient],
  },
  {
    key: 'showPricing',
    label: 'Show pricing',
    active: (p) => p.showPricing,
    off: { showPricing: false },
    requires: [fullClient],
  },
  {
    key: 'clientCommunications',
    label: 'Client communications',
    active: (p) => p.clientCommunications,
    off: { clientCommunications: false },
    requires: [fullClient],
  },
  {
    key: 'filesAndMedia',
    label: 'Files and media',
    active: (p) => p.filesAndMedia,
    off: { filesAndMedia: false },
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
    off: { timesheets: 'OWN' },
    requires: [fullClient],
  },
  {
    key: 'expenses',
    label: "Everyone's expenses",
    active: (p) => p.expenses === 'ALL',
    off: { expenses: 'OWN' },
    requires: [fullClient],
  },
  {
    key: 'notes',
    label: 'Notes beyond jobs and visits',
    active: (p) => p.notes !== 'JOBS',
    off: { notes: 'JOBS' },
    requires: [fullClient],
  },
  {
    key: 'quotes',
    label: 'Editing quotes',
    active: (p) => edits(p.quotes),
    off: { quotes: 'VIEW' },
    requires: [pricing],
  },
  {
    key: 'invoices',
    label: 'Editing invoices',
    active: (p) => edits(p.invoices),
    off: { invoices: 'VIEW' },
    requires: [pricing],
  },
  {
    key: 'jobs',
    label: 'Editing jobs',
    active: (p) => edits(p.jobs),
    off: { jobs: 'VIEW' },
    requires: [
      { label: 'Edit their own schedule', met: (p) => p.schedule === 'EDIT_OWN' || editsEveryones(p.schedule) },
    ],
  },
  {
    key: 'payments',
    label: 'Payments',
    active: (p) => p.payments,
    off: { payments: false },
    requires: [
      pricing,
      { label: 'Edit clients', met: (p) => edits(p.clients) },
      { label: 'Edit quotes or invoices', met: (p) => edits(p.quotes) || edits(p.invoices) },
    ],
  },
  {
    key: 'jobCosting',
    label: 'Job costing',
    active: (p) => p.jobCosting,
    off: { jobCosting: false },
    requires: [
      pricing,
      { label: "Everyone's timesheets", met: (p) => p.timesheets === 'ALL' },
      { label: 'View jobs', met: (p) => rank[p.jobs] >= rank.VIEW },
      { label: "Everyone's expenses", met: (p) => p.expenses === 'ALL' },
    ],
  },
  { key: 'reports', label: 'Reports', active: (p) => p.reports, off: { reports: false }, requires: [pricing] },
];

/** Prerequisites a permission still lacks (empty when it can be turned on). */
export function missing(p: Permissions, key: keyof Permissions) {
  return [
    ...new Set(
      rules
        .filter((row) => row.key === key)
        .flatMap((rule) =>
          rule.requires.filter((requirement) => !requirement.met(p)).map((requirement) => requirement.label),
        ),
    ),
  ];
}

/**
 * What stops a change, as the API refuses it: a rule the change newly turns on whose prerequisites are missing. A
 * rule that was already on is turned off with a notice instead (see change).
 */
export function blockedBy(p: Permissions, patch: Partial<Permissions>) {
  const next = { ...p, ...patch } as Permissions;
  return [
    ...new Set(
      rules
        .filter((rule) => rule.active(next) && !rule.active(p))
        .flatMap((rule) =>
          rule.requires.filter((requirement) => !requirement.met(next)).map((requirement) => requirement.label),
        ),
    ),
  ];
}

/** An office user with client access at NAME_ADDRESS. */
export const nameAndAddressOnly = (user: Person) =>
  !!user && user.role === 'OFFICE' && user.permissions?.clients === 'NAME_ADDRESS';

/** Applies a change and turns off dependants whose prerequisites are gone, naming them. */
export function change(p: Permissions, patch: Partial<Permissions>) {
  let next = { ...p, ...patch } as Permissions;
  const turnedOff: string[] = [];
  for (let pass = 0; pass <= rules.length; pass++) {
    const broken = rules.filter(
      (rule) =>
        rule.active(next) && rule.requires.some((requirement) => !requirement.met(next)) && !(rule.key in patch),
    );
    if (!broken.length) break;
    for (const rule of broken) {
      next = { ...next, ...(typeof rule.off === 'function' ? rule.off(next) : rule.off) };
      turnedOff.push(rule.label);
    }
  }
  return { permissions: next, turnedOff };
}

/** UI gate: administrators can do everything; field users only what their own screens offer; office users by settings. */
export function can(user: Person, requirement: Requirement) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role !== 'OFFICE') return false;
  const p = user.permissions;
  if (!p) return true;
  if ('area' in requirement) return rank[p[requirement.area]] >= rank[requirement.level];
  if ('switch' in requirement) return p[requirement.switch];
  if ('schedule' in requirement) return editsEveryones(p.schedule);
  if ('scheduleDelete' in requirement) return p.schedule === 'DELETE_ALL';
  if ('ownTime' in requirement) return p.timesheets !== 'TIMERS';
  if ('expenses' in requirement) return requirement.expenses === 'ALL' ? p.expenses === 'ALL' : p.expenses !== 'NONE';
  return p.timesheets === 'ALL';
}

/** Creating a request, quote, job or invoice: editing its area, and seeing prices for the ones that carry them. */
export const canCreate = (user: Person, area: Exclude<Area, 'clients'>) =>
  can(user, { area, level: 'EDIT' }) && (area === 'requests' || can(user, { switch: 'showPricing' }));

/** "View as client" shows everything the client sees: prices, and records of every area. */
export const seesClientHub = (user: Person) =>
  can(user, { switch: 'showPricing' }) &&
  (['requests', 'quotes', 'jobs', 'invoices'] as const).every((area) => can(user, { area, level: 'VIEW' }));

/** Field users and office users limited to their own schedule see and act on their assigned work only. */
export function ownSchedule(user: Person) {
  if (!user) return false;
  return (
    user.role === 'FIELD' ||
    (user.role === 'OFFICE' && !!user.permissions && user.permissions.schedule.endsWith('_OWN'))
  );
}
/** Field users and office users limited to their own expenses and claims. */
export function ownExpensesOnly(user: Person) {
  if (!user) return false;
  return user.role === 'FIELD' || (user.role === 'OFFICE' && user.permissions?.expenses === 'OWN');
}
type Assigned = { assignments?: { userId: string }[] | null };
const assignedTo = (item: Assigned, user: { id?: string }) =>
  !!user.id && !!item.assignments?.some((assignment) => assignment.userId === user.id);
/** Changing a visit's or assessment's date and time: everyone's schedule, or assigned work. */
export function canReschedule(user: Person, item: Assigned) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role !== 'OFFICE') return false;
  const p = user.permissions;
  return !p || editsEveryones(p.schedule) || (p.schedule === 'EDIT_OWN' && assignedTo(item, user));
}
/** Starting and completing work: assigned work for field users and own-schedule office users (unless view-only); otherwise record editing. */
export function canComplete(user: Person, item: Assigned, area: 'jobs' | 'requests') {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'FIELD') return assignedTo(item, user);
  if (user.role !== 'OFFICE') return false;
  if (ownSchedule(user)) return user.permissions!.schedule !== 'VIEW_OWN' && assignedTo(item, user);
  return can(user, { area, level: 'EDIT' });
}

/** "Show on menu": office users can have record areas left off the side navigation (pages stay reachable by link). */
export function onMenu(user: Person, area: Area) {
  if (!user || user.role !== 'OFFICE' || !user.permissions) return true;
  // An area that is off is not on the menu either.
  return user.permissions[area] !== 'NONE' && user.permissions.menu?.[area] !== false;
}

export type NoteKind = 'CLIENT' | 'REQUEST' | 'QUOTE' | 'JOB' | 'INVOICE';
const noteArea: Record<NoteKind, Area> = {
  CLIENT: 'clients',
  REQUEST: 'requests',
  QUOTE: 'quotes',
  JOB: 'jobs',
  INVOICE: 'invoices',
};
const notesLevel = (user: Person): NoteLevel =>
  !user || user.role === 'ADMIN' || !user.permissions?.notes ? 'DELETE_ALL' : user.permissions.notes;
/** Mirroring apps/api/src/common/permissions.ts: reading notes on this kind of record. */
export function canReadNotes(user: Person, kind: NoteKind) {
  return (
    !!user &&
    (user.role === 'ADMIN' ||
      kind === 'JOB' ||
      notesLevel(user) === 'RECORDS' ||
      noteRank[notesLevel(user)] >= noteRank.VIEW_ALL)
  );
}
/** Adding a note: "view and edit all" notes, or editing the record. */
export function canAddNote(user: Person, kind: NoteKind) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  return (
    user.role === 'OFFICE' &&
    canReadNotes(user, kind) &&
    (noteRank[notesLevel(user)] >= noteRank.EDIT_ALL || can(user, { area: noteArea[kind], level: 'EDIT' }))
  );
}
/** Changing a note (text, files, pin, link): "view and edit all", or the author where they may add notes. */
export function canChangeNote(user: Person, kind: NoteKind, authorId: string | undefined) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  return (
    user.role === 'OFFICE' &&
    canReadNotes(user, kind) &&
    (noteRank[notesLevel(user)] >= noteRank.EDIT_ALL ||
      (notesLevel(user) === 'RECORDS' && can(user, { area: noteArea[kind], level: 'EDIT' })) ||
      (!!authorId && authorId === user.id && canAddNote(user, kind)))
  );
}
/** Deleting a note needs DELETE_ALL, or the author where they may change it. */
export function canDeleteNote(user: Person, kind: NoteKind, authorId: string | undefined) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  return (
    user.role === 'OFFICE' &&
    canReadNotes(user, kind) &&
    (notesLevel(user) === 'DELETE_ALL' ||
      (notesLevel(user) === 'RECORDS' && can(user, { area: noteArea[kind], level: 'EDIT' })) ||
      (!!authorId && authorId === user.id && canChangeNote(user, kind, authorId)))
  );
}
