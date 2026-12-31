const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const permissions = load('permissions');
const plain = (value) => JSON.parse(JSON.stringify(value));
const { can, change, missing } = permissions;
const manager = {
  clients: 'DELETE',
  requests: 'DELETE',
  quotes: 'DELETE',
  jobs: 'DELETE',
  invoices: 'DELETE',
  schedule: 'EDIT_ALL',
  timesheets: 'ALL',
  expenses: 'ALL',
  showPricing: true,
  payments: true,
  jobCosting: true,
  reports: true,
  clientCommunications: true,
};
const viewer = {
  ...manager,
  clients: 'VIEW',
  requests: 'VIEW',
  quotes: 'VIEW',
  jobs: 'VIEW',
  invoices: 'VIEW',
  schedule: 'VIEW_ALL',
  timesheets: 'OWN',
  payments: false,
  jobCosting: false,
  reports: false,
  clientCommunications: false,
};

test('turning off pricing turns its dependants off and names them, like the API', () => {
  const result = change(manager, { showPricing: false });
  assert.deepEqual(
    [
      result.permissions.quotes,
      result.permissions.invoices,
      result.permissions.payments,
      result.permissions.jobCosting,
      result.permissions.reports,
    ],
    ['VIEW', 'VIEW', false, false, false],
  );
  assert.deepEqual([...result.turnedOff].sort(), [
    'Editing invoices',
    'Editing quotes',
    'Job costing',
    'Payments',
    'Reports',
  ]);
  assert.deepEqual([...change(manager, { schedule: 'VIEW_ALL' }).turnedOff], ['Editing jobs']);
});

test('missing prerequisites are explained before a permission can be turned on', () => {
  assert.deepEqual([...missing(viewer, 'payments')], ['Edit clients', 'Edit quotes or invoices']);
  assert.deepEqual([...missing({ ...viewer, showPricing: false }, 'reports')], ['Show pricing']);
  assert.deepEqual([...missing(manager, 'jobCosting')], []);
  assert.deepEqual([...missing(viewer, 'clientCommunications')], [], 'no prerequisites');
});

test('the UI gate follows role first, then office settings', () => {
  assert.equal(can({ role: 'ADMIN', permissions: viewer }, { switch: 'reports' }), true);
  assert.equal(can({ role: 'FIELD' }, { area: 'quotes', level: 'VIEW' }), false);
  assert.equal(
    can({ role: 'OFFICE' }, { switch: 'payments' }),
    true,
    'office users without loaded settings are not blocked in the UI; the API decides',
  );
  assert.equal(can({ role: 'OFFICE', permissions: viewer }, { area: 'invoices', level: 'EDIT' }), false);
  assert.equal(can({ role: 'OFFICE', permissions: viewer }, { area: 'invoices', level: 'VIEW' }), true);
  assert.equal(can({ role: 'OFFICE', permissions: viewer }, { schedule: true }), false);
  assert.equal(can({ role: 'OFFICE', permissions: manager }, { timesheets: true }), true);
  assert.equal(can(null, { switch: 'reports' }), false);
});

