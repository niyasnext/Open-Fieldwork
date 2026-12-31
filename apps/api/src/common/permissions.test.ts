import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyUpdate,
  closure,
  effectivePermissions,
  ownScheduleOnly,
  permissionsSchema,
  presetOf,
  presets,
  satisfies,
  unmet,
  type Permissions,
  fullMenu,
  mayAddNote,
  mayChangeNote,
  mayDeleteNote,
  mayReadNotes,
  notesAtLeast,
  areasForPath,
  requireAreaAccess,
  notesFromAreas,
  describe,
  clientListOff,
} from './permissions';

const manager = (): Permissions => ({ ...presets.MANAGER });

test('presets are valid, consistent and recognised', () => {
  for (const [name, preset] of Object.entries(presets)) {
    assert.equal(permissionsSchema.safeParse(preset).success, true, name);
    assert.deepEqual(unmet(preset), [], `${name} has no missing prerequisites`);
    assert.equal(presetOf({ ...preset }), name);
  }
  assert.equal(presetOf({ ...presets.MANAGER, reports: false }), 'CUSTOM');
  assert.equal(
    permissionsSchema.safeParse({ ...presets.MANAGER, sms: true }).success,
    false,
    'unknown permissions are refused',
  );
});

test('dependencies: pricing, client and document editing gate payments; timesheets gate job costing', () => {
  const noPricing = { ...manager(), showPricing: false };
  assert.deepEqual(
    unmet(noPricing).map((row) => row.key),
    ['quotes', 'invoices', 'payments', 'jobCosting', 'reports'],
  );
  assert.deepEqual(
    unmet({ ...manager(), clients: 'VIEW' }).map((row) => [row.key, row.missing]),
    [['payments', ['Edit clients']]],
  );
  assert.deepEqual(
    unmet({ ...manager(), quotes: 'VIEW', invoices: 'VIEW' }).map((row) => [row.key, row.missing]),
    [['payments', ['Edit quotes or invoices']]],
  );
  assert.deepEqual(unmet({ ...manager(), quotes: 'VIEW' }), [], 'invoice editing alone satisfies payments');
  assert.deepEqual(
    unmet({ ...manager(), timesheets: 'OWN' }).map((row) => row.key),
    ['jobCosting'],
  );
  assert.deepEqual(
    unmet({ ...manager(), schedule: 'VIEW_ALL' }).map((row) => row.key),
    ['jobs'],
  );
});

test('removing a prerequisite turns dependants off; newly enabling without prerequisites is refused', () => {
  const removed = applyUpdate(manager(), { ...manager(), showPricing: false });
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.deepEqual(
      [
        removed.permissions.quotes,
        removed.permissions.invoices,
        removed.permissions.payments,
        removed.permissions.jobCosting,
        removed.permissions.reports,
      ],
      ['VIEW', 'VIEW', false, false, false],
    );
    assert.deepEqual(removed.turnedOff.sort(), [
      'Editing invoices',
      'Editing quotes',
      'Job costing',
      'Payments',
      'Reports',
    ]);
  }
  const viewer = { ...presets.VIEWER };
  const refused = applyUpdate(viewer, { ...viewer, payments: true });
  assert.equal(refused.ok, false);
  if (!refused.ok)
    assert.deepEqual(
      refused.refused.map((row) => [row.key, row.missing]),
      [['payments', ['Edit clients', 'Edit quotes or invoices']]],
    );
  const cascade = closure({ ...manager(), quotes: 'VIEW', invoices: 'EDIT', showPricing: false });
  assert.deepEqual(
    [cascade.permissions.invoices, cascade.permissions.payments],
    ['VIEW', false],
    'losing pricing ends invoice editing, which ends payments',
  );
});

