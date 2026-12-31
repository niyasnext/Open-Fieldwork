const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
const origin = 'http://localhost:3100';

/** The service worker with a fake network and cache; `request` answers as the browser would get it. */
function worker({ network, full = false }) {
  const handlers = {},
    kept = new Map(),
    messages = [];
  const address = (request) => new URL(typeof request === 'string' ? request : request.url, origin).href;
  vm.runInNewContext(source, {
    URL,
    Response,
    fetch: (request) => network(request),
    caches: {
      open: async () => ({
        async put(request, response) {
          if (full) throw new Error('QuotaExceededError');
          kept.set(address(request), response);
        },
      }),
      match: async (request) => kept.get(address(request))?.clone(),
    },
    self: {
      location: { origin },
      clients: { matchAll: async () => [{ postMessage: (message) => messages.push(message.state) }] },
      addEventListener: (type, handler) => (handlers[type] = handler),
    },
  });
  const request = async (url, mode = 'cors') => {
    let answer;
    handlers.fetch({ request: { url: origin + url, method: 'GET', mode }, respondWith: (value) => (answer = value) });
    return (await answer).text();
  };
  return { request, kept, messages, address };
}

test('A full browser storage never replaces an answer from the network', async () => {
  const { request, kept } = worker({ full: true, network: async () => new Response('fresh') });
  assert.equal(await request('/api/v1/jobs/1'), 'fresh');
  assert.equal(await request('/_next/static/app.js'), 'fresh');
  assert.equal(await request('/jobs/1', 'navigate'), 'fresh');
  assert.equal(kept.size, 0);
});

test('Without a connection, or with the server away, the last kept copy is shown', async () => {
  let network = async () => new Response('fresh');
  const { request, messages } = worker({ network: (value) => network(value) });
  await request('/api/v1/jobs/1');
  await request('/jobs', 'navigate');
  for (const away of [
    async () => {
      throw new TypeError('Failed to fetch');
    },
    async () => new Response('Bad gateway', { status: 502 }),
  ]) {
    network = away;
    assert.equal(await request('/api/v1/jobs/1'), 'fresh');
    assert.equal(await request('/jobs', 'navigate'), 'fresh');
    assert.equal(await request('/schedule', 'navigate'), 'fresh', 'any kept page opens every address');
  }
  assert.deepEqual(messages, ['offline']);
  // Only when nothing was kept does the person see that the server is away.
  const empty = worker({ network: async () => new Response('Bad gateway', { status: 502 }) });
  assert.equal(await empty.request('/jobs', 'navigate'), 'Bad gateway');
});
