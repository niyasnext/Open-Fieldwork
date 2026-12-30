const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const mentions = load('note-mentions');
const plain = (value) => JSON.parse(JSON.stringify(value));
const people = [
  { id: 'u1', name: 'Asha Rao', role: 'OFFICE' },
  { id: 'u2', name: 'Ravi Kumar', role: 'FIELD' },
  { id: 'u3', name: 'Mira', role: 'ADMIN' },
];

test('Typing @ suggests teammates and @admins, and picking one writes "@Name "', () => {
  assert.deepEqual(plain(mentions.mentionQuery('Call @as', 8)), { start: 5, query: 'as' });
  assert.deepEqual(plain(mentions.mentionQuery('@Asha R', 7)), { start: 0, query: 'Asha R' });
  assert.equal(mentions.mentionQuery('email me@home', 13), null, 'an @ inside a word is not a mention');
  assert.equal(mentions.mentionQuery('no mention', 10), null);
  assert.equal(mentions.mentionQuery('Hi @Mira ', 9), null, 'a picked name followed by a space closes the suggestions');
  assert.deepEqual(
    plain(mentions.insertMention('Hi @mi', 6, 'Mira')),
    { text: 'Hi @Mira ', caret: 9 },
    'a space follows at the end',
  );
  assert.deepEqual(plain(mentions.suggestions(people, 'ra').people.map((row) => row.name)), [
    'Asha Rao',
    'Ravi Kumar',
    'Mira',
  ]);
  assert.deepEqual(
    [
      mentions.suggestions(people, 'adm').admins,
      mentions.suggestions(people, 'x').admins,
      mentions.suggestions(people, '').admins,
    ],
    [true, false, true],
  );
  assert.deepEqual(plain(mentions.insertMention('Call @as today', 8, 'Asha Rao')), {
    text: 'Call @Asha Rao today',
    caret: 14,
  });
});

test('The note sends the people still named and @admins; receipts read correctly', () => {
  const chosen = [people[0], people[1], people[0]];
  assert.deepEqual(plain(mentions.mentionsInText('@Asha Rao please check, @admins FYI', chosen)), {
    mentionUserIds: ['u1'],
    mentionAdmins: true,
  });
  assert.deepEqual(plain(mentions.mentionsInText('nobody', chosen)), { mentionUserIds: [], mentionAdmins: false });
  const row = (name, readAt = null) => ({ userId: name, name, viaAdmins: false, readAt });
  assert.equal(mentions.readReceipt([]), '');
  assert.equal(mentions.readReceipt([row('Asha')]), 'Not read yet');
  assert.equal(mentions.readReceipt([row('Asha', '2026-10-18T08:00:00Z')]), 'Read by Asha');
  assert.equal(
    mentions.readReceipt([row('Asha', '2026-10-18T08:00:00Z'), row('Ravi', '2026-10-18T09:00:00Z')]),
    'Read by everyone',
  );
  assert.equal(
    mentions.readReceipt([row('Asha', '2026-10-18T08:00:00Z'), row('Ravi'), row('Mira', '2026-10-18T09:00:00Z')]),
    'Read by Asha and Mira',
  );
  assert.equal(mentions.mentionHref({ kind: 'INVOICE', id: 'i1', label: '', clientName: null }), '/invoices/i1');
});
