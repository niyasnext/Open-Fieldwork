import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clientKey,
  clientKeys,
  importAmount,
  importBoolean,
  importInput,
  importTitle,
  propertyKey,
  readRow,
  type ImportTarget,
} from './client-import';

const headers = [
  'First name',
  'Last name',
  'Company',
  'Is Company?',
  'Email',
  'Main Phone',
  'Mobile Phone',
  'Street',
  'City',
  'State',
  'Postal Code',
  'Billing Street',
  'Billing City',
  'Billing Zip',
  'Notes',
  'Tags',
  'Archived',
  'Gate code',
];
const mapping: ImportTarget[] = [
  'firstName',
  'lastName',
  'companyName',
  'isCompany',
  'email',
  'mainPhone',
  'mobilePhone',
  'street',
  'city',
  'state',
  'postalCode',
  'billingStreet',
  'billingCity',
  'billingPostalCode',
  'notes',
  'tags',
  'archived',
  'customField',
];
const row = (values: Partial<Record<string, string>>) => headers.map((header) => values[header] ?? '');

test('A row becomes client details, a property and typed other phones and emails', () => {
  const parsed = readRow(
    headers,
    mapping,
    row({
      'First name': ' Meera ',
      'Last name': 'Sharma',
      Company: 'Sharma Studio',
      Email: 'meera@example.invalid, office@example.invalid',
      'Main Phone': '90000 11111',
      'Mobile Phone': '90000 22222',
      Street: '18 Garden  Avenue',
      City: 'Chennai',
      State: 'TN',
      'Postal Code': '600001',
      'Billing Street': 'PO Box 4',
      'Billing City': 'Chennai',
      'Billing Zip': '600002',
      Notes: 'Prefers mornings',
      Tags: 'VIP, vip ,Garden',
      Archived: 'no',
      'Gate code': '4417#',
    }),
    0,
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.client, {
    name: 'Meera Sharma',
    title: null,
    firstName: 'Meera',
    lastName: 'Sharma',
    companyName: 'Sharma Studio',
    companyNamePrimary: false,
    email: 'meera@example.invalid',
    phone: '90000 11111',
    phoneType: 'MAIN',
    otherEmails: [{ address: 'office@example.invalid', type: 'OTHER' }],
    otherPhones: [{ number: '90000 22222', type: 'MOBILE', receivesMessages: false }],
    billingAddress: 'PO Box 4\nChennai 600002',
    notes: 'Prefers mornings',
    archived: false,
  });
  // A cell holds several numbers of its type; a repeated number or address is kept once; a fax keeps its type.
  const many = readRow(
    ['Name', 'Email', 'Mobile', 'Fax', 'Main phone'],
    ['name', 'email', 'mobilePhone', 'faxPhone', 'mainPhone'],
    ['Ravi', 'ravi@example.invalid, RAVI@example.invalid', '555 0101; 555-0102', '555 0109', '555 0102'],
    1,
  );
  assert.deepEqual(
    [many.client?.phone, many.client?.phoneType, many.client?.otherPhones, many.client?.otherEmails],
    [
      '555 0102',
      'MAIN',
      [
        { number: '555 0101', type: 'MOBILE', receivesMessages: false },
        { number: '555 0109', type: 'FAX', receivesMessages: false },
      ],
      [],
    ],
  );
  assert.deepEqual(parsed.property, {
    name: '18 Garden Avenue',
    address: '18 Garden Avenue',
    city: 'Chennai, TN',
    postalCode: '600001',
    accessNotes: null,
  });
  assert.deepEqual(parsed.tags, ['VIP', 'Garden'], 'tags are de-duplicated ignoring case');
  assert.deepEqual(parsed.custom, { 'Gate code': '4417#' });
  assert.equal(
    readRow(headers, mapping, row({ 'First name': 'A', Company: 'Acme Ltd', 'Is Company?': 'TRUE' }), 1).client?.name,
    'Acme Ltd',
    'Is Company? names the client after the company',
  );
  assert.equal(readRow(headers, mapping, row({ Company: 'Acme Ltd' }), 1).client?.name, 'Acme Ltd');
});

