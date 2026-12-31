const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const hub = load('client-hub');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Defaults, tabs and how a client approves', () => {
  assert.deepEqual(plain(hub.clientHubFlags.map((flag) => flag.label)), [
    'Menu visibility',
    'Require client signatures',
    'Clients can request changes',
    'Show scheduled time for appointments',
  ]);
  assert.deepEqual(
    [
      hub.hubOn(null, 'portalChangeRequests'),
      hub.hubOn({ portalChangeRequests: false }, 'portalChangeRequests'),
      hub.hubOn({}, 'portalRequireSignature'),
    ],
    [true, false, true],
    'a setting never saved is on',
  );
  assert.deepEqual(
    [plain(hub.portalTabs(null)), plain(hub.portalTabs({ portalQuotesInvoicesMenu: false }))],
    [
      ['overview', 'quotes', 'invoices', 'requests'],
      ['overview', 'requests'],
    ],
  );
  // Required: a name, and a drawing when drawing; not required: nothing, or a name if typed.
  assert.deepEqual(
    [hub.approvalBody(true, 'type', '  ', null).error, hub.approvalBody(true, 'draw', 'Asha', null).error],
    ['Type your full name.', 'Draw your signature and choose Use drawing, or choose to type your name.'],
  );
  assert.deepEqual(
    plain(hub.approvalBody(true, 'type', ' Asha Rao ', 'data:image/png;base64,AA==').body),
    { name: 'Asha Rao' },
    'a typed signature sends no drawing',
  );
  assert.deepEqual(plain(hub.approvalBody(true, 'draw', 'Asha Rao', 'data:image/png;base64,AA==').body), {
    name: 'Asha Rao',
    signature: 'data:image/png;base64,AA==',
  });
  assert.deepEqual(
    [plain(hub.approvalBody(false, 'type', '', null).body), plain(hub.approvalBody(false, 'type', 'Asha', null).body)],
    [{}, { name: 'Asha' }],
  );
});

test('a refused answer to a quote that was sent again is recognized', () => {
  const refusal = (status, body) => Object.assign(new Error('Refused'), { status, body });
  assert.deepEqual(
    [
      hub.isQuoteUpdated(refusal(409, { code: 'QUOTE_UPDATED' })),
      hub.isQuoteUpdated(refusal(409, { code: 'TERMS_ACCEPTANCE_REQUIRED' })),
      hub.isQuoteUpdated(refusal(400, { code: 'QUOTE_UPDATED' })),
      hub.isQuoteUpdated(refusal(409, null)),
      hub.isQuoteUpdated(null),
    ],
    [true, false, false, false, false],
  );
});

test('client hub lists open visits soonest first, then the rest most recent first', () => {
  const visit = (id, startAt, status = 'SCHEDULED') => ({ id, startAt, status });
  const visits = [
    visit('dec', '2026-12-25T08:30:00.000Z'),
    visit('done', '2026-10-01T04:30:00.000Z', 'COMPLETED'),
    visit('nov', '2026-11-02T10:30:00.000Z'),
    visit('cancelled', '2026-10-10T04:30:00.000Z', 'CANCELLED'),
    visit('today', '2026-10-19T04:30:00.000Z', 'IN_PROGRESS'),
  ];
  assert.deepEqual(plain(hub.portalVisitOrder(visits).map((item) => item.id)), [
    'today',
    'nov',
    'dec',
    'cancelled',
    'done',
  ]);
  assert.deepEqual(
    visits.map((item) => item.id),
    ['dec', 'done', 'nov', 'cancelled', 'today'],
    'the list it was given is unchanged',
  );
});