test('effective permissions: administrators have everything, field users nothing extra, stored rows are re-closed', () => {
  assert.deepEqual(effectivePermissions({ role: 'ADMIN', permissions: { ...presets.VIEWER } }), presets.MANAGER);
  const field = effectivePermissions({ role: 'FIELD', permissions: { ...presets.MANAGER } });
  assert.equal(field.showPricing || field.payments || field.reports, false);
  assert.deepEqual(
    effectivePermissions({ role: 'OFFICE', permissions: null }),
    presets.MANAGER,
    'office users default to the manager preset',
  );
  const inconsistent = effectivePermissions({ role: 'OFFICE', permissions: { ...manager(), showPricing: false } });
  assert.equal(inconsistent.payments, false, 'a stored dependant without its prerequisite is not granted');
  assert.equal(
    effectivePermissions({ role: 'OFFICE', permissions: { junk: true } }).reports,
    true,
    'an unreadable row falls back to the preset',
  );
  assert.equal(satisfies(presets.CREW_LEAD, { area: 'invoices', level: 'DELETE' }), false);
  assert.equal(satisfies(presets.CREW_LEAD, { area: 'invoices', level: 'EDIT' }), true);
  assert.equal(satisfies(presets.CREW_LEAD, { switch: 'reports' }), false);
  assert.equal(satisfies(presets.VIEWER, { schedule: 'EDIT_ALL' }), false);
  assert.equal(satisfies(presets.VIEWER, { timesheets: 'ALL' }), false);
});

test('own-schedule levels, the senior field crew preset and the schedule requirements', () => {
  const senior = { ...presets.SENIOR_FIELD };
  assert.deepEqual(
    [
      senior.schedule,
      senior.timesheets,
      senior.showPricing,
      senior.payments,
      senior.reports,
      senior.clientCommunications,
      senior.jobs,
    ],
    ['EDIT_OWN', 'OWN', true, true, false, false, 'EDIT'],
  );
  // Editing jobs requires editing at least one's own schedule.
  assert.deepEqual(unmet(senior), []);
  for (const schedule of ['VIEW_OWN', 'COMPLETE_OWN', 'VIEW_ALL'] as const)
    assert.deepEqual(
      unmet({ ...senior, schedule }).map((row) => [row.key, row.missing]),
      [['jobs', ['Edit their own schedule']]],
      schedule,
    );
  const narrowed = applyUpdate(senior, { ...senior, schedule: 'COMPLETE_OWN' });
  assert.equal(narrowed.ok && narrowed.permissions.jobs, 'VIEW', 'narrowing the schedule turns job editing off');
  assert.equal(permissionsSchema.safeParse({ ...senior, schedule: 'OWN' }).success, false);
  const at = (schedule: Permissions['schedule']) =>
    ['EDIT_ALL', 'EDIT_OWN', 'COMPLETE_OWN'].map((level) =>
      satisfies({ ...presets.VIEWER, schedule }, { schedule: level as 'EDIT_ALL' | 'EDIT_OWN' | 'COMPLETE_OWN' }),
    );
  assert.deepEqual(
    ['VIEW_OWN', 'COMPLETE_OWN', 'EDIT_OWN', 'VIEW_ALL', 'EDIT_ALL'].map((schedule) =>
      at(schedule as Permissions['schedule']),
    ),
    [
      [false, false, false],
      [false, false, true],
      [false, true, true],
      [false, false, true],
      [true, true, true],
    ],
  );
  assert.deepEqual(
    [
      ownScheduleOnly({ role: 'OFFICE', permissions: senior }),
      ownScheduleOnly({ role: 'OFFICE', permissions: { ...presets.VIEWER, schedule: 'VIEW_OWN' } }),
      ownScheduleOnly({ role: 'OFFICE', permissions: presets.CREW_LEAD }),
      ownScheduleOnly({ role: 'OFFICE', permissions: null }),
      ownScheduleOnly({ role: 'FIELD' }),
      ownScheduleOnly({ role: 'ADMIN', permissions: senior }),
    ],
    [true, true, false, false, true, false],
  );
});

test('Files and media: the switch is part of every preset and turns off when a request leaves it out', () => {
  assert.deepEqual(
    ['MANAGER', 'CREW_LEAD', 'SENIOR_FIELD', 'VIEWER'].map(
      (name) => presets[name as keyof typeof presets].filesAndMedia,
    ),
    [true, true, true, false],
  );
  const { filesAndMedia: _left, ...withoutSwitch } = presets.MANAGER;
  const parsed = permissionsSchema.parse(withoutSwitch);
  assert.equal(parsed.filesAndMedia, false, 'an older request without the switch turns it off');
  assert.equal(presetOf(parsed), 'CUSTOM');
  assert.equal(satisfies(presets.VIEWER, { switch: 'filesAndMedia' }), false);
  assert.equal(effectivePermissions({ role: 'FIELD' }).filesAndMedia, false);
  assert.equal(
    effectivePermissions({ role: 'OFFICE', permissions: null }).filesAndMedia,
    true,
    'unstored office users read as the Manager preset',
  );
});