test('own-schedule levels limit rescheduling and completing to assigned work', () => {
  const senior = {
    ...manager,
    clients: 'EDIT',
    requests: 'EDIT',
    quotes: 'EDIT',
    jobs: 'EDIT',
    invoices: 'EDIT',
    schedule: 'EDIT_OWN',
    timesheets: 'OWN',
    jobCosting: false,
    reports: false,
    clientCommunications: false,
  };
  assert.deepEqual(plain(permissions.scheduleOptions.map((option) => option.value)), [
    'VIEW_OWN',
    'COMPLETE_OWN',
    'EDIT_OWN',
    'VIEW_ALL',
    'EDIT_ALL',
    'DELETE_ALL',
  ]);
  assert.equal(permissions.presetLabels.SENIOR_FIELD, 'Senior field crew');
  assert.deepEqual(plain(permissions.missing({ ...senior, schedule: 'COMPLETE_OWN' }, 'jobs')), [
    'Edit their own schedule',
  ]);
  assert.deepEqual(plain(permissions.missing(senior, 'jobs')), []);
  const narrowed = permissions.change(senior, { schedule: 'VIEW_OWN' });
  assert.deepEqual(plain([narrowed.permissions.jobs, narrowed.turnedOff]), ['VIEW', ['Editing jobs']]);
  const office = (schedule, extra = {}) => ({
    id: 'me',
    role: 'OFFICE',
    permissions: { ...senior, jobs: 'VIEW', schedule, ...extra },
  });
  const mine = { assignments: [{ userId: 'me' }] },
    theirs = { assignments: [{ userId: 'other' }] },
    nobody = { assignments: [] };
  assert.deepEqual(
    ['VIEW_OWN', 'COMPLETE_OWN', 'EDIT_OWN', 'VIEW_ALL', 'EDIT_ALL'].map((schedule) =>
      permissions.ownSchedule(office(schedule)),
    ),
    [true, true, true, false, false],
  );
  assert.deepEqual(
    [
      permissions.ownSchedule({ role: 'FIELD' }),
      permissions.ownSchedule({ role: 'ADMIN' }),
      permissions.ownSchedule({ role: 'OFFICE', permissions: null }),
    ],
    [true, false, false],
  );
  // Whose expenses the page is about.
  assert.deepEqual(
    [
      permissions.ownExpensesOnly({ role: 'FIELD' }),
      permissions.ownExpensesOnly(office('VIEW_ALL', { expenses: 'OWN' })),
      permissions.ownExpensesOnly(office('VIEW_ALL', { expenses: 'ALL' })),
      permissions.ownExpensesOnly({ role: 'ADMIN' }),
      permissions.ownExpensesOnly(null),
    ],
    [true, true, false, false, false],
  );
  assert.deepEqual(
    ['VIEW_OWN', 'COMPLETE_OWN', 'EDIT_OWN', 'VIEW_ALL', 'EDIT_ALL'].map((schedule) => [
      permissions.canReschedule(office(schedule), mine),
      permissions.canReschedule(office(schedule), theirs),
    ]),
    [
      [false, false],
      [false, false],
      [true, false],
      [false, false],
      [true, true],
    ],
  );
  assert.deepEqual(
    ['VIEW_OWN', 'COMPLETE_OWN', 'EDIT_OWN'].map((schedule) => [
      permissions.canComplete(office(schedule), mine, 'jobs'),
      permissions.canComplete(office(schedule), nobody, 'jobs'),
    ]),
    [
      [false, false],
      [true, false],
      [true, false],
    ],
  );
  assert.deepEqual(
    [
      permissions.canComplete(office('VIEW_ALL'), theirs, 'jobs'),
      permissions.canComplete(office('EDIT_ALL', { jobs: 'EDIT' }), theirs, 'jobs'),
      permissions.canComplete(office('EDIT_ALL', { requests: 'VIEW' }), theirs, 'requests'),
    ],
    [false, true, false],
    "everyone's schedule: record editing decides",
  );
  assert.deepEqual(
    [
      permissions.canComplete({ id: 'me', role: 'FIELD' }, mine, 'jobs'),
      permissions.canComplete({ id: 'me', role: 'FIELD' }, theirs, 'jobs'),
      permissions.canComplete({ role: 'ADMIN' }, theirs, 'jobs'),
      permissions.canReschedule({ role: 'FIELD', id: 'me' }, mine),
    ],
    [true, false, true, false],
  );
});

test('Files and media: the switch is listed and gates the files tab for office users', () => {
  assert.deepEqual(plain(permissions.switchList.map((item) => item.key)), [
    'showPricing',
    'payments',
    'jobCosting',
    'reports',
    'clientCommunications',
    'filesAndMedia',
  ]);
  assert.deepEqual(
    [
      can({ role: 'OFFICE', permissions: { ...manager, filesAndMedia: false } }, { switch: 'filesAndMedia' }),
      can({ role: 'OFFICE', permissions: { ...manager, filesAndMedia: true } }, { switch: 'filesAndMedia' }),
      can({ role: 'OFFICE', permissions: null }, { switch: 'filesAndMedia' }),
      can({ role: 'ADMIN' }, { switch: 'filesAndMedia' }),
      can({ role: 'FIELD' }, { switch: 'filesAndMedia' }),
    ],
    [false, true, true, true, false],
  );
});

