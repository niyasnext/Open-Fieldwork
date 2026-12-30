const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const sync = load('sync-queue');
const plain = (value) => JSON.parse(JSON.stringify(value));
const local = 'local-0f8fad5b-d9cb-469f-a165-70867728950e';
const display = { categoryId: 'c1', categoryCode: 'GENERAL', categoryName: 'General', payable: true };
const item = (id, extra) => ({
  id,
  kind: 'timer.start',
  label: 'Start',
  path: 'timers/start',
  body: {},
  createdAt: '2026-10-17T08:00:00.000Z',
  state: 'pending',
  attempts: 0,
  ...extra,
});

test('Queued changes sync in order, local records map to server ids, and dependents wait or fail', () => {
  const start = item('a', {
    localId: local,
    userId: 'u1',
    display,
    body: { expectedActiveId: null, clientAt: '2026-10-17T08:00:00.000Z' },
  });
  const stop = item('b', {
    kind: 'timer.stop',
    path: `timers/${local}/stop`,
    body: { clientAt: '2026-10-17T09:00:00.000Z' },
  });
  let queue = [start, stop];
  assert.equal(sync.nextItem(queue).id, 'a', 'the start goes first');
  assert.equal(sync.nextItem([{ ...start, state: 'syncing' }, stop]), null, 'one change at a time');
  const done = sync.afterSuccess(queue, {}, start, 'entry-9');
  assert.deepEqual(plain(done.refs), { [local]: 'entry-9' });
  assert.equal(sync.nextItem(done.queue).id, 'b');
  assert.equal(
    sync.resolveLocal(done.queue[0], done.refs).path,
    'timers/entry-9/stop',
    'the stop now names the server entry',
  );
  assert.equal(sync.nextItem([stop, start]), null, 'a change that refers to an earlier unsynced record waits for it');
  const retried = sync.afterFailure(queue, start, { retry: true, message: 'offline' });
  assert.deepEqual(plain(retried.map((row) => [row.id, row.state, row.attempts])), [
    ['a', 'pending', 1],
    ['b', 'pending', 0],
  ]);
  const refused = sync.afterFailure(queue, start, {
    retry: false,
    message: 'Active timer changed; refresh before switching',
  });
  assert.deepEqual(plain(refused.map((row) => [row.id, row.state, row.error])), [
    ['a', 'failed', 'Active timer changed; refresh before switching'],
    ['b', 'failed', 'Waits for a change that could not sync.'],
  ]);
  assert.equal(
    sync.nextItem([{ ...start, state: 'failed' }, item('c', {})]).id,
    'c',
    'a failure does not hold up unrelated changes',
  );
  assert.deepEqual(plain(sync.queueCounts(refused)), { waiting: 0, failed: 2 });
});

test('The stored queue survives reloads, and the network decides what is retried', () => {
  assert.deepEqual(
    plain(sync.readQueue(JSON.stringify([item('a', { state: 'syncing' }), { nonsense: true }]))).map((row) => [
      row.id,
      row.state,
    ]),
    [['a', 'pending']],
    'an interrupted send is sent again; junk is dropped',
  );
  assert.deepEqual(plain(sync.readQueue('not json')), []);
  assert.equal(sync.storageKey('u1'), 'open-fieldwork.sync-queue.v1.u1');
  for (const [status, json, expected] of [
    [null, false, true],
    [503, false, true],
    [500, false, true],
    [500, true, false],
    [409, true, false],
    [400, true, false],
    [429, true, true],
  ])
    assert.equal(sync.retryable(status, json), expected, `${status} ${json}`);
  const since = Date.parse('2026-10-17T08:00:00Z');
  assert.deepEqual(
    ['2026-10-17T08:00:30Z', '2026-10-17T08:05:00Z', '2026-10-17T09:20:00Z', '2026-10-17T10:00:00Z'].map((at) =>
      sync.offlineLabel(since, Date.parse(at)),
    ),
    ['Offline for less than a minute', 'Offline for 5 min', 'Offline for 1 h 20 min', 'Offline for 2 h'],
  );
  assert.equal(sync.itemStatus(item('a', {}), false), 'Waiting to sync until online');
  assert.equal(
    sync.itemStatus(item('a', { state: 'failed', error: 'Entry was deleted' }), true),
    'Could not sync: Entry was deleted',
  );
});

test('The timer shown applies unsynced starts, switches and stops to the server timer', () => {
  const server = { id: 'entry-1', startedAt: '2026-10-17T07:00:00.000Z', categoryName: 'Driving', payable: true };
  assert.equal(sync.localTimer(server, [], 'u1'), server);
  const start = item('a', {
    localId: local,
    userId: 'u1',
    display: { ...display, jobTitle: 'Lawn mowing' },
    createdAt: '2026-10-17T08:00:00.000Z',
  });
  assert.deepEqual(
    plain(sync.localTimer(server, [start], 'u1')),
    {
      id: local,
      startedAt: '2026-10-17T08:00:00.000Z',
      categoryName: 'General',
      categoryCode: start.display.categoryCode,
      payable: true,
      job: { title: 'Lawn mowing' },
      assessment: null,
      pendingSync: true,
    },
    'a switch shows the new timer from when it was tapped',
  );
  assert.equal(sync.localTimer(server, [start], 'u2'), server, "another person's change does not apply");
  assert.equal(
    sync.localTimer(server, [start, item('b', { kind: 'timer.stop', path: `timers/${local}/stop` })], 'u1'),
    null,
    'stopped again offline',
  );
  assert.equal(
    sync.localTimer(server, [item('b', { kind: 'timer.stop', path: 'timers/entry-1/stop' })], 'u1'),
    null,
    'stopping the server timer offline',
  );
  assert.equal(
    sync.localTimer(server, [{ ...start, state: 'failed' }], 'u1'),
    server,
    'a failed start is not shown as running',
  );
});

