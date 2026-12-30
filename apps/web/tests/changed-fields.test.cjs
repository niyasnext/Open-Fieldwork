const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { changedFields } = load('changed-fields');

test('only the fields a person changed are saved', () => {
  const opened = {
    name: 'Evergreen',
    email: null,
    phone: '555-0100',
    website: 'https://old.example.invalid',
    businessHours: { mon: { from: '08:00', to: '17:00' }, tue: null },
    keepAddressPrivate: false,
  };
  const form = {
    name: 'Evergreen',
    email: '',
    phone: '',
    website: 'https://new.example.invalid',
    businessHours: { tue: null, mon: { to: '17:00', from: '08:00' } },
    keepAddressPrivate: false,
  };
  assert.deepEqual({ ...changedFields(form, opened) }, { phone: '', website: 'https://new.example.invalid' });
});

test('a changed switch, a cleared object and a field the record did not have are saved', () => {
  assert.deepEqual(
    { ...changedFields({ on: false, hours: null, country: 'GB' }, { on: true, hours: { mon: null } }) },
    { on: false, hours: null, country: 'GB' },
  );
});