test('Notes levels and the menu, mirroring the API', () => {
  const { canReadNotes, canAddNote, canChangeNote, canDeleteNote, onMenu, noteOptions } = permissions;
  const office = (notes, extra = {}) => ({
    id: 'u1',
    role: 'OFFICE',
    permissions: {
      ...viewer,
      notes,
      menu: { clients: true, requests: true, quotes: true, jobs: true, invoices: false },
      ...extra,
    },
  });
  assert.deepEqual(
    ['CLIENT', 'QUOTE', 'JOB'].map((kind) => canReadNotes(office('JOBS'), kind)),
    [false, false, true],
  );
  assert.deepEqual(
    [
      canAddNote(office('VIEW_ALL'), 'QUOTE'),
      canAddNote(office('EDIT_ALL'), 'QUOTE'),
      canAddNote(office('JOBS', { jobs: 'EDIT' }), 'JOB'),
      canAddNote(office('JOBS', { clients: 'EDIT' }), 'CLIENT'),
    ],
    [false, true, true, false],
  );
  assert.deepEqual(
    [
      canChangeNote(office('VIEW_ALL', { quotes: 'EDIT' }), 'QUOTE', 'u2'),
      canChangeNote(office('VIEW_ALL', { quotes: 'EDIT' }), 'QUOTE', 'u1'),
      canChangeNote(office('EDIT_ALL'), 'QUOTE', 'u2'),
    ],
    [false, true, true],
  );
  assert.deepEqual(
    [
      canDeleteNote(office('EDIT_ALL'), 'QUOTE', 'u2'),
      canDeleteNote(office('EDIT_ALL'), 'QUOTE', 'u1'),
      canDeleteNote(office('DELETE_ALL'), 'QUOTE', 'u2'),
    ],
    [false, true, true],
  );
  assert.deepEqual(
    [
      onMenu(office('VIEW_ALL'), 'invoices'),
      onMenu(office('VIEW_ALL'), 'quotes'),
      onMenu({ role: 'ADMIN' }, 'invoices'),
      onMenu({ role: 'FIELD' }, 'invoices'),
    ],
    [false, true, true, true],
  );
  assert.deepEqual(plain(noteOptions.map((option) => option.value)), [
    'RECORDS',
    'JOBS',
    'VIEW_ALL',
    'EDIT_ALL',
    'DELETE_ALL',
  ]);
  const records = office('RECORDS', { clients: 'EDIT' });
  assert.deepEqual(
    [
      canReadNotes(records, 'QUOTE'),
      canAddNote(records, 'CLIENT'),
      canChangeNote(records, 'CLIENT', 'u2'),
      canDeleteNote(records, 'CLIENT', 'u2'),
      canAddNote(records, 'QUOTE'),
      canChangeNote(records, 'QUOTE', 'u2'),
      canDeleteNote(records, 'QUOTE', 'u2'),
    ],
    [true, true, true, true, false, false, false],
    'as their record permissions',
  );
  assert.deepEqual(
    [canReadNotes({ role: 'ADMIN' }, 'CLIENT'), canAddNote({ role: 'FIELD' }, 'JOB')],
    [true, false],
    'field users add notes on their own job screens',
  );
});

test('The Off level', () => {
  const { can, onMenu, levelsFor, levelLabels, missing } = permissions;
  const off = {
    id: 'u1',
    role: 'OFFICE',
    permissions: {
      ...viewer,
      quotes: 'NONE',
      notes: 'VIEW_ALL',
      menu: { clients: true, requests: true, quotes: true, jobs: true, invoices: true },
    },
  };
  assert.deepEqual(
    [
      can(off, { area: 'quotes', level: 'VIEW' }),
      can(off, { area: 'jobs', level: 'VIEW' }),
      onMenu(off, 'quotes'),
      onMenu(off, 'jobs'),
    ],
    [false, true, false, true],
  );
  // Clients have "name and address only" below View; they still cannot be turned off.
  assert.deepEqual(
    [plain(levelsFor('clients')), plain(levelsFor('quotes')), levelLabels.NONE],
    [['NAME_ADDRESS', 'VIEW', 'EDIT', 'DELETE'], ['NONE', 'VIEW', 'EDIT', 'DELETE'], 'Off'],
  );
  assert.deepEqual(
    plain(missing({ ...manager, jobs: 'NONE' }, 'jobCosting')),
    ['View jobs'],
    'job costing needs viewing jobs',
  );
});

test("Expenses, timers only and deleting from everyone's schedule", () => {
  const { can, canReschedule, change, missing } = permissions;
  const user = (patch) => ({ id: 'u1', role: 'OFFICE', permissions: { ...manager, ...patch } });
  assert.deepEqual(
    [
      can(user({ expenses: 'NONE' }), { expenses: 'OWN' }),
      can(user({ expenses: 'OWN' }), { expenses: 'OWN' }),
      can(user({ expenses: 'OWN' }), { expenses: 'ALL' }),
      can({ role: 'ADMIN' }, { expenses: 'ALL' }),
    ],
    [false, true, false, true],
  );
  assert.deepEqual(
    [
      can(user({ timesheets: 'TIMERS' }), { ownTime: true }),
      can(user({ timesheets: 'OWN' }), { ownTime: true }),
      can(user({ timesheets: 'TIMERS' }), { timesheets: true }),
    ],
    [false, true, false],
  );
  const editor = user({ schedule: 'EDIT_ALL' }),
    deleter = user({ schedule: 'DELETE_ALL' });
  assert.deepEqual(
    [
      can(editor, { schedule: true }),
      can(editor, { scheduleDelete: true }),
      can(deleter, { schedule: true }),
      can(deleter, { scheduleDelete: true }),
      canReschedule(deleter, {}),
    ],
    [true, false, true, true, true],
  );
  assert.deepEqual(
    plain(missing({ ...manager, expenses: 'OWN' }, 'jobCosting')),
    ["Everyone's expenses"],
    "job costing needs everyone's expenses",
  );
  const result = change(manager, { expenses: 'OWN' });
  assert.deepEqual([result.permissions.jobCosting, plain(result.turnedOff)], [false, ['Job costing']]);
  assert.deepEqual(
    plain(missing({ ...manager, jobs: 'EDIT', schedule: 'DELETE_ALL' }, 'jobs')),
    [],
    "deleting from everyone's schedule includes editing it",
  );
});