test('Defaults, presets, a canonical menu and the note rules', () => {
  const { notes: _notes, menu: _menu, ...legacy } = presets.VIEWER;
  assert.deepEqual(
    [
      permissionsSchema.parse(legacy).notes,
      permissionsSchema.parse({ ...legacy, clients: 'EDIT' }).notes,
      permissionsSchema.parse({ ...presets.CREW_LEAD, notes: undefined }).notes,
    ],
    ['VIEW_ALL', 'RECORDS', 'DELETE_ALL'],
    'left out: what the record levels allowed before',
  );
  assert.deepEqual(permissionsSchema.parse(legacy).menu, fullMenu());
  // PostgreSQL returns JSON keys in its own order; parsing fixes the menu's order, so presets still match.
  const reordered = {
    ...presets.MANAGER,
    menu: { jobs: true, quotes: true, clients: true, invoices: true, requests: true },
  };
  assert.deepEqual(
    [Object.keys(permissionsSchema.parse(reordered).menu), presetOf(permissionsSchema.parse(reordered))],
    [['clients', 'requests', 'quotes', 'jobs', 'invoices'], 'MANAGER'],
  );
  assert.equal(presetOf({ ...presets.MANAGER, menu: { ...fullMenu(), invoices: false } }), 'CUSTOM');
  assert.deepEqual(
    [presets.MANAGER.notes, presets.CREW_LEAD.notes, presets.SENIOR_FIELD.notes, presets.VIEWER.notes],
    ['DELETE_ALL', 'DELETE_ALL', 'DELETE_ALL', 'VIEW_ALL'],
  );
  for (const bad of [
    { ...presets.MANAGER, notes: 'ALL' },
    { ...presets.MANAGER, menu: { ...fullMenu(), expenses: true } },
    { ...presets.MANAGER, menu: { ...fullMenu(), jobs: 'yes' } },
  ])
    assert.equal(permissionsSchema.safeParse(bad).success, false);
  const office = (notes: string, extra: Record<string, unknown> = {}) => ({
    id: 'u1',
    role: 'OFFICE',
    permissions: { ...presets.VIEWER, notes, ...extra },
  });
  const kinds = ['CLIENT', 'REQUEST', 'QUOTE', 'JOB', 'INVOICE'] as const;
  assert.deepEqual(
    kinds.map((kind) => mayReadNotes(office('JOBS'), kind)),
    [false, false, false, true, false],
    'jobs and visits only',
  );
  assert.deepEqual(
    kinds.map((kind) => mayReadNotes(office('VIEW_ALL'), kind)),
    [true, true, true, true, true],
  );
  assert.deepEqual(
    [
      mayAddNote(office('VIEW_ALL'), 'QUOTE'),
      mayAddNote(office('EDIT_ALL'), 'QUOTE'),
      mayAddNote(office('JOBS', { jobs: 'EDIT', schedule: 'EDIT_ALL' }), 'JOB'),
      mayAddNote(office('JOBS', { clients: 'EDIT' }), 'CLIENT'),
    ],
    [false, true, true, false],
    'adding: edit all, or editing a readable record',
  );
  assert.deepEqual(
    [
      mayChangeNote(office('VIEW_ALL', { quotes: 'EDIT' }), 'QUOTE', 'u2'),
      mayChangeNote(office('VIEW_ALL', { quotes: 'EDIT' }), 'QUOTE', 'u1'),
      mayChangeNote(office('EDIT_ALL'), 'QUOTE', 'u2'),
    ],
    [false, true, true],
    "someone else's needs edit all; authors where they may add",
  );
  assert.deepEqual(
    [
      mayDeleteNote(office('EDIT_ALL'), 'QUOTE', 'u2'),
      mayDeleteNote(office('EDIT_ALL'), 'QUOTE', 'u1'),
      mayDeleteNote(office('DELETE_ALL'), 'QUOTE', 'u2'),
      mayDeleteNote(office('DELETE_ALL', { notes: 'JOBS' }), 'QUOTE', 'u2'),
    ],
    [false, true, true, false],
  );
  assert.deepEqual(
    [
      mayReadNotes({ role: 'ADMIN' }, 'CLIENT'),
      mayDeleteNote({ id: 'a', role: 'ADMIN' }, 'CLIENT', 'x'),
      effectivePermissions({ role: 'FIELD' }).notes,
    ],
    [true, true, 'JOBS'],
  );
  // As their record permissions: read all, write and delete any note where the record can be edited, nothing elsewhere.
  const records = office('RECORDS', { clients: 'EDIT' });
  assert.deepEqual(
    [
      mayReadNotes(records, 'QUOTE'),
      mayAddNote(records, 'CLIENT'),
      mayChangeNote(records, 'CLIENT', 'u2'),
      mayDeleteNote(records, 'CLIENT', 'u2'),
      mayAddNote(records, 'QUOTE'),
      mayChangeNote(records, 'QUOTE', 'u2'),
      mayDeleteNote(records, 'QUOTE', 'u2'),
    ],
    [true, true, true, true, false, false, false],
  );
  assert.equal(notesAtLeast('RECORDS', 'JOBS'), false, 'off the notes scale');
});

