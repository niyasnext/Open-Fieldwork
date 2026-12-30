const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const actions = load('client-actions');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Choices become add and remove lists, and the result says how many changed', () => {
  assert.deepEqual(plain(actions.tagChanges({ a: 'ADD', b: '', c: 'REMOVE', d: 'ADD' })), {
    add: ['a', 'd'],
    remove: ['c'],
  });
  assert.deepEqual(plain(actions.tagChanges({})), { add: [], remove: [] });
  assert.deepEqual(
    [
      { clients: 3, updated: 2 },
      { clients: 1, updated: 1 },
      { clients: 1, updated: 0 },
      { clients: 4, updated: 0 },
    ].map(actions.tagEditMessage),
    [
      'Tags updated on 2 clients.',
      'Tags updated on 1 client.',
      'No change: the client already had those tags.',
      'No change: the clients already had those tags.',
    ],
  );
});

test('The confirmation names what goes with the client', () => {
  const none = { properties: 0, contacts: 0, tags: 0, portalLinks: 0, customFieldValues: 0 };
  assert.equal(
    actions.clientDeletionCopy('Ash Lane', none),
    'Delete “Ash Lane” permanently? They have no requests, quotes, jobs, invoices, payments or deposits. This cannot be undone.',
  );
  assert.equal(
    actions.clientDeletionCopy('Ash Lane', {
      properties: 1,
      contacts: 2,
      tags: 1,
      portalLinks: 1,
      customFieldValues: 3,
    }),
    'Delete “Ash Lane” permanently, with their 1 property, 2 contacts, 1 tag link, 1 client hub link and 3 custom field values? They have no requests, quotes, jobs, invoices, payments or deposits. This cannot be undone.',
  );
  assert.equal(
    actions.clientDeletionCopy('Ash Lane', { ...none, properties: 2, contacts: 1 }),
    'Delete “Ash Lane” permanently, with their 2 properties and 1 contact? They have no requests, quotes, jobs, invoices, payments or deposits. This cannot be undone.',
  );
});

test('The summary lists the kept clients with their records', () => {
  assert.equal(
    actions.bulkDeleteMessage({
      deleted: [
        { id: '1', name: 'A' },
        { id: '2', name: 'B' },
      ],
      kept: [],
    }),
    'Deleted 2 clients.',
  );
  assert.equal(
    actions.bulkDeleteMessage({
      deleted: [{ id: '1', name: 'A' }],
      kept: [{ id: '3', name: 'Larch', blockers: ['2 quotes', '1 job'], message: '' }],
    }),
    'Deleted 1 client. Kept 1 client with records: Larch (2 quotes, 1 job).',
  );
  assert.equal(
    actions.bulkDeleteMessage({
      deleted: [],
      kept: [
        { id: '3', name: 'Larch', blockers: ['1 invoice'] },
        { id: '4', name: 'Cedar', blockers: ['1 deposit'] },
      ],
    }),
    'No clients were deleted. Kept 2 clients with records: Larch (1 invoice); Cedar (1 deposit).',
  );
});

test('The header checkbox reflects the rows chosen on this page', () => {
  assert.deepEqual(
    [
      actions.pageSelection([], ['a', 'b']),
      actions.pageSelection(['a'], ['a', 'b']),
      actions.pageSelection(['b', 'a', 'z'], ['a', 'b']),
      actions.pageSelection(['z'], ['a', 'b']),
      actions.pageSelection(['a'], []),
    ],
    ['none', 'some', 'all', 'none', 'none'],
  );
});

test('The client and active contacts with an email can be chosen', () => {
  const client = {
    name: 'Ash Lane',
    email: 'ash@example.invalid',
    contacts: [
      { id: 'c1', name: 'Bea', email: 'bea@example.invalid', role: 'Property manager', active: true },
      { id: 'c2', name: 'Cal', email: null, active: true },
      { id: 'c3', name: 'Dee', email: 'dee@example.invalid', active: false },
      { id: 'c4', name: 'Eve', email: 'eve@example.invalid', isBillingContact: true },
    ],
  };
  assert.deepEqual(
    plain(actions.emailRecipientChoices(client)).map((choice) => [
      choice.key,
      choice.email,
      choice.contactId,
      choice.role,
    ]),
    [
      ['client', 'ash@example.invalid', null, 'Client'],
      ['c1', 'bea@example.invalid', 'c1', 'Property manager'],
      ['c4', 'eve@example.invalid', 'c4', 'Billing contact'],
    ],
  );
  assert.deepEqual(plain(actions.emailRecipientChoices({ name: 'No mail', email: null })), []);
});

test('The request names the recipients and trims the text', () => {
  assert.deepEqual(plain(actions.emailRequest(['client', 'c4'], ' Gate code ', ' New code is 2468. ')), {
    body: { subject: 'Gate code', message: 'New code is 2468.', includeClient: true, contactIds: ['c4'] },
  });
  assert.deepEqual(plain(actions.emailRequest(['c1'], 'Hi', 'There')), {
    body: { subject: 'Hi', message: 'There', includeClient: false, contactIds: ['c1'] },
  });
  assert.deepEqual(
    [
      actions.emailRequest([], 'a', 'b'),
      actions.emailRequest(['client'], ' ', 'b'),
      actions.emailRequest(['client'], 'a', '  '),
    ].map((result) => result.error),
    ['Choose at least one recipient.', 'Enter a subject.', 'Enter a message.'],
  );
  assert.equal(
    actions.emailQueuedMessage(['ash@example.invalid']),
    'Email queued for ash@example.invalid in the local test mailbox.',
  );
  assert.equal(
    actions.emailQueuedMessage(['a@example.invalid', 'b@example.invalid']),
    'Email queued for 2 recipients in the local test mailbox.',
  );
});
