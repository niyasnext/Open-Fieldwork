const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const types = load('file-types');

test('Types from extensions, previews and the picker', () => {
  const declared = [
    'roof.JPG',
    'deck.jpeg',
    'gate.avif',
    'scan.pdf',
    'prices.csv',
    'notes.txt',
    'quote.doc',
    'quote.docx',
    'costs.xls',
    'costs.xlsx',
    'deck.ppt',
    'deck.pptx',
    'walkthrough.mp4',
    'memo.aac',
    'memo.mp3',
    'memo.wav',
  ].map((name) => types.uploadType({ name }));
  assert.deepEqual(declared, [
    'image/jpeg',
    'image/jpeg',
    'image/avif',
    'application/pdf',
    'text/csv',
    'text/plain',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'video/mp4',
    'audio/aac',
    'audio/mpeg',
    'audio/wav',
  ]);
  assert.deepEqual(
    ['page.html', 'logo.svg', 'clip.mov', 'archive.zip', 'no-extension'].map((name) => types.uploadType({ name })),
    [null, null, null, null, null],
    'not supported types',
  );
  assert.deepEqual(
    ['image/png', 'application/pdf', 'video/mp4', 'audio/wav', 'text/plain', 'application/msword'].map(
      types.previewKind,
    ),
    ['image', 'pdf', 'video', 'audio', null, null],
    'documents and text are downloaded',
  );
  assert.equal(types.attachmentAccept.split(',').length, 19);
  assert.ok(types.attachmentAccept.includes('.docx') && !types.attachmentAccept.includes('.html'));
  assert.deepEqual(
    [
      types.attachmentProblem({ name: 'a.mp4', size: 500_000_000 }),
      types.attachmentProblem({ name: 'a.mp4', size: 500_000_001 }),
    ],
    [null, 'a.mp4 is larger than 500 MB.'],
  );
});
