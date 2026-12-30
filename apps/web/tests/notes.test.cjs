const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const notes = load('notes');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('A linked note names and links the record it was written on', () => {
  const sources = [
    { kind: 'CLIENT', id: 'c1', number: null, title: null },
    { kind: 'REQUEST', id: 'r1', number: null, title: 'Hedges' },
    { kind: 'REQUEST', id: 'r2', number: null, title: null },
    { kind: 'QUOTE', id: 'q1', number: 12, title: 'Hedges' },
    { kind: 'JOB', id: 'j1', number: 4, title: 'Hedges' },
  ];
  assert.deepEqual(sources.map(notes.noteSourceLabel), [
    'Client',
    'Request “Hedges”',
    'Request',
    'Quote #12',
    'Job #4',
  ]);
  assert.deepEqual(sources.map(notes.noteSourceHref), [
    '/clients/c1',
    '/requests/r1',
    '/requests/r2',
    '/quotes/q1',
    '/jobs/j1',
  ]);
  assert.deepEqual([notes.noteSourceLabel(null), notes.noteSourceHref(null)], ['Earlier work', null]);
});

test('Every record but an invoice offers linking; the request trims the note', () => {
  assert.deepEqual(
    ['CLIENT', 'REQUEST', 'QUOTE', 'JOB', 'INVOICE'].map((kind) => !!notes.linkHint(kind)),
    [true, true, true, true, false],
  );
  assert.deepEqual(plain(notes.noteRequest('CLIENT', 'c1', '  Gate code 2468  ', false)), {
    body: { entityType: 'CLIENT', entityId: 'c1', body: 'Gate code 2468', linked: false },
  });
  assert.deepEqual(
    plain(notes.noteRequest('INVOICE', 'i1', 'Pays by cheque', true)),
    { body: { entityType: 'INVOICE', entityId: 'i1', body: 'Pays by cheque' } },
    'an invoice note has nothing to link to',
  );
  assert.deepEqual(
    [
      notes.noteRequest('QUOTE', 'q1', '   ', true).error,
      notes.noteRequest('QUOTE', 'q1', 'x'.repeat(10001), true).error,
    ],
    ['Write a note first.', 'A note is at most 10,000 characters.'],
  );
});

test('Linked to related: places per record, the note line and the request', () => {
  assert.deepEqual(plain(notes.downstreamOf.QUOTE), ['JOB', 'INVOICE']);
  assert.deepEqual(
    [
      notes.linkSummary('CLIENT', { linked: true, linkedTo: ['REQUEST', 'QUOTE', 'JOB', 'INVOICE'] }),
      notes.linkSummary('CLIENT', { linked: true, linkedTo: ['QUOTE', 'JOB'] }),
      notes.linkSummary('JOB', { linked: false, linkedTo: [] }),
      notes.linkSummary('INVOICE', { linked: true, linkedTo: [] }),
      notes.linkSummary('REQUEST', { linked: true }),
    ],
    ['', 'Linked to quotes and jobs', 'Not linked', '', ''],
    'everywhere says nothing; an invoice has nothing to link',
  );
  assert.deepEqual(
    [
      plain(notes.togglePlace('CLIENT', ['JOB'], 'QUOTE')),
      plain(notes.togglePlace('CLIENT', ['QUOTE', 'JOB'], 'QUOTE')),
    ],
    [['QUOTE', 'JOB'], ['JOB']],
    'kept in record order',
  );
  assert.deepEqual(plain(notes.noteRequest('CLIENT', 'c1', 'Gate code', ['QUOTE'])), {
    body: { entityType: 'CLIENT', entityId: 'c1', body: 'Gate code', linkedTo: ['QUOTE'] },
  });
});
