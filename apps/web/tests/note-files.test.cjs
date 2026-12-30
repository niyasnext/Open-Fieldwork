const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const notes = load('notes');
const files = load('client-files');
const plain = (value) => JSON.parse(JSON.stringify(value));
const png = (name, size = 1000) => ({ name, type: 'image/png', size });

test('Files for a note are the supported types of up to 500 MB, at most 10 on a note', () => {
  assert.equal(notes.noteFilesProblem([], 0), null);
  assert.equal(
    notes.noteFilesProblem([png('gate.png'), { name: 'walkthrough.mp4', type: 'video/mp4', size: 500_000_000 }], 8),
    null,
    'exactly 500 MB and exactly ten files',
  );
  assert.equal(
    notes.noteFilesProblem(
      [
        { name: 'notes.txt', type: 'text/plain', size: 10 },
        { name: 'quote.docx', type: '', size: 10 },
      ],
      0,
    ),
    null,
    'text and Word',
  );
  assert.deepEqual(
    [
      notes.noteFilesProblem([{ name: 'run.exe', type: 'application/x-msdownload', size: 10 }], 0),
      notes.noteFilesProblem([{ name: 'photo.heic', type: 'image/heic', size: 10 }], 0),
      notes.noteFilesProblem([png('blank.png', 0)], 0),
      notes.noteFilesProblem([{ name: 'scan.pdf', type: 'application/pdf', size: 500_000_001 }], 0),
      notes.noteFilesProblem([png('a.png'), png('b.png')], 9),
      notes.noteFilesProblem([png('a.png')], 10),
    ],
    [
      'run.exe is not a supported file. Use a photo, MP4 video, AAC, MP3 or WAV audio, PDF, Word, Excel or PowerPoint file, CSV or text.',
      'photo.heic is not a supported file. Use a photo, MP4 video, AAC, MP3 or WAV audio, PDF, Word, Excel or PowerPoint file, CSV or text.',
      'blank.png is empty.',
      'scan.pdf is larger than 500 MB.',
      'A note has at most 10 files. Choose up to 1 more.',
      'A note has at most 10 files.',
    ],
  );
});

test('Note files open inline or save through the private attachment route; saving says how many arrived', () => {
  assert.deepEqual(
    [notes.noteFilePath({ id: 'f 1' }, true), notes.noteFilePath({ id: 'f1' }, false)],
    ['attachments/f%201/download?inline=1', 'attachments/f1/download'],
  );
  assert.deepEqual(
    [notes.isImage({ contentType: 'image/webp' }), notes.isImage({ contentType: 'application/pdf' })],
    [true, false],
  );
  assert.deepEqual(
    [
      notes.noteSavedMessage(0, 0),
      notes.noteSavedMessage(1, 1),
      notes.noteSavedMessage(3, 3),
      notes.noteSavedMessage(1, 3),
      notes.noteSavedMessage(0, 2),
    ],
    [
      'Note added.',
      'Note added with 1 file.',
      'Note added with 3 files.',
      'Note added with 1 of 3 files.',
      'Note added with 0 of 2 files.',
    ],
  );
});

test("In the client's Files and media, a note file names its record and links to it", () => {
  const file = (source) => ({
    id: 'x',
    kind: 'ATTACHMENT',
    fileName: 'x.png',
    contentType: 'image/png',
    size: 1,
    addedAt: '2026-10-17T05:00:00Z',
    addedBy: null,
    property: null,
    downloadPath: 'attachments/x/download',
    source: { id: null, number: null, title: null, formName: null, ...source },
  });
  const sample = [
    file({ kind: 'CLIENT', note: true }),
    file({ kind: 'REQUEST', id: 'r1', title: 'Hedges', note: true }),
    file({ kind: 'QUOTE', id: 'q1', number: 7, title: 'Spring clean-up', note: true }),
    file({ kind: 'JOB', id: 'j1', number: 4, title: null, note: true }),
    file({ kind: 'INVOICE', id: 'i1', number: 12, title: 'Hedges', note: true }),
    file({ kind: 'JOB', id: 'j1', number: 4, title: 'Roof', note: false }),
  ];
  assert.deepEqual(sample.map(files.sourceLabel), [
    'Client · note',
    'Request “Hedges” · note',
    'Quote #7 · Spring clean-up · note',
    'Job #4 · note',
    'Invoice #12 · Hedges · note',
    'Job #4 · Roof',
  ]);
  assert.deepEqual(sample.map(files.sourceHref), [
    null,
    '/requests/r1',
    '/quotes/q1',
    '/jobs/j1',
    '/invoices/i1',
    '/jobs/j1',
  ]);
  assert.deepEqual(plain(files.sourceOptions.map((option) => option.value)), [
    '',
    'CLIENT',
    'REQUEST',
    'QUOTE',
    'JOB',
    'INVOICE',
  ]);
  const filtered = files.filterFiles(
    sample,
    { ...files.noFilters, source: 'INVOICE' },
    new Date('2026-10-17T06:00:00Z'),
  );
  assert.deepEqual(
    filtered.map((item) => item.source.id),
    ['i1'],
  );
  assert.deepEqual(
    files
      .filterFiles(sample, { ...files.noFilters, search: 'spring' }, new Date('2026-10-17T06:00:00Z'))
      .map((item) => item.source.kind),
    ['QUOTE'],
  );
});

test('Export files: a note with five or more files offers them as an emailed ZIP', () => {
  assert.equal(notes.EXPORT_MIN_FILES, 5);
  assert.deepEqual(
    [4, 5, 10].map((count) =>
      notes.canExportFiles(Array.from({ length: count }, (_, index) => ({ id: String(index) }))),
    ),
    [false, true, true],
  );
  assert.equal(
    notes.exportedMessage({ count: 6, to: 'office@example.invalid' }),
    '6 files are being emailed to office@example.invalid as a ZIP.',
  );
});
