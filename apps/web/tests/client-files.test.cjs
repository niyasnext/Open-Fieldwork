const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const files = load('client-files');
const plain = (value) => JSON.parse(JSON.stringify(value));
const house = { id: 'p1', name: 'Main house', address: '12 Lake Road, Pune' };
const shed = { id: 'p2', name: 'Annex', address: '3 Hill Street' };
const sample = [
  {
    id: 'c1',
    kind: 'ATTACHMENT',
    fileName: 'site-survey.pdf',
    contentType: 'application/pdf',
    size: 2048,
    addedAt: '2026-10-16T05:00:00Z',
    addedBy: 'Asha Office',
    source: { kind: 'CLIENT', id: null, number: null, title: null, formName: null },
    property: null,
    downloadPath: 'attachments/c1/download',
  },
  {
    id: 'j1',
    kind: 'ATTACHMENT',
    fileName: 'roof.jpg',
    contentType: 'image/jpeg',
    size: 300000,
    addedAt: '2026-09-01T05:00:00Z',
    addedBy: 'Ravi Field',
    source: { kind: 'JOB', id: 'job-1', number: 14, title: 'Roof repair', formName: null },
    property: house,
    downloadPath: 'attachments/j1/download',
  },
  {
    id: 'a1',
    kind: 'CHECKLIST_IMAGE',
    fileName: 'gate.png',
    contentType: 'image/png',
    size: 5_500_000,
    addedAt: '2026-10-10T05:00:00Z',
    addedBy: 'Ravi Field',
    source: { kind: 'REQUEST', id: 'req-1', number: null, title: 'Hedge trim', formName: 'Site check' },
    property: shed,
    downloadPath: 'checklist-assets/a1/download',
  },
];
const now = new Date('2026-10-17T06:00:00Z');
const ids = (list) => list.map((file) => file.id);

test('Files and media: each file names its source, opens privately and saves separately', () => {
  assert.deepEqual(sample.map(files.sourceLabel), [
    'Client',
    'Job #14 · Roof repair',
    'Request “Hedge trim” · Site check form',
  ]);
  assert.deepEqual(sample.map(files.sourceHref), [null, '/jobs/job-1', '/requests/req-1']);
  assert.deepEqual(sample.map(files.previewPath), [
    'attachments/c1/download?inline=1',
    'attachments/j1/download?inline=1',
    'checklist-assets/a1/download',
  ]);
  assert.deepEqual(sample.map(files.savePath), [
    'attachments/c1/download',
    'attachments/j1/download',
    'checklist-assets/a1/download?download=1',
  ]);
  assert.deepEqual(sample.map(files.fileType), ['PDF', 'IMAGE', 'IMAGE']);
  assert.deepEqual(
    sample.map((file) => files.fileSize(file.size)),
    ['2 KB', '293 KB', '5.2 MB'],
  );
  assert.deepEqual(plain(files.propertyOptions(sample)), [shed, house]);
});

test('Files and media: search matches linked details and every filter must match', () => {
  const none = files.noFilters;
  assert.deepEqual(ids(files.filterFiles(sample, none, now)), ['c1', 'j1', 'a1']);
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, search: 'roof' }, now)), ['j1'], 'file and job names');
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, search: '#14' }, now)), ['j1'], 'the job number');
  assert.deepEqual(
    ids(files.filterFiles(sample, { ...none, search: 'hed CHECK' }, now)),
    ['a1'],
    'partial words of the request and form',
  );
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, search: 'lake' }, now)), ['j1'], 'the property address');
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, source: 'CLIENT' }, now)), ['c1']);
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, type: 'IMAGE' }, now)), ['j1', 'a1']);
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, type: 'PDF', source: 'JOB' }, now)), []);
  assert.deepEqual(
    ids(files.filterFiles(sample, { ...none, propertyId: 'p2' }, now)),
    ['a1'],
    'client files have no property',
  );
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, added: '7' }, now)), ['c1']);
  assert.deepEqual(ids(files.filterFiles(sample, { ...none, added: '30' }, now)), ['c1', 'a1']);
  assert.deepEqual(
    [files.filtering(none), files.filtering({ ...none, search: ' ' }), files.filtering({ ...none, added: '365' })],
    [false, false, true],
  );
});

test('Files and media: the viewer steps through the shown files, and uploads are checked first', () => {
  assert.deepEqual(
    [
      files.stepFile(sample, 'c1', 1).id,
      files.stepFile(sample, 'c1', -1).id,
      files.stepFile(sample, 'a1', 1).id,
      files.stepFile(sample, 'zz', 1),
    ],
    ['j1', 'a1', 'c1', null],
  );
  assert.equal(files.uploadProblem({ name: 'a.pdf', type: 'application/pdf', size: 10 }), null);
  // Word, video and other supported types up to 500 MB; the extension decides the type.
  assert.deepEqual(
    [
      files.uploadProblem({ name: 'notes.docx', size: 10 }),
      files.uploadProblem({ name: 'walkthrough.mp4', size: 500_000_000 }),
    ],
    [null, null],
  );
  assert.deepEqual(
    [
      files.uploadProblem({ name: 'page.html', size: 10 }),
      files.uploadProblem({ name: 'empty.png', size: 0 }),
      files.uploadProblem({ name: 'big.mp4', size: 500_000_001 }),
    ],
    [
      'page.html is not a supported file. Use a photo, MP4 video, AAC, MP3 or WAV audio, PDF, Word, Excel or PowerPoint file, CSV or text.',
      'empty.png is empty.',
      'big.mp4 is larger than 500 MB.',
    ],
  );
  const typed = (contentType) => files.fileType({ contentType });
  assert.deepEqual(
    [
      'image/avif',
      'video/mp4',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'audio/mpeg',
      'text/csv',
    ].map(typed),
    ['IMAGE', 'VIDEO', 'PDF', 'WORD', 'EXCEL', 'OTHER', 'OTHER'],
  );
  assert.deepEqual(
    plain(files.typeOptions.map((option) => option.label)),
    ['All file types', 'Images', 'Videos', 'PDFs', 'Word', 'Excel', 'Other'],
    'the file type filter',
  );
});