test('Notes, files and checklist answers join the queue; uploads and saves follow their own rules', () => {
  assert.deepEqual(
    ['timer.start', 'timer.stop', 'note.create', 'checklist.save', 'file.upload', 'checklist.asset'].map(sync.stamped),
    [true, true, true, true, false, false],
    'timers, notes and answers carry the time they were made',
  );
  assert.deepEqual(['file.upload', 'checklist.asset', 'note.create'].map(sync.isUpload), [true, true, false]);
  assert.equal(sync.completePath('file.upload', 'att 1'), 'attachments/att%201/complete');
  assert.equal(sync.completePath('checklist.asset', 'a1'), 'checklist-assets/a1/complete');
  assert.deepEqual(
    [
      sync.serverIdOf('timer.start', { entry: { id: 't1' } }),
      sync.serverIdOf('note.create', { id: 'n1' }),
      sync.serverIdOf('checklist.asset', { id: 'a1', status: 'READY' }),
      sync.serverIdOf('checklist.save', null),
    ],
    ['t1', 'n1', 'a1', null],
  );
  assert.deepEqual(
    [
      sync.uploadRetry(null, 9),
      sync.uploadRetry(403, 0),
      sync.uploadRetry(503, 3),
      sync.uploadRetry(503, 4),
      sync.uploadRetry(400, 0),
    ],
    [true, true, true, false, false],
    'a lost connection always retries; an expired address or storage error a few times',
  );
  // An image kept offline gets a local id; answers that use it wait for it, then send the server's id.
  const asset = item('img', {
    kind: 'checklist.asset',
    path: 'checklist-instances/i1/assets',
    localId: local,
    instanceId: 'i1',
    body: { fieldId: 'photos', fileName: 'roof.png', size: 10, contentType: 'image/png' },
    file: { name: 'roof.png', type: 'image/png', size: 10 },
  });
  const first = item('s1', {
    kind: 'checklist.save',
    path: 'checklist-instances/i1/save',
    instanceId: 'i1',
    body: { version: 3, answers: { condition: 'Moss', photos: { assetIds: [local] } } },
  });
  assert.deepEqual(plain(sync.referencesOf(first)), [local]);
  assert.equal(sync.nextItem([asset, first]).id, 'img');
  assert.equal(sync.nextItem([{ ...asset, state: 'syncing' }, first]), null);
  const done = sync.afterSuccess([asset, first], {}, asset, 'srv-asset');
  assert.deepEqual(plain(sync.resolveLocal(first, done.refs).body.answers.photos), { assetIds: ['srv-asset'] });
  // A second save made on this device on top of the first carries the next version; failed saves are left out.
  assert.equal(sync.checklistVersion([], 'i1', 3), 3, 'nothing waiting: the version the person loaded');
  assert.equal(sync.checklistVersion([first], 'i1', 3), 4);
  assert.equal(sync.checklistVersion([{ ...first, state: 'failed' }], 'i1', 3), 3);
  assert.equal(sync.checklistVersion([first], 'other', 7), 7);
  const second = item('s2', {
    kind: 'checklist.save',
    path: 'checklist-instances/i1/save',
    instanceId: 'i1',
    body: { version: 4, answers: { condition: 'Moss; cleared' } },
  });
  assert.equal(
    plain(sync.checklistDraft([first, second], 'i1')).answers.condition,
    'Moss; cleared',
    'the form opens with the last answers saved on this device',
  );
  assert.equal(sync.checklistDraft([first, second], 'i1', ['failed']), null);
  const refused = sync.afterFailure([first, second], first, {
    retry: false,
    message: 'Checklist changed; refresh before saving',
  });
  assert.equal(
    plain(sync.checklistDraft(refused, 'i1', ['failed'])).item.error,
    'Checklist changed; refresh before saving',
  );
  // Notes and files kept offline are labelled and shown with their job until they sync.
  const note = item('n', {
    kind: 'note.create',
    path: 'jobs/j1/notes',
    jobId: 'j1',
    preview: 'Downpipe cracked',
    body: { body: 'Downpipe cracked' },
  });
  assert.equal(sync.itemStatus(note, false), 'Waiting to sync until online');
  assert.deepEqual(
    plain(sync.readQueue(JSON.stringify([note, { ...asset, state: 'syncing' }])).map((row) => [row.kind, row.state])),
    [
      ['note.create', 'pending'],
      ['checklist.asset', 'pending'],
    ],
    'an upload interrupted mid-sync is tried again',
  );
});