test('The NONE level, job costing needs viewing jobs, routes by area and notes', () => {
  const offQuotes = { ...presets.VIEWER, quotes: 'NONE' as const };
  assert.equal(permissionsSchema.safeParse(offQuotes).success, true);
  assert.equal(
    permissionsSchema.safeParse({ ...presets.VIEWER, clients: 'NONE' }).success,
    false,
    'clients are always viewable',
  );
  assert.deepEqual(
    [
      satisfies(permissionsSchema.parse(offQuotes), { area: 'quotes', level: 'VIEW' }),
      satisfies(permissionsSchema.parse(offQuotes), { area: 'jobs', level: 'VIEW' }),
    ],
    [false, true],
  );
  assert.deepEqual(
    closure({ ...presets.MANAGER, jobs: 'NONE' }).turnedOff,
    ['Job costing'],
    'job costing needs viewing all jobs',
  );
  assert.deepEqual(
    [
      notesFromAreas(offQuotes),
      notesFromAreas({ ...presets.MANAGER, quotes: 'NONE' }),
      notesFromAreas({ ...presets.MANAGER }),
    ],
    ['VIEW_ALL', 'RECORDS', 'DELETE_ALL'],
    'off is not editing',
  );
  assert.equal(describe({ area: 'quotes', level: 'VIEW' }), 'View quotes permission required');
  const routes: [string, string[]][] = [
    ['/api/v1/quotes', ['quotes']],
    ['/api/v1/quotes/q1/pdf', ['quotes']],
    ['/api/v1/requests?status=NEW', ['requests']],
    ['/api/v1/assessments', ['requests']],
    ['/api/v1/jobs/j1/payment-schedule', ['jobs', 'invoices']],
    ['/api/v1/jobs/j1/billing', ['jobs', 'invoices']],
    ['/api/v1/jobs/metrics', ['jobs']],
    ['/api/v1/visits/v1', ['jobs']],
    ['/api/v1/schedule/reschedule-reassign', ['jobs']],
    ['/api/v1/invoices', ['invoices']],
    ['/api/v1/payments', ['invoices']],
    ['/api/v1/clients/c1/billing', ['invoices']],
    ['/api/v1/clients/c1/statement/pdf', ['invoices']],
    ['/api/v1/clients/c1/portal-preview', ['requests', 'quotes', 'jobs', 'invoices']],
    ['/api/v1/pipeline', ['requests', 'quotes']],
    ['/api/v1/pipeline/requests/r1', ['requests']],
    ['/api/v1/pipeline/quotes/q1', ['quotes']],
    ['/api/v1/reports', ['jobs', 'invoices']],
    ['/api/v1/reports/visits/csv?from=2026-10-01', ['jobs']],
    ['/api/v1/reports/clients', ['quotes', 'jobs', 'invoices']],
    ['/api/v1/reports/products-services/csv', ['quotes', 'jobs', 'invoices']],
    ['/api/v1/reports/job-follow-ups', ['jobs']],
    ['/api/v1/reports/client-balances', ['invoices']],
    ['/api/v1/reports/client-contacts', []],
    ['/api/v1/reports/client-communications', []],
    ['/api/v1/clients/c1', []],
    ['/api/v1/clients/c1/schedule', []],
    ['/api/v1/notes', []],
    ['/api/v1/dashboard', []],
    ['/api/v1/portal/quotes/q1', []],
  ];
  assert.deepEqual(
    routes.map(([path]) => areasForPath(path)),
    routes.map(([, areas]) => areas),
  );
  const office = (permissions: unknown) => ({ id: 'u1', role: 'OFFICE', permissions });
  assert.throws(() => requireAreaAccess(office(offQuotes), '/api/v1/quotes/q1'), /View quotes permission required/);
  assert.doesNotThrow(() => requireAreaAccess(office(offQuotes), '/api/v1/jobs'));
  assert.doesNotThrow(() => requireAreaAccess({ role: 'ADMIN' }, '/api/v1/quotes'));
  assert.doesNotThrow(() => requireAreaAccess({ role: 'FIELD' }, '/api/v1/quotes'), 'field users keep their own scope');
  assert.deepEqual(
    [
      mayReadNotes(office({ ...offQuotes, notes: 'RECORDS' }), 'QUOTE'),
      mayReadNotes(office({ ...offQuotes, notes: 'VIEW_ALL' }), 'QUOTE'),
      mayReadNotes(office({ ...presets.VIEWER, jobs: 'NONE', notes: 'JOBS' }), 'JOB'),
    ],
    [false, true, false],
    'notes in the areas they can view, unless they view all notes',
  );
});

