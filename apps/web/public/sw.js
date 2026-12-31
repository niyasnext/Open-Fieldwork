// Lets Open Fieldwork open and show what was last loaded when the device has no connection.
// Everything is network first: online, the server's answer is used (and kept); offline, the last kept copy is shown.
// Changes made offline do not pass through here: the app's sync queue holds them and sends them when the connection
// returns. Signed-in data is cleared on sign-in and sign-out ("clear-data").
const SHELL = 'open-fieldwork-shell-v1';
const DATA = 'open-fieldwork-data-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith('open-fieldwork-') && ![SHELL, DATA].includes(name))
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('message', (event) => {
  if (event.data === 'clear-data') event.waitUntil(caches.delete(DATA));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/v1/')) {
    // Sign-in state changes and public pages are never kept (the client portal and request forms work online only), and
    // the health check must reach the server to tell whether the connection is back.
    if (/^\/api\/v1\/(auth\/(login|logout)|public\/|portal\/|health$)/.test(url.pathname)) return;
    event.respondWith(networkFirst(request, DATA));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(page(request));
    return;
  }
  if (url.pathname.startsWith('/_next/') || url.pathname === '/favicon.ico')
    event.respondWith(networkFirst(request, SHELL));
});

// Pages learn when answers come from the cache because the network failed, and when it works again.
let reported = 'online';
async function report(state) {
  if (state === reported) return;
  reported = state;
  for (const client of await self.clients.matchAll({ type: 'window' }))
    client.postMessage({ type: 'open-fieldwork-connectivity', state });
}

// The web proxy answers a plain-text 500 when it cannot reach the API; the API's own errors are JSON.
const unreachable = (response) =>
  [502, 503, 504].includes(response.status) ||
  (response.status === 500 && !(response.headers.get('content-type') || '').includes('application/json'));

// A browser without room for the copy must still get the server's answer.
async function keep(name, response, ...addresses) {
  try {
    const cache = await caches.open(name);
    for (const address of addresses) await cache.put(address, response.clone());
  } catch {}
}

async function networkFirst(request, name) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    void report('offline');
    const kept = await caches.match(request);
    if (kept) return kept;
    throw error;
  }
  if (unreachable(response)) {
    void report('offline');
    return (await caches.match(request)) || response;
  }
  if (response.ok) await keep(name, response, request);
  void report('online');
  return response;
}

// Every page is the same app, so any kept page can open any address while offline.
async function page(request) {
  let response;
  try {
    response = await fetch(request);
  } catch {}
  if (response && ![502, 503, 504].includes(response.status)) {
    if (response.ok) await keep(SHELL, response, request, '/__app');
    void report('online');
    return response;
  }
  void report('offline');
  return (await caches.match(request)) || (await caches.match('/__app')) || response || Response.error();
}
