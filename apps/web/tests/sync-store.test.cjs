const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { load } = require('./helpers/load.cjs');
const plain = (value) => JSON.parse(JSON.stringify(value));
const ann = 'user-ann',
  ben = 'user-ben';
const queueKey = (user) => `open-fieldwork.sync-queue.v1.${user}`;
const note = (text) => ({
  kind: 'note.create',
  label: 'Note on job #1',
  path: 'jobs/j1/notes',
  body: { body: text },
  jobId: 'j1',
  preview: text,
});
const photo = (name) => ({
  kind: 'file.upload',
  label: `File ${name}`,
  path: 'jobs/j1/attachments',
  body: { fileName: name, size: 3, contentType: 'image/png' },
  jobId: 'j1',
  file: { name, type: 'image/png', size: 3 },
});

/** The part of IndexedDB that lib/offline-files.ts uses, over a Map. */
function fileStore(files) {
  const later = (target, handler, result) => {
    target.result = result;
    setImmediate(() => target[handler]());
    return target;
  };
  return {
    open: () =>
      later({}, 'onsuccess', {
        close() {},
        transaction() {
          const transaction = {};
          const request = (result) => {
            setImmediate(() => transaction.oncomplete());
            return { result };
          };
          transaction.objectStore = () => ({
            put: (file, key) => request(void files.set(key, file)),
            get: (key) => request(files.get(key)),
            delete: (key) => request(void files.delete(key)),
          });
          return transaction;
        },
      }),
  };
}
/** One browser: its storage outlives the pages opened in it. `session` is the person the server knows it as. */
function browser({ stored = {}, room = Infinity } = {}) {
  const device = {
    storage: new Map(Object.entries(stored)),
    files: new Map(),
    room,
    session: ann,
    connected: true,
    posts: [],
    /** Holds back or replaces an answer, for one test. */
    before: async () => null,
    waiting: (user) => JSON.parse(device.storage.get(queueKey(user)) ?? '[]'),
  };
  const answer = (status, body) => new Response(JSON.stringify(body), { status });
  const globals = {
    crypto: { randomUUID },
    indexedDB: fileStore(device.files),
    localStorage: {
      getItem: (key) => device.storage.get(key) ?? null,
      setItem(key, value) {
        if (value.length > device.room) throw new Error('QuotaExceededError');
        device.storage.set(key, value);
      },
      removeItem: (key) => void device.storage.delete(key),
    },
    async fetch(url, options = {}) {
      if (!device.connected) throw new TypeError('Failed to fetch');
      const path = url.replace('/api/v1/', '');
      if (path === 'auth/me') return device.session ? answer(200, { id: device.session }) : answer(401, {});
      if (options.method === 'PUT') return (await device.before(path)) ?? new Response('');
      const body = JSON.parse(options.body);
      const changed = await device.before(path, body);
      if (changed) return changed;
      if (!device.session) return answer(401, { message: 'Unauthorized' });
      device.posts.push({ as: device.session, path, text: body.body ?? body.fileName });
      return answer(201, {
        id: `server-${device.posts.length}`,
        status: 'PENDING',
        uploadUrl: 'https://files.invalid/1',
      });
    },
  };
  /** A newly loaded page; its screens share the store of each person. */
  device.page = () => load('sync-store', globals).syncStore;
  return device;
}
const texts = (device) => device.posts.filter((post) => post.text).map((post) => post.text);

test('A change made while an earlier one is being sent is kept and sent, whichever screen is open', async () => {
  const device = browser();
  const page = device.page();
  const first = page(ann);
  first.goOffline();
  await first.submit(photo('roof.png'));
  let release;
  const slow = new Promise((resolve) => (release = resolve));
  device.before = async (path) => (path.startsWith('https://files') ? slow : null);
  const sending = first.sync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The person opens another page of the app: its screens are mounted again and ask for the store again.
  const second = page(ann);
  second.open(() => {});
  assert.deepEqual(
    plain(second.snapshot().queue.map((item) => item.state)),
    ['syncing'],
    'the new screen shows the upload in progress',
  );
  assert.deepEqual(plain(await second.submit(note('Ladder needed'))), { queued: true });
  release(null);
  await sending;
  assert.deepEqual(texts(device), ['roof.png', 'Ladder needed'], 'both reached the server, in order');
  assert.deepEqual([device.waiting(ann), device.files.size], [[], 0]);
});

test('A change that another tab stored is not overwritten', async () => {
  const device = browser();
  const one = device.page()(ann),
    two = device.page()(ann);
  one.goOffline();
  two.goOffline();
  await one.submit(note('From the first tab'));
  await two.submit(note('From the second tab'));
  await one.submit(note('And again'));
  assert.deepEqual(
    device.waiting(ann).map((item) => item.preview),
    ['From the first tab', 'From the second tab', 'And again'],
  );
});