test('"client name and address only" turns the rest off, and the dialog cannot turn it back on', () => {
  const { blockedBy, can, change, levelLabels, nameAndAddressOnly, onMenu } = permissions;
  const full = {
    ...viewer,
    expenses: 'ALL',
    filesAndMedia: true,
    notes: 'VIEW_ALL',
    menu: { clients: true, requests: true, quotes: true, jobs: true, invoices: true },
  };
  const result = change(full, { clients: 'NAME_ADDRESS' });
  assert.deepEqual(plain(result.permissions), {
    ...full,
    clients: 'NAME_ADDRESS',
    requests: 'NONE',
    quotes: 'NONE',
    jobs: 'NONE',
    invoices: 'NONE',
    schedule: 'VIEW_OWN',
    expenses: 'OWN',
    showPricing: false,
    filesAndMedia: false,
    notes: 'JOBS',
    menu: { ...full.menu, clients: false },
  });
  for (const label of [
    'Viewing jobs',
    'Show clients on the menu',
    'Show pricing',
    "Everyone's schedule",
    "Everyone's expenses",
    'Notes beyond jobs and visits',
  ])
    assert.ok(result.turnedOff.includes(label), label);
  const restricted = result.permissions;
  // Each choice it rules out is blocked with the reason; choices it allows are not.
  assert.deepEqual(plain(blockedBy(restricted, { jobs: 'VIEW' })), ['View full client and property info']);
  assert.deepEqual(plain(blockedBy(restricted, { schedule: 'EDIT_ALL' })), ['View full client and property info']);
  assert.deepEqual(plain(blockedBy(restricted, { menu: { ...restricted.menu, clients: true } })), [
    'View full client and property info',
  ]);
  assert.deepEqual(plain(blockedBy(restricted, { showPricing: true })), ['View full client and property info']);
  assert.deepEqual(
    [
      plain(blockedBy(restricted, { schedule: 'COMPLETE_OWN' })),
      plain(blockedBy(restricted, { clients: 'VIEW' })),
      plain(blockedBy(full, { clients: 'NAME_ADDRESS' })),
    ],
    [[], [], []],
  );
  assert.deepEqual(
    plain(blockedBy({ ...viewer, showPricing: false }, { quotes: 'EDIT' })),
    ['Show pricing'],
    'the existing rules block the same way',
  );
  const user = { id: 'u1', role: 'OFFICE', permissions: restricted };
  assert.deepEqual(
    [
      nameAndAddressOnly(user),
      nameAndAddressOnly({ id: 'u2', role: 'OFFICE', permissions: viewer }),
      nameAndAddressOnly({ id: 'u3', role: 'FIELD' }),
      can(user, { area: 'clients', level: 'VIEW' }),
      onMenu(user, 'clients'),
      levelLabels.NAME_ADDRESS,
    ],
    [true, false, false, false, false, 'Client name and address only'],
  );
});

test('new records are offered to people who may edit their area, and see prices where the record has them', () => {
  const office = (permissions) => ({ role: 'OFFICE', permissions });
  const offered = (user) =>
    ['requests', 'quotes', 'jobs', 'invoices'].filter((area) => permissions.canCreate(user, area));
  assert.deepEqual(offered({ role: 'ADMIN' }), ['requests', 'quotes', 'jobs', 'invoices']);
  assert.deepEqual(offered(office({ ...viewer, quotes: 'EDIT' })), ['quotes']);
  assert.deepEqual(offered(office({ ...manager, showPricing: false })), ['requests']);
  assert.deepEqual(offered(office(viewer)), []);
  assert.deepEqual(offered({ role: 'FIELD' }), []);
});
