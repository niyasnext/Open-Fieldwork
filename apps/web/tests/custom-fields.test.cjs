const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const fields = load('custom-fields');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Values read as Yes/No, numbers, text and length × width; blanks are not shown', () => {
  assert.equal(fields.formatValue({ valueType: 'BOOLEAN' }, false), 'No');
  assert.equal(fields.formatValue({ valueType: 'BOOLEAN' }, true), 'Yes');
  assert.equal(fields.formatValue({ valueType: 'NUMBER' }, 0), '0');
  assert.equal(fields.formatValue({ valueType: 'AREA' }, { length: 30, width: 12.5 }), '30 × 12.5');
  for (const blank of [null, '']) assert.equal(fields.formatValue({ valueType: 'TEXT' }, blank), null);
});

test('Form input parses per type; empty clears; a half-entered area is refused', () => {
  assert.equal(fields.parseValue('BOOLEAN', { checked: true }), true);
  assert.equal(fields.parseValue('NUMBER', { text: ' 2.5 ' }), 2.5);
  assert.equal(fields.parseValue('NUMBER', { text: '' }), null);
  assert.throws(() => fields.parseValue('NUMBER', { text: 'two' }), /number/);
  assert.equal(fields.parseValue('TEXT', { text: '  Gate 4417 ' }), 'Gate 4417');
  assert.deepEqual(plain(fields.parseValue('AREA', { length: '30', width: '12.5' })), { length: 30, width: 12.5 });
  assert.equal(fields.parseValue('AREA', { length: ' ', width: '' }), null);
  assert.throws(() => fields.parseValue('AREA', { length: '3', width: '' }), /both/);
  assert.throws(() => fields.parseValue('AREA', { length: '-1', width: '2' }), /zero or more/);
  assert.deepEqual(plain(fields.parseOptions('Front gate\nSide lane, Back door\n\n')), [
    'Front gate',
    'Side lane',
    'Back door',
  ]);
  assert.throws(() => fields.parseOptions('Gate\ngate'), /differ/);
});

test('Only changed values are saved; defaults and unset checkboxes stay as they are', () => {
  const record = [
    { id: 'a', valueType: 'DROPDOWN', value: 'Front gate' },
    { id: 'b', valueType: 'BOOLEAN', value: null },
    { id: 'c', valueType: 'BOOLEAN', value: true },
    { id: 'd', valueType: 'AREA', value: { length: 3, width: 4 } },
    { id: 'e', valueType: 'TEXT', value: 'old' },
  ];
  assert.deepEqual(
    plain(fields.changedValues(record, { a: 'Front gate', b: false, c: true, d: { length: 3, width: 4 }, e: 'old' })),
    {},
  );
  assert.deepEqual(
    plain(fields.changedValues(record, { a: 'Side lane', b: true, c: false, d: { length: 3, width: 5 }, e: null })),
    { a: 'Side lane', b: true, c: false, d: { length: 3, width: 5 }, e: null },
  );
});

test('client-facing applies to quote and invoice fields and transferable job fields', () => {
  const allowed = ['CLIENT', 'PROPERTY', 'QUOTE', 'JOB', 'INVOICE', 'TEAM'].flatMap((target) =>
    [false, true]
      .filter((transferable) => fields.mayBeClientFacing({ target, transferable }))
      .map((transferable) => `${target}${transferable ? '+T' : ''}`),
  );
  assert.deepEqual(allowed, ['QUOTE', 'QUOTE+T', 'JOB+T', 'INVOICE', 'INVOICE+T']);
  assert.match(fields.clientFacingNote({ target: 'QUOTE', transferable: true }), /quote and invoice PDFs/);
  assert.match(fields.clientFacingNote({ target: 'JOB', transferable: true }), /invoice PDFs/);
  assert.equal(fields.transferNote.CLIENT, null);
  assert.deepEqual(
    plain(fields.targetSingular),
    { CLIENT: 'client', PROPERTY: 'property', QUOTE: 'quote', JOB: 'job', INVOICE: 'invoice', TEAM: 'team member' },
    ' added team fields (migration 082)',
  );
  assert.equal(fields.transferNote.INVOICE, null);
});

test('Only values typed on a create form are sent; defaults keep applying', () => {
  const defs = [
    { id: 'gate', valueType: 'TEXT', defaultValue: null },
    { id: 'size', valueType: 'DROPDOWN', defaultValue: 'M' },
    { id: 'dog', valueType: 'BOOLEAN', defaultValue: null },
    { id: 'crew', valueType: 'NUMBER', defaultValue: 2 },
    { id: 'lawn', valueType: 'AREA', defaultValue: null },
  ];
  const form = { 'cf-gate': '4521', 'cf-size': 'M', 'cf-crew': '3', 'cf-lawn-length': '10', 'cf-lawn-width': '4' };
  const values = fields.createdValues(
    defs,
    (name) => form[name] ?? '',
    (name) => name === 'cf-dog',
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(values)),
    { gate: '4521', dog: true, crew: 3, lawn: { length: 10, width: 4 } },
    'the default size is not sent',
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        fields.createdValues(
          defs,
          () => '',
          () => false,
        ),
      ),
    ),
    {},
    'an untouched form sends nothing',
  );
  assert.equal(fields.targetLabels.TEAM, 'Team');
});

test('A team member edit form sends changed values, including a cleared one', () => {
  const current = [
    { id: 'licence', valueType: 'TEXT', value: 'EL-4421' },
    { id: 'shirt', valueType: 'DROPDOWN', value: 'M' },
    { id: 'driver', valueType: 'BOOLEAN', value: null },
  ];
  const form = { 'cf-licence': '', 'cf-shirt': 'L' };
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        fields.enteredValues(
          current,
          (name) => form[name] ?? '',
          () => false,
        ),
      ),
    ),
    { licence: null, shirt: 'L' },
    'clearing a value is sent; an unticked box with no value stays unset',
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        fields.enteredValues(
          current,
          (name) => ({ 'cf-licence': 'EL-4421', 'cf-shirt': 'M' })[name] ?? '',
          () => false,
        ),
      ),
    ),
    {},
    'an unchanged form sends nothing',
  );
});

test('field dialogs name the record with the right article', () => {
  assert.deepEqual(['INVOICE', 'CLIENT', 'TEAM', 'JOB'].map(fields.addFieldLabel), [
    'Add an invoice field',
    'Add a client field',
    'Add a team member field',
    'Add a job field',
  ]);
});