test('Invalid rows say which column is wrong; a row without a street creates no property', () => {
  const bad = readRow(
    headers,
    mapping,
    row({ Email: 'not-an-email', Archived: 'maybe', 'Main Phone': '1'.repeat(51) }),
    3,
  );
  assert.deepEqual(
    bad.errors.map((error) => [error.column, error.message]),
    [
      [null, 'Add a name, first name, last name or company name.'],
      ['Email', '“not-an-email” is not an email address.'],
      ['Main Phone', 'A phone number has at most 50 characters.'],
      ['Archived', 'Use TRUE or FALSE (or yes/no).'],
    ],
  );
  assert.equal(bad.client, null);
  const noStreet = readRow(headers, mapping, row({ 'First name': 'Ben', City: 'Pune' }), 4);
  assert.equal(noStreet.property, null);
  assert.deepEqual(noStreet.warnings, ['No street address, so no property is created for this row.']);
});

test('Repeated clients match on name plus email, phone or billing address; properties on their address', () => {
  const base = { name: 'Meera  Sharma', email: 'MEERA@example.invalid', phone: null, billingAddress: null };
  assert.equal(clientKey(base), clientKey({ ...base, name: 'meera sharma', email: 'meera@example.invalid' }));
  assert.notEqual(clientKey(base), clientKey({ ...base, email: 'other@example.invalid' }));
  assert.equal(clientKey({ name: 'Ben', email: null, phone: '123', billingAddress: 'X' }), 'ben|123');
  assert.equal(
    propertyKey({ address: '18 Garden Avenue', city: 'Chennai', postalCode: '600001' }),
    propertyKey({ address: ' 18 garden  avenue', city: 'CHENNAI', postalCode: '600001' }),
  );
});

test('Without an email any phone finds the client; an email goes before the phones', () => {
  const phones = {
    name: 'Ben',
    email: null,
    phone: '123',
    otherPhones: [{ number: '456', type: 'MOBILE', receivesMessages: false }],
    billingAddress: 'X',
  };
  assert.deepEqual(clientKeys(phones), ['ben|123', 'ben|456']);
  assert.deepEqual(clientKeys({ ...phones, email: 'ben@example.invalid' }), ['ben|ben@example.invalid']);
  assert.deepEqual(clientKeys({ ...phones, phone: null, otherPhones: null }), ['ben|x']);
});

test('Booleans and the mapping rules', () => {
  assert.deepEqual(['TRUE', 'yes', 'Y', '1', 'false', 'No', '0', '', 'maybe'].map(importBoolean), [
    true,
    true,
    true,
    true,
    false,
    false,
    false,
    undefined,
    null,
  ]);
  const ok = { headers: ['Name', 'Email'], rows: [['A', '']], mapping: ['name', 'email'] };
  assert.equal(importInput.safeParse(ok).success, true);
  for (const [label, body] of [
    ['mapping length', { ...ok, mapping: ['name'] }],
    ['duplicate target', { ...ok, mapping: ['name', 'name'] }],
    ['no name column', { ...ok, mapping: ['email', 'ignore'] }],
    ['unnamed custom field', { headers: ['Name', ' '], rows: [['A', 'x']], mapping: ['name', 'customField'] }],
    [
      'repeated custom field heading',
      { headers: ['Name', 'Gate', 'gate'], rows: [['A', '1', '2']], mapping: ['name', 'customField', 'customField'] },
    ],
    ['too many rows', { ...ok, rows: Array.from({ length: 5001 }, () => ['A', '']) }],
  ] as const)
    assert.equal(importInput.safeParse(body).success, false, label);
  assert.equal(
    importInput.safeParse({ ...ok, mapping: ['name', 'ignore'], headers: ['Name', 'Title'] }).success,
    true,
    'ignore can repeat',
  );
});

