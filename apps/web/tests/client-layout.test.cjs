const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const layout = load('client-layout');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Customize view: the client page order, cleaned, moved and reset', () => {
  const standard = ['billing', 'properties', 'contacts', 'notes', 'schedule', 'treatments', 'customFields', 'work'];
  assert.deepEqual([plain(layout.clientLayout(null)), plain(layout.clientLayout('nonsense'))], [standard, standard]);
  assert.deepEqual(
    plain(layout.clientLayout(['work', 'notes', 'work', 'secret', 42])),
    ['work', 'notes', 'billing', 'properties', 'contacts', 'schedule', 'treatments', 'customFields'],
    'saved first, repeats and unknowns dropped, the rest added',
  );
  assert.deepEqual(plain(layout.moveSection(standard, 'notes', -1)), [
    'billing',
    'properties',
    'notes',
    'contacts',
    'schedule',
    'treatments',
    'customFields',
    'work',
  ]);
  assert.deepEqual(
    [plain(layout.moveSection(standard, 'billing', -1)), plain(layout.moveSection(standard, 'work', 1))],
    [standard, standard],
    'the ends stay',
  );
  assert.deepEqual(
    [layout.isDefaultLayout(standard), layout.isDefaultLayout(layout.moveSection(standard, 'work', -1))],
    [true, false],
  );
  assert.equal(layout.clientLayoutKey('u1'), 'open-fieldwork.clientLayout.u1');
});
