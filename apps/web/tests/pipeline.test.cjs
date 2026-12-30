const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const pipe = load('pipeline');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Date presets cover company-local dates, weeks from Monday', () => {
  const today = '2026-10-17'; // a Saturday
  assert.deepEqual(plain(pipe.presetRange('last_week', today)), { from: '2026-10-05', to: '2026-10-11' });
  assert.deepEqual(plain(pipe.presetRange('last_30_days', today)), { from: '2026-09-18', to: today });
  assert.deepEqual(plain(pipe.presetRange('last_month', today)), { from: '2026-09-01', to: '2026-09-30' });
  assert.deepEqual(plain(pipe.presetRange('this_month', today)), { from: '2026-10-01', to: today });
  assert.deepEqual(plain(pipe.presetRange('this_year', today)), { from: '2026-01-01', to: today });
  assert.deepEqual(plain(pipe.presetRange('last_12_months', today)), { from: '2025-10-18', to: today });
  assert.deepEqual(
    plain(pipe.presetRange('last_12_months', '2028-02-29')),
    { from: '2027-03-02', to: '2028-02-29' },
    'a leap day rolls forward',
  );
  assert.deepEqual(plain(pipe.presetRange('last_month', '2026-01-15')), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(plain(pipe.presetRange('all', today)), {});
});

test('The board query carries only the filters in use', () => {
  const base = { salespersonId: '', preset: 'all', from: '', to: '', sort: 'time_in_stage', search: '' };
  assert.equal(pipe.boardQuery(base, '2026-10-17'), '');
  assert.equal(
    pipe.boardQuery(
      { ...base, salespersonId: 'unassigned', preset: 'this_month', sort: 'value', search: '  Birch ' },
      '2026-10-17',
    ),
    '?salespersonId=unassigned&from=2026-10-01&to=2026-10-17&sort=value&search=Birch',
  );
  assert.equal(pipe.boardQuery({ ...base, preset: 'custom', from: '2026-10-02' }, '2026-10-17'), '?from=2026-10-02');
});

test('Time in stage, labels and who can open the pipeline', () => {
  const now = new Date('2026-10-17T12:00:00Z');
  assert.deepEqual(
    [
      '2026-10-17T11:30:00Z',
      '2026-10-17T11:00:00Z',
      '2026-10-17T02:00:00Z',
      '2026-10-16T12:00:00Z',
      '2026-10-14T11:00:00Z',
    ].map((since) => pipe.timeInStage(since, now)),
    ['Under an hour', '1 hour', '10 hours', '1 day', '3 days'],
  );
  assert.deepEqual(
    [pipe.cardLabel({ kind: 'request', number: null }), pipe.cardLabel({ kind: 'quote', number: 12 })],
    ['Request', 'Quote #12'],
  );
  assert.deepEqual(
    [pipe.recordHref({ kind: 'quote', id: 'q' }), pipe.recordHref({ kind: 'request', id: 'r' })],
    ['/quotes/q', '/requests/r'],
  );
  const manager = {
    clients: 'DELETE',
    requests: 'DELETE',
    quotes: 'DELETE',
    jobs: 'DELETE',
    invoices: 'DELETE',
    schedule: 'EDIT_ALL',
    timesheets: 'ALL',
    showPricing: true,
    payments: true,
    jobCosting: true,
    reports: true,
    clientCommunications: true,
  };
  assert.deepEqual(
    [
      pipe.canUsePipeline({ role: 'ADMIN' }),
      pipe.canUsePipeline({ role: 'OFFICE', permissions: manager }),
      pipe.canUsePipeline({ role: 'OFFICE', permissions: { ...manager, reports: false } }),
      pipe.canUsePipeline({ role: 'OFFICE', permissions: { ...manager, schedule: 'VIEW_ALL' } }),
      pipe.canUsePipeline({ role: 'OFFICE', permissions: { ...manager, quotes: 'VIEW' } }),
      pipe.canUsePipeline({ role: 'FIELD' }),
      pipe.canUsePipeline(null),
    ],
    [true, true, false, false, false, false, false],
  );
});

test('Drops place a card, and Up or Down moves a stage within its section', () => {
  const card = { stage: 'NEW_REQUEST', column: 'NEW_REQUEST' };
  assert.deepEqual(JSON.parse(JSON.stringify(pipe.placementFor(card, { key: 'c1', custom: true }))), { stageId: 'c1' });
  assert.equal(pipe.placementFor(card, { key: 'NEW_REQUEST', custom: false }), null, 'its own column does nothing');
  assert.equal(
    pipe.placementFor(card, { key: 'ASSESSMENT_SCHEDULED', custom: false }),
    null,
    'other built-in stages use the stage moves',
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(pipe.placementFor({ stage: 'NEW_REQUEST', column: 'c1' }, { key: 'NEW_REQUEST', custom: false })),
    ),
    { stageId: null },
    'back to its built-in stage',
  );
  const column = (key, custom, section, afterStage = null) => ({ key, custom, section, afterStage });
  const columns = [
    column('NEW_REQUEST', false, 'REQUEST'),
    column('c1', true, 'REQUEST', 'NEW_REQUEST'),
    column('c2', true, 'REQUEST', 'NEW_REQUEST'),
    column('ASSESSMENT_UNSCHEDULED', false, 'REQUEST'),
    column('ASSESSMENT_COMPLETED', false, 'REQUEST'),
    column('DRAFT_QUOTE', false, 'QUOTE'),
    column('q1', true, 'QUOTE', 'DRAFT_QUOTE'),
  ];
  const step = (id, direction) => JSON.parse(JSON.stringify(pipe.stageStep(columns, id, direction)));
  assert.deepEqual(
    [step('c1', 1), step('c2', -1)],
    [
      { afterStage: 'NEW_REQUEST', position: 1 },
      { afterStage: 'NEW_REQUEST', position: 0 },
    ],
    'past a neighbour in the same place',
  );
  assert.deepEqual(
    step('c2', 1),
    { afterStage: 'ASSESSMENT_UNSCHEDULED', position: 0 },
    'down across the next built-in stage',
  );
  assert.equal(pipe.stageStep(columns, 'c1', -1), null, 'not before the first stage of the section');
  assert.equal(pipe.stageStep(columns, 'q1', -1), null, 'Draft quote is the first quote stage');
  assert.equal(pipe.stageStep(columns, 'q1', 1), null, 'nothing after it');
  const later = [...columns.slice(0, 4), column('a1', true, 'REQUEST', 'ASSESSMENT_UNSCHEDULED'), ...columns.slice(4)];
  assert.deepEqual(
    JSON.parse(JSON.stringify(pipe.stageStep(later, 'a1', -1))),
    { afterStage: 'NEW_REQUEST', position: 2 },
    'up across a built-in stage to the end of the place before it',
  );
});