test("Expenses, timers only, deleting from everyone's schedule and the client list", () => {
  const office = (permissions: unknown) => ({ id: 'u1', role: 'OFFICE', permissions });
  assert.equal(
    permissionsSchema.parse({ ...presets.VIEWER, expenses: undefined }).expenses,
    'ALL',
    "a request that leaves expenses out keeps everyone's",
  );
  assert.equal(permissionsSchema.safeParse({ ...presets.VIEWER, expenses: 'SOME' }).success, false);
  assert.deepEqual(
    Object.values(presets).map((preset) => [preset.expenses, preset.schedule]),
    [
      ['ALL', 'DELETE_ALL'],
      ['ALL', 'DELETE_ALL'],
      ['ALL', 'EDIT_OWN'],
      ['ALL', 'VIEW_ALL'],
    ],
    'presets keep what they allowed',
  );
  const own = permissionsSchema.parse({ ...presets.VIEWER, expenses: 'OWN' }),
    off = permissionsSchema.parse({ ...presets.VIEWER, expenses: 'NONE' });
  assert.deepEqual(
    [satisfies(own, { expenses: 'OWN' }), satisfies(own, { expenses: 'ALL' }), satisfies(off, { expenses: 'OWN' })],
    [true, false, false],
  );
  assert.deepEqual(
    closure({ ...presets.MANAGER, expenses: 'OWN' }).turnedOff,
    ['Job costing'],
    "job costing needs everyone's expenses",
  );
  assert.throws(
    () => requireAreaAccess(office(off), '/api/v1/expenses?from=2026-10-01'),
    /Expenses permission required/,
  );
  assert.throws(() => requireAreaAccess(office(off), '/api/v1/expense-reports/csv'), /Expenses permission required/);
  assert.doesNotThrow(() => requireAreaAccess(office(own), '/api/v1/expenses'));
  assert.doesNotThrow(
    () => requireAreaAccess({ role: 'FIELD' }, '/api/v1/expenses'),
    'field users keep their own expenses',
  );
  const timers = permissionsSchema.parse({ ...presets.VIEWER, timesheets: 'TIMERS' });
  assert.deepEqual(
    [
      satisfies(timers, { timesheets: 'OWN' }),
      satisfies(presets.VIEWER, { timesheets: 'OWN' }),
      satisfies(timers, { timesheets: 'ALL' }),
    ],
    [false, true, false],
  );
  assert.equal(describe({ timesheets: 'OWN' }), 'Track and edit their own time permission required');
  const editAll = permissionsSchema.parse({ ...presets.MANAGER, schedule: 'EDIT_ALL' });
  assert.deepEqual(
    [
      satisfies(editAll, { schedule: 'EDIT_ALL' }),
      satisfies(editAll, { schedule: 'DELETE_ALL' }),
      satisfies(presets.MANAGER, { schedule: 'DELETE_ALL' }),
      satisfies(presets.MANAGER, { schedule: 'EDIT_OWN' }),
    ],
    [true, false, true, true],
  );
  assert.equal(describe({ schedule: 'DELETE_ALL' }), "Edit and delete everyone's schedule permission required");
  assert.equal(
    closure({ ...presets.MANAGER, schedule: 'DELETE_ALL' }).turnedOff.length,
    0,
    "deleting includes editing jobs' schedule",
  );
  assert.deepEqual(
    [
      clientListOff(office({ ...presets.VIEWER, menu: { ...fullMenu(), clients: false } })),
      clientListOff(office(presets.VIEWER)),
      clientListOff({ role: 'ADMIN' }),
      clientListOff({ role: 'FIELD' }),
    ],
    [true, false, false, false],
  );
});