test('Imported name parts, titles and a full name that differs from them', () => {
  const titled = ['Full name', 'Title', 'First name', 'Last name', 'Company name', 'Is company?'];
  const map: ImportTarget[] = ['name', 'title', 'firstName', 'lastName', 'companyName', 'isCompany'];
  const read = (cells: string[]) => readRow(titled, map, cells, 0);
  assert.deepEqual(
    [importTitle('Ms.'), importTitle('dr'), importTitle('MISS'), importTitle('Sir')],
    ['MS', 'DR', 'MISS', null],
  );
  // Open Fieldwork's own export: the full name is the name the parts make, so the parts are kept.
  assert.deepEqual(read(['Alder Works', 'Ms.', 'Asha', 'Rao', 'Alder Works', 'TRUE']).client, {
    name: 'Alder Works',
    title: 'MS',
    firstName: 'Asha',
    lastName: 'Rao',
    companyName: 'Alder Works',
    companyNamePrimary: true,
    email: null,
    phone: null,
    phoneType: 'MAIN',
    otherEmails: [],
    otherPhones: [],
    billingAddress: null,
    notes: null,
  });
  // A different full name stays a single name, and a title without a first or last name is dropped with a warning.
  const other = read(['Asha R.', '', 'Asha', 'Rao', '', '']);
  assert.deepEqual([other.client?.name, other.client?.firstName], ['Asha R.', undefined]);
  const company = read(['', 'Mr.', '', '', 'Alder Works', 'TRUE']);
  assert.deepEqual(
    [company.client?.name, company.client?.title, company.warnings],
    ['Alder Works', null, ['The title is kept only with a first or last name column.']],
  );
  assert.deepEqual(read(['', 'Sir', 'Asha', '', '', '']).errors, [
    { column: 'Title', message: 'Use Mr., Ms., Mrs., Miss. or Dr.' },
  ]);
  assert.deepEqual(
    read(['', '', 'x'.repeat(201), '', '', '']).errors.map((issue) => issue.column),
    ['First name'],
  );
});

test("The client's Job follow-ups setting imports with the other communication settings", () => {
  const parsed = readRow(
    ['Name', 'Quote follow-ups', 'Invoice reminders', 'Visit reminders', 'Job follow-ups'],
    ['name', 'quoteFollowups', 'invoiceFollowups', 'appointmentReminders', 'jobFollowUps'],
    ['Ravi Iyer', 'TRUE', 'yes', 'FALSE', 'no'],
    0,
  );
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(
    [
      parsed.client?.quoteFollowupsEnabled,
      parsed.client?.invoiceRemindersEnabled,
      parsed.client?.appointmentRemindersEnabled,
      parsed.client?.jobFollowUpsEnabled,
    ],
    [true, true, false, false],
  );
  const unset = readRow(['Name', 'Job follow-ups'], ['name', 'jobFollowUps'], ['Ravi Iyer', ''], 1);
  assert.equal(unset.client?.jobFollowUpsEnabled, undefined, 'an empty cell keeps the default');
});

test('Amounts read as cents; a credit or zero sets no opening balance', () => {
  for (const [text, cents] of [
    ['1250.50', 125050],
    ['1,250.5', 125050],
    ['1,23,456.00', 12345600],
    ['₹1,250', 125000],
    ['Rs. 1250', 125000],
    ['1250 INR', 125000],
    ['$ 12.05', 1205],
    ['-12', -1200],
    ['(12.50)', -1250],
    ['0', 0],
    ['0.00', 0],
  ] as const)
    assert.equal(importAmount(text), cents, text);
  for (const text of ['', '12.345', '12abc', 'abc', '1e5', '1,2,3', '--5', '12..5', '₹'])
    assert.equal(importAmount(text), null, text);
  const read = (balance: string) =>
    readRow(['Name', 'Account balance'], ['name', 'accountBalance'], ['Asha Rao', balance], 0);
  assert.deepEqual(
    [read('1,250.50').balanceCents, read('1,250.50').errors, read('1,250.50').warnings],
    [125050, [], []],
  );
  assert.deepEqual([read('').balanceCents, read('0').balanceCents], [null, null], 'empty and zero set nothing');
  assert.deepEqual(
    [read('-500').balanceCents, read('-500').warnings],
    [null, ['A credit balance is not imported; record it as a deposit on account.']],
  );
  assert.deepEqual(read('twelve').errors, [
    { column: 'Account balance', message: 'Use a number for the account balance, such as 1250.50.' },
  ]);
  assert.deepEqual(read('1000000.01').errors, [
    { column: 'Account balance', message: 'An opening balance is at most 1,000,000.00.' },
  ]);
  assert.equal(read('1000000.00').balanceCents, 100_000_000);
});
