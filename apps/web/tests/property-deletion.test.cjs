const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const deletion = load('property-deletion');

test('The confirmation says what goes with the property and that it cannot be undone', () => {
  assert.equal(
    deletion.propertyDeletionCopy('Cabin', { contacts: 0, customFieldValues: 0 }),
    'Delete “Cabin” permanently? No requests, quotes, jobs or invoices use it. This cannot be undone.',
  );
  assert.equal(
    deletion.propertyDeletionCopy('Cabin', { contacts: 1, customFieldValues: 1 }),
    'Delete “Cabin” permanently, with its link to 1 contact and 1 custom field value? No requests, quotes, jobs or invoices use it. This cannot be undone.',
  );
  assert.equal(
    deletion.propertyDeletionCopy('Cabin', { contacts: 2, customFieldValues: 0 }),
    'Delete “Cabin” permanently, with its links to 2 contacts? No requests, quotes, jobs or invoices use it. This cannot be undone.',
  );
});
