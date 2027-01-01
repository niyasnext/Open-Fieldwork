const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { emptyWork, emptyClients } = load('empty-list');

const kinds = ['requests', 'quotes', 'jobs', 'invoices'];

test('An empty list of a new company says what is missing and what to do', () => {
  for (const kind of kinds) {
    const empty = emptyWork(kind, { filtered: false, creates: true, field: false });
    assert.equal(empty.title, `No ${kind} yet`);
    assert.match(empty.text, /^(Create|What clients ask for)/);
  }
  assert.deepEqual(
    { ...emptyClients({ filtered: false, archived: false, edits: true }) },
    {
      title: 'No clients yet',
      text: 'Add a client, then create their requests, quotes and jobs.',
    },
  );
});

test('People who cannot add a record are not told to', () => {
  for (const kind of kinds)
    assert.equal(
      emptyWork(kind, { filtered: false, creates: false, field: false }).text,
      `Your company’s ${kind} appear here.`,
    );
  assert.equal(
    emptyWork('jobs', { filtered: false, creates: false, field: true }).text,
    'Jobs you are assigned to appear here.',
  );
  assert.equal(
    emptyClients({ filtered: false, archived: false, edits: false }).text,
    'Your company’s clients appear here.',
  );
});

test('Only a list with a search or filter suggests another one', () => {
  assert.equal(emptyWork('quotes', { filtered: true, creates: true, field: false }).title, 'No matching quotes');
  assert.match(emptyClients({ filtered: true, archived: true, edits: true }).text, /filter/);
  assert.equal(emptyClients({ filtered: false, archived: true, edits: true }).title, 'No archived clients');
});
