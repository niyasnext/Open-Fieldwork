const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const { load } = require('./helpers/load.cjs');

function client(response, fetch = async () => response) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/api.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, Intl, Date, Map, Set, Error, fetch };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

test('directory pagination uses total header instead of counting only visible rows', async () => {
  const api = client(
    new Response(JSON.stringify([{ id: 'a' }, { id: 'b' }]), {
      headers: { 'content-type': 'application/json', 'x-total-count': '67' },
    }),
  );
  const result = await api.apiCollection('clients?limit=2&offset=10');
  assert.equal(result.total, 67);
  assert.equal(result.items.length, 2);
});

test('a list that must be complete reads every page', async () => {
  const rows = Array.from({ length: 5 }, (_, id) => ({ id: String(id) })),
    asked = [];
  const load = (total, limit) => {
    const api = client(null, async (path) => {
      asked.push(path);
      const offset = Number(new URL(path, 'http://localhost').searchParams.get('offset') ?? 0);
      return new Response(JSON.stringify(rows.slice(offset, offset + limit)), {
        headers: { 'content-type': 'application/json', 'x-total-count': String(total) },
      });
    });
    return api.apiAll('visits?from=a');
  };
  assert.deepEqual(
    Array.from(await load(5, 2), (row) => row.id),
    ['0', '1', '2', '3', '4'],
  );
  assert.deepEqual(asked, [
    '/api/v1/visits?from=a',
    '/api/v1/visits?from=a&offset=2',
    '/api/v1/visits?from=a&offset=4',
  ]);
  assert.equal((await load(9, 5)).length, 5, 'rows removed while reading do not keep it waiting');
});

test('array endpoints without pagination metadata retain their actual count', async () => {
  const api = client(new Response(JSON.stringify([{ id: 'a' }]), { headers: { 'content-type': 'application/json' } }));
  const result = await api.apiCollection('tags');
  assert.equal(result.total, 1);
});

test('validation responses retain actionable field errors for edit forms', async () => {
  const api = client(
    new Response(
      JSON.stringify({
        message: 'Validation failed',
        errors: { fieldErrors: { email: ['Invalid email'] }, formErrors: [] },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    ),
  );
  await assert.rejects(
    api.save('clients/client-id', { email: 'invalid' }, 'PATCH'),
    (error) => error.status === 400 && error.message === 'email: Invalid email',
  );
});

test('unauthorized calls remain errors instead of appearing as an empty directory', async () => {
  const api = client(
    new Response(JSON.stringify({ message: 'Unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await assert.rejects(api.apiCollection('clients'), (error) => error.status === 401);
});

test('a lost connection and a restarting server are told apart from a refusal', async () => {
  const failure = async (response) => {
    const api = client(response);
    const error = await api.api('jobs/job-id').catch((error) => error);
    return api.outOfReach(error);
  };
  assert.equal(await failure(new Response('Bad gateway', { status: 502 })), true);
  assert.equal(await failure(new Response('{"message":"Job not found"}', { status: 404 })), false);
  assert.equal(await failure(new Response('{"message":"Unexpected"}', { status: 500 })), false);
});

test('a server that cannot be reached is explained in plain words, not as a refusal', async () => {
  const api = client(null, async () => {
    throw new TypeError('Failed to fetch');
  });
  for (const attempt of [api.api('clients'), api.save('clients', {}), api.reachServer('/api/v1/clients')])
    await assert.rejects(
      attempt,
      (error) =>
        error.message === 'The server could not be reached. Check your connection and try again.' &&
        api.outOfReach(error) &&
        !(error instanceof api.ApiError),
    );
});

test('the workspace hears that the session has ended, and whether something was being saved', async () => {
  const { api, save, onSessionEnded } = load('api', {
    fetch: async () =>
      new Response(JSON.stringify({ message: 'Session expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
  });
  const heard = [];
  const stop = onSessionEnded((saving) => heard.push(saving));
  await assert.rejects(api('clients'), { message: 'Your session has ended. Sign in again.' });
  await assert.rejects(save('clients', {}), { message: 'Your session has ended. Sign in again, then save once more.' });
  assert.deepEqual(heard, [false, true]);

  // A wrong password is refused the same way, and says nothing about a session.
  await assert.rejects(save('auth/login', {}), { message: 'Session expired' });
  await assert.rejects(save('auth/login/mfa', {}), { message: 'Session expired' });
  stop();
  await assert.rejects(api('portal/quotes'), { message: 'Session expired' });
  assert.deepEqual(heard, [false, true]);
});

test('an amount in a field has two decimals when it has any', () => {
  const { amountField } = client();
  assert.deepEqual([18000, 19440, 5, 0, -5050].map(amountField), ['180', '194.40', '0.05', '0', '-50.50']);
});