test('Name and address only rules out every other client view', () => {
  const office = (permissions: unknown) => ({ id: 'u1', role: 'OFFICE', permissions });
  const chosen = closure({ ...presets.MANAGER, clients: 'NAME_ADDRESS' });
  assert.deepEqual(chosen.permissions, {
    ...presets.MANAGER,
    clients: 'NAME_ADDRESS',
    requests: 'NONE',
    quotes: 'NONE',
    jobs: 'NONE',
    invoices: 'NONE',
    schedule: 'EDIT_OWN',
    timesheets: 'OWN',
    expenses: 'OWN',
    showPricing: false,
    payments: false,
    jobCosting: false,
    reports: false,
    clientCommunications: false,
    filesAndMedia: false,
    notes: 'JOBS',
    menu: { ...fullMenu(), clients: false },
  });
  assert.equal(
    closure({ ...presets.VIEWER, clients: 'NAME_ADDRESS' }).permissions.schedule,
    'VIEW_OWN',
    "viewing everyone's schedule becomes viewing their own",
  );
  assert.deepEqual(unmet(chosen.permissions), [], 'the result is consistent');
  // Choosing it from any preset turns the rest off and reports it; turning one of them back on is refused, naming the level.
  const update = applyUpdate(presets.VIEWER, { ...presets.VIEWER, clients: 'NAME_ADDRESS' });
  assert.equal(update.ok, true);
  const refused = applyUpdate(chosen.permissions, { ...chosen.permissions, quotes: 'VIEW' });
  assert.deepEqual(refused.ok ? [] : refused.refused.map((row) => [row.label, row.missing]), [
    ['Viewing quotes', ['View full client and property info']],
  ]);
  const editing = applyUpdate(
    { ...presets.VIEWER, schedule: 'COMPLETE_OWN' },
    { ...presets.VIEWER, schedule: 'COMPLETE_OWN', jobs: 'EDIT' },
  );
  assert.equal(
    editing.ok,
    false,
    'a rule already met under another label for the same key is still checked (editing jobs)',
  );
  // It ranks below viewing, so no area check passes, and the guard refuses the client record and tax routes.
  const restricted = office(chosen.permissions);
  assert.deepEqual(
    [satisfies(chosen.permissions, { area: 'clients', level: 'VIEW' }), effectivePermissions(restricted).clients],
    [false, 'NAME_ADDRESS'],
  );
  for (const path of [
    '/api/v1/clients',
    '/api/v1/clients/c1',
    '/api/v1/properties/p1',
    '/api/v1/client-exports/csv',
    '/api/v1/reports/client-contacts',
  ])
    assert.throws(
      () => requireAreaAccess(restricted, path),
      /View full client and property info permission required/,
      path,
    );
  assert.throws(() => requireAreaAccess(restricted, '/api/v1/taxes'), /Show pricing permission required/);
  // Their own schedule stays: the visit list and changing a visit, with the jobs area otherwise off.
  assert.doesNotThrow(() => requireAreaAccess(restricted, '/api/v1/visits?from=2026-11-01', 'GET'));
  assert.doesNotThrow(() => requireAreaAccess(restricted, '/api/v1/visits/v1', 'PATCH'));
  for (const [path, method] of [
    ['/api/v1/visits/v1/checklists', 'GET'],
    ['/api/v1/visits/unscheduled-order', 'PUT'],
    ['/api/v1/visits/v1', 'DELETE'],
    ['/api/v1/jobs/j1', 'GET'],
  ])
    assert.throws(
      () => requireAreaAccess(restricted, path, method),
      /View jobs permission required/,
      `${method} ${path}`,
    );
  // Other office users are unchanged: the invoicing job search now belongs to invoices.
  assert.deepEqual(areasForPath('/api/v1/invoicing-options?search=a'), ['invoices']);
  assert.doesNotThrow(() => requireAreaAccess(office(presets.VIEWER), '/api/v1/clients/c1'));
  assert.equal(
    permissionsSchema.safeParse({ ...presets.VIEWER, clients: 'NONE' }).success,
    false,
    'clients are never off',
  );
});
