const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const imports = load('client-import');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('CSV cells may be quoted with delimiters, line breaks and doubled quotes; blank rows keep their place', () => {
  const text = '﻿Name,Notes\r\n"Sharma, Meera","Line one\nsaid ""hi"""\r\n\r\n,\nBen,\n';
  assert.deepEqual(plain(imports.parseDelimited(text, ',')), [
    ['Name', 'Notes'],
    ['Sharma, Meera', 'Line one\nsaid "hi"'],
    [''],
    ['', ''],
    ['Ben', ''],
  ]);
  const { sheet } = imports.readSpreadsheet('a.csv', 'Name\nA\n\nB\n\n\n', 12);
  assert.deepEqual(
    plain(sheet.rows),
    [['A'], [''], ['B']],
    'blank rows between clients stay (row numbers match); trailing ones go',
  );
  assert.equal(
    imports.readSpreadsheet('a.csv', '\nName\nA', 8).problem,
    'The first row must hold the column headings.',
  );
  assert.deepEqual(plain(imports.parseDelimited('a\tb\n1\t2', '\t')), [
    ['a', 'b'],
    ['1', '2'],
  ]);
  assert.deepEqual(plain(imports.parseDelimited('a|b\n1|2', '|')), [
    ['a', 'b'],
    ['1', '2'],
  ]);
});

test('A file is read as UTF-8, or as Windows-1252 when it is not valid UTF-8', async () => {
  const file = (name, bytes) => ({ name, size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer });
  const text = '\uFEFFName;City\nZoë Łuć;Köln\n';
  const utf8 = await imports.readSpreadsheetFile(file('a.csv', Buffer.from(text, 'utf8')));
  assert.deepEqual(plain(utf8.sheet), { headers: ['Name', 'City'], rows: [['Zoë Łuć', 'Köln']] });
  // é, ü and the euro sign as one byte each.
  const bytes = [...Buffer.from('Name;City\nJos'), 0xe9, ...Buffer.from(';Z'), 0xfc, ...Buffer.from('rich '), 0x80];
  const windows = await imports.readSpreadsheetFile(file('a.csv', bytes));
  assert.deepEqual(plain(windows.sheet), { headers: ['Name', 'City'], rows: [['José', 'Zürich €']] });
});

test('The file type picks the delimiter; the headings of a .csv or .txt file decide between several', () => {
  assert.equal(imports.delimiterFor('clients.CSV', 'Name,Email\na;b;c;d,x'), ',', 'only the headings count');
  assert.equal(imports.delimiterFor('clients.csv', 'Name;Email\nA;a@example.invalid'), ';');
  assert.equal(imports.delimiterFor('clients.csv', 'Name\tEmail'), '\t');
  assert.equal(imports.delimiterFor('clients.csv', 'Name'), ',');
  assert.equal(imports.delimiterFor('clients.csv', '"Name; first; last",Email'), ',', 'not inside quotes');
  assert.equal(imports.delimiterFor('clients.csv', '"Client\nname";Email'), ';', 'a heading of two lines');
  assert.equal(imports.delimiterFor('clients.tsv', 'a,b'), '\t');
  assert.equal(imports.delimiterFor('clients.psv', 'a,b'), '|');
  assert.equal(imports.delimiterFor('clients.txt', 'Name\tEmail\tPhone'), '\t');
});

test('Files that cannot be imported say why', () => {
  assert.match(imports.readSpreadsheet('a.csv', 'x', 3 * 1024 * 1024).problem, /2\.5 MB/);
  assert.equal(imports.readSpreadsheet('a.csv', '', 0).problem, 'The file is empty.');
  assert.equal(
    imports.readSpreadsheet('a.csv', 'Name,Email\n', 11).problem,
    'The file has a heading row but no clients.',
  );
  const big = 'Name\n' + Array.from({ length: 5001 }, (_, i) => `C${i}`).join('\n');
  assert.match(imports.readSpreadsheet('a.csv', big, big.length).problem, /5,001 rows/);
  const { sheet } = imports.readSpreadsheet('a.csv', ' Name ,Email\nA\nB,b@example.invalid,extra', 40);
  assert.deepEqual(
    plain(sheet),
    {
      headers: ['Name', 'Email', ''],
      rows: [
        ['A', '', ''],
        ['B', 'b@example.invalid', 'extra'],
      ],
    },
    'short rows are padded and headings trimmed',
  );
});

