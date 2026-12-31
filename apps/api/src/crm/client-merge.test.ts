import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergedFields, mergeInput, optedOut } from './client-merge';

const empty = { email: null, phone: null, billingAddress: null, notes: null, leadSourceId: null, contacts: [] };

test('Merge duplicate clients: the primary keeps its values and fills its empty ones', () => {
  const secondary = {
    email: 'a.rao@example.invalid',
    phone: '555 0100',
    billingAddress: '1 Example Road',
    notes: 'Prefers mornings',
    leadSourceId: 'lead-1',
  };
  assert.deepEqual(mergedFields(empty, secondary), {
    fill: {
      email: 'a.rao@example.invalid',
      phone: '555 0100',
      billingAddress: '1 Example Road',
      notes: 'Prefers mornings',
      leadSourceId: 'lead-1',
    },
    contact: null,
    keptNotes: null,
  });
  const primary = {
    email: 'asha@example.invalid',
    phone: '(555) 0100',
    billingAddress: '2 Example Road',
    notes: 'Gate code 4417',
    leadSourceId: 'lead-2',
    contacts: [],
  };
  assert.deepEqual(
    mergedFields(primary, secondary),
    { fill: {}, contact: { email: 'a.rao@example.invalid', phone: null }, keptNotes: 'Prefers mornings' },
    'a different email is kept as a contact (the same phone in another format is not), different notes as a note',
  );
  assert.deepEqual(
    mergedFields(
      { ...primary, notes: ' Prefers mornings ', contacts: [{ email: 'A.RAO@example.invalid ', phone: null }] },
      secondary,
    ),
    { fill: {}, contact: null, keptNotes: null },
    'an email a contact already has and the same notes are not repeated',
  );
  assert.deepEqual(mergedFields({ ...primary, phone: '555 0199' }, { ...secondary, email: null, notes: '  ' }), {
    fill: {},
    contact: { email: null, phone: '555 0100' },
    keptNotes: null,
  });
  assert.deepEqual(
    mergedFields({ ...empty, phone: '555 0199' }, secondary).contact,
    { email: null, phone: '555 0100' },
    'a filled email is not kept again, a different phone is',
  );
});

test('Only the emails a merged address opted out of are turned off; nothing is turned on', () => {
  const on = {
    quoteFollowupsEnabled: true,
    invoiceRemindersEnabled: true,
    appointmentRemindersEnabled: true,
    jobFollowUpsEnabled: true,
  };
  const email = 'a.rao@example.invalid';
  assert.deepEqual(optedOut({ ...on, email }), {});
  assert.deepEqual(optedOut({ ...on, email, invoiceRemindersEnabled: false, jobFollowUpsEnabled: false }), {
    invoiceRemindersEnabled: false,
    jobFollowUpsEnabled: false,
  });
  assert.deepEqual(optedOut({ ...on, email: null, invoiceRemindersEnabled: false }), {}, 'no address, no choice');
});

test('A merge names exactly one other client', () => {
  assert.equal(mergeInput.safeParse({ secondaryClientId: 'client-1' }).success, true);
  assert.equal(mergeInput.safeParse({}).success, false);
  assert.equal(mergeInput.safeParse({ secondaryClientId: 'client-1', extra: true }).success, false);
});

test("A primary without link tags takes the secondary's, together; one with tags keeps its own", () => {
  const secondary = {
    email: null,
    phone: null,
    billingAddress: null,
    notes: null,
    leadSourceId: null,
    utmSource: 'facebook',
    utmMedium: null,
    utmCampaign: 'summer_sale',
    utmTerm: null,
    utmContent: null,
  };
  assert.deepEqual(mergedFields(empty, secondary).fill, { utmSource: 'facebook', utmCampaign: 'summer_sale' });
  assert.deepEqual(
    mergedFields({ ...empty, utmMedium: 'email' }, secondary).fill,
    {},
    "the primary's own first visit stands",
  );
});