test('Changes that an earlier version stored are sent, one that was being sent included', async () => {
  const item = (id, extra) => ({
    id,
    kind: 'note.create',
    label: 'Note on job #1',
    path: 'jobs/j1/notes',
    body: { body: id, idempotencyKey: id, clientAt: '2026-12-30T08:00:00.000Z' },
    createdAt: '2026-12-30T08:00:00.000Z',
    state: 'pending',
    attempts: 0,
    jobId: 'j1',
    preview: id,
    ...extra,
  });
  const device = browser({
    stored: {
      [queueKey(ann)]: JSON.stringify([item('a', { state: 'syncing' }), item('b', { path: 'jobs/local-1/notes' })]),
      [`${queueKey(ann)}.refs`]: JSON.stringify({ 'local-1': 'j9' }),
    },
  });
  await device.page()(ann).sync();
  assert.deepEqual(
    device.posts.map((post) => [post.text, post.path]),
    [
      ['a', 'jobs/j1/notes'],
      ['b', 'jobs/j9/notes'],
    ],
  );
});

test('When the session has ended every change waits, in order, and is sent after signing in again', async () => {
  const device = browser();
  const store = device.page()(ann);
  store.goOffline();
  await store.submit(note('One'));
  await store.submit(note('Two'));
  device.session = null;
  store.goOnline();
  await store.sync();
  assert.equal(store.snapshot().signedOut, true, 'the banner asks to sign in');
  assert.deepEqual(plain(store.snapshot().queue.map((item) => [item.state, item.attempts])), [
    ['pending', 0],
    ['pending', 0],
  ]);
  assert.deepEqual(plain(await store.submit(note('Three'))), { queued: true });
  // Someone else signs in here first: the changes are not theirs to send.
  device.session = ben;
  await store.sync();
  assert.deepEqual([device.posts.length, store.snapshot().signedOut], [0, true]);
  device.session = ann;
  let synced = 0;
  store.open((count) => (synced = count));
  await store.sync();
  assert.deepEqual([texts(device), synced, store.snapshot().signedOut], [['One', 'Two', 'Three'], 3, false]);
});

test('A session that ends in between keeps the change instead of refusing it', async () => {
  const device = browser();
  const store = device.page()(ann);
  device.session = null;
  assert.deepEqual(plain(await store.submit(note('Saved while online'))), { queued: true });
  assert.equal(store.snapshot().signedOut, true);
  // Two wait; the session ends again after the first one is sent.
  device.session = ann;
  store.open(() => {});
  store.goOffline();
  await store.submit(note('Second'));
  store.goOnline();
  device.before = async (_path, body) => {
    if (body.body === 'Second') device.session = null;
    return null;
  };
  await store.sync();
  assert.deepEqual(texts(device), ['Saved while online']);
  assert.deepEqual(plain(store.snapshot().queue.map((item) => [item.preview, item.state])), [['Second', 'pending']]);
});

test('Any other refusal still marks the change, with the reason', async () => {
  const device = browser();
  const store = device.page()(ann);
  store.goOffline();
  await store.submit(note('One'));
  await store.submit(note('Two'));
  device.before = async (_path, body) =>
    body.body === 'One' ? new Response(JSON.stringify({ message: 'Job is archived' }), { status: 409 }) : null;
  await store.sync();
  assert.deepEqual(texts(device), ['Two']);
  assert.deepEqual(plain(store.snapshot().queue.map((item) => [item.state, item.error])), [
    ['failed', 'Job is archived'],
  ]);
});

test('Signing out removes only the changes and files of the person who signs out', async () => {
  const device = browser();
  const page = device.page();
  const [annStore, benStore] = [page(ann), page(ben)];
  for (const [store, name] of [
    [annStore, 'ann.png'],
    [benStore, 'ben.png'],
  ]) {
    store.goOffline();
    await store.submit(photo(name));
  }
  await benStore.clear();
  assert.deepEqual([benStore.snapshot().queue.length, device.waiting(ben)], [0, []]);
  assert.deepEqual(
    [...device.files.values()].map((file) => file.name),
    ['ann.png'],
  );
  assert.equal(device.waiting(ann).length, 1);
  await annStore.sync();
  assert.deepEqual(texts(device), ['ann.png'], 'and the other person’s photo is still sent');
});

test('A change that does not fit in the browser’s storage is not reported as saved', async () => {
  const device = browser({ room: 700 });
  const store = device.page()(ann);
  store.goOffline();
  await store.submit(note('Fits'));
  await assert.rejects(store.submit(note('x'.repeat(700))), /no room to keep the change/);
  await assert.rejects(store.submit({ ...photo('roof.png'), preview: 'x'.repeat(700) }), /no room to keep the change/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(plain(store.snapshot().queue.map((item) => item.preview)), ['Fits']);
  assert.deepEqual([device.waiting(ann).length, device.files.size], [1, 0]);
});