test('Headings are matched automatically; each field once; unknown and unsupported columns are ignored with a reason', () => {
  const suggested = imports.suggestMapping([
    'First Name',
    'Last name',
    'Company',
    'E-mail',
    'Phone',
    'Mobile',
    'Address Line 1',
    'Zip Code',
    'Billing Zip',
    'Tags',
    'Title',
    'Account Balance',
    'Gate code',
    'Email',
    'Receives automatic quote follow-ups?',
  ]);
  assert.deepEqual(
    suggested.map((item) => item.target),
    [
      'firstName',
      'lastName',
      'companyName',
      'email',
      'mainPhone',
      'mobilePhone',
      'street',
      'postalCode',
      'billingPostalCode',
      'tags',
      'title',
      'accountBalance',
      'ignore',
      'ignore',
      'quoteFollowups',
    ],
  );
  assert.equal(suggested[10].note, null, 'the Title column of a client export is imported');
  assert.equal(suggested[11].note, null, 'the account balance is imported as an opening balance');
  assert.match(suggested[12].note, /Not matched/);
  assert.equal(suggested[13].note, '“E-mail” is already imported as email.');
});

test('Review filters, labels and the summary sentence', () => {
  const items = [
    { status: 'NEW_CLIENT', warnings: [] },
    { status: 'SAME_CLIENT', warnings: [] },
    { status: 'EXISTING_CLIENT', warnings: ['x'] },
    { status: 'INVALID', warnings: [] },
  ];
  assert.deepEqual(
    plain(imports.reviewFilters.map(([filter]) => imports.filterItems(items, filter).length)),
    [4, 1, 1, 1, 1, 1],
  );
  assert.equal(
    imports.summaryLine({ newClients: 1, newProperties: 1, existingClients: 0 }),
    '1 new client and 1 property',
  );
  assert.equal(
    imports.summaryLine({ newClients: 1200, newProperties: 2, existingClients: 3 }),
    '1,200 new clients and 2 properties (3 clients are already in Open Fieldwork)',
  );
  assert.equal(imports.targetLabel('customField'), 'Add as a client text field');
  assert.equal(imports.targetLabel('billingPostalCode'), 'Billing postal or ZIP code');
});

test('The sample file maps fully and shows one client on two rows', () => {
  const { sheet, problem } = imports.readSpreadsheet('sample.csv', imports.sampleCsv, imports.sampleCsv.length);
  assert.equal(problem, null);
  assert.equal(sheet.rows.length, 3);
  assert.ok(imports.suggestMapping(sheet.headers).every((item) => item.target !== 'ignore'));
  assert.deepEqual(plain(sheet.rows.slice(0, 2).map((row) => row[0] + ' ' + row[1])), ['Meera Sharma', 'Meera Sharma']);
  assert.ok(
    !/@(?!.*example\.invalid)/.test(imports.sampleCsv.replace(/@[a-z.]*example\.invalid/g, '')),
    'sample emails use example.invalid',
  );
});

test('A "Job follow-ups" column maps to the client setting, as the export names it', () => {
  assert.deepEqual(
    imports.suggestMapping(['Job follow-ups', 'Job follow-up emails']).map((item) => item.target),
    ['jobFollowUps', 'ignore'],
  );
});

test('Balance headings map to the opening balance field', () => {
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(imports.suggestMapping(['Account balance', 'Opening Balance']).map((item) => item.target)),
    ),
    ['accountBalance', 'ignore'],
  );
  assert.equal(imports.targetLabel('accountBalance'), 'Account balance (opening balance)');
});
