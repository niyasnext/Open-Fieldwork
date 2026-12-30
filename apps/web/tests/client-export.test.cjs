const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const exporting = load('client-export');
const importing = load('client-import');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Export Client Information: the export path for a format and the chosen tags', () => {
  assert.equal(exporting.exportPath('csv', []), 'client-exports/csv');
  assert.equal(exporting.exportPath('vcard', ['t1', 't2', 't1', '']), 'client-exports/vcard?tagIds=t1%2Ct2');
});

test('Every heading of an export is matched by the client import (Created date is read, not imported)', () => {
  const headings = [
    'Full name',
    'Email',
    'Main phone',
    'Billing street',
    'Notes',
    'Tags',
    'Lead source',
    'Archived',
    'Quote follow-ups',
    'Invoice reminders',
    'Visit and assessment reminders',
    'Created date',
    'Property name',
    'Street',
    'City',
    'Postal code',
    'Access notes',
  ];
  const mapping = plain(importing.suggestMapping(headings));
  assert.deepEqual(
    mapping.map((item) => item.target),
    [
      'name',
      'email',
      'mainPhone',
      'billingStreet',
      'notes',
      'tags',
      'leadSource',
      'archived',
      'quoteFollowups',
      'invoiceFollowups',
      'appointmentReminders',
      'ignore',
      'propertyName',
      'street',
      'city',
      'postalCode',
      'accessNotes',
    ],
  );
  assert.equal(mapping[11].note, 'Open Fieldwork records when each client is added.');
});
