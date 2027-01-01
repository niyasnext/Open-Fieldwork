const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const layout = load('client-layout');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Customize view: the client page order, cleaned, moved and reset', () => {
  const standard = ['work', 'schedule', 'billing', 'properties', 'contacts', 'notes', 'treatments', 'customFields'];
  assert.deepEqual([plain(layout.clientLayout(null)), plain(layout.clientLayout('nonsense'))], [standard, standard]);
  assert.deepEqual(
    plain(layout.clientLayout(['contacts', 'notes', 'contacts', 'secret', 42])),
    ['contacts', 'notes', 'work', 'schedule', 'billing', 'properties', 'treatments', 'customFields'],
    'saved first, repeats and unknowns dropped, the rest added',
  );
  assert.deepEqual(plain(layout.moveSection(standard, 'notes', -1)), [
    'work',
    'schedule',
    'billing',
    'properties',
    'notes',
    'contacts',
    'treatments',
    'customFields',
  ]);
  assert.deepEqual(
    [plain(layout.moveSection(standard, 'work', -1)), plain(layout.moveSection(standard, 'customFields', 1))],
    [standard, standard],
    'the ends stay',
  );
  assert.deepEqual(
    [layout.isDefaultLayout(standard), layout.isDefaultLayout(layout.moveSection(standard, 'work', 1))],
    [true, false],
  );
  assert.equal(layout.clientLayoutKey('u1'), 'open-fieldwork.clientLayout.u1');
});
