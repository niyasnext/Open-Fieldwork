const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const email = load('email-attachments');
const plain = (value) => JSON.parse(JSON.stringify(value));
const MB = 1024 * 1024;
const files = [
  {
    id: 'a',
    noteId: 'n1',
    fileName: 'front.png',
    contentType: 'image/png',
    size: 2 * MB,
    createdAt: '2026-10-18T07:00:00.000Z',
    sentToClientAt: null,
    linked: false,
  },
  {
    id: 'b',
    noteId: 'n2',
    fileName: 'gate.png',
    contentType: 'image/png',
    size: 7 * MB,
    createdAt: '2026-10-18T07:00:00.000Z',
    sentToClientAt: '2026-10-18T08:00:00.000Z',
    linked: true,
  },
  {
    id: 'c',
    noteId: 'n1',
    fileName: 'plan.pdf',
    contentType: 'application/pdf',
    size: 900,
    createdAt: '2026-10-18T07:00:00.000Z',
    sentToClientAt: null,
    linked: false,
  },
];

test('Everything attached counts toward 10 MB together, the PDF only when ticked', () => {
  const options = { files, pdfBytes: MB };
  assert.equal(email.attachedBytes(options, [], false), 0);
  assert.equal(email.attachedBytes(options, ['a', 'c'], false), 2 * MB + 900);
  assert.equal(email.attachedBytes(options, ['a', 'c'], true), 3 * MB + 900);
  assert.equal(email.attachedBytes({ files, pdfBytes: null }, ['a'], true), 2 * MB, 'an unavailable PDF adds nothing');
  assert.deepEqual(plain(email.sizeState(3 * MB, 10 * MB)), { level: 'ok', label: '3.0 MB of 10.0 MB', percent: 30 });
  assert.equal(email.sizeState(9.5 * MB, 10 * MB).level, 'near', 'the size approaching 10 MB is shown');
  assert.deepEqual(plain(email.sizeState(11 * MB, 10 * MB)), {
    level: 'over',
    label: '11.0 MB of 10.0 MB',
    percent: 100,
  });
});

test('Choices keep the listed order; sizes and origins read plainly', () => {
  assert.deepEqual(plain(email.toggledFiles(files, ['c'], 'a', true)), ['a', 'c']);
  assert.deepEqual(plain(email.toggledFiles(files, ['a', 'c'], 'a', false)), ['c']);
  assert.deepEqual(
    [email.fileSize(900), email.fileSize(12 * 1024), email.fileSize(1.4 * MB)],
    ['900 B', '12 KB', '1.4 MB'],
  );
  const day = (iso) => iso.slice(0, 10);
  assert.equal(email.fileNote(files[0], day), 'internal until sent');
  assert.equal(email.fileNote(files[1], day), 'from a linked note · sent to the client 2026-10-18');
});

test('"Select a File": files from the computer are kept on a note of the record, fit the email and are ticked', () => {
  assert.deepEqual(
    [email.uploadNoteText('QUOTE'), email.uploadNoteText('INVOICE'), email.uploadNoteText('JOB')],
    ['Files added for the quote email', 'Files added for the invoice email', 'Files added for the job follow-up email'],
  );
  assert.deepEqual(
    [
      email.roomForFiles(10, []),
      email.roomForFiles(10, ['a', 'b']),
      email.roomForFiles(
        10,
        Array.from({ length: 10 }, (_, i) => String(i)),
      ),
    ],
    [10, 8, 0],
  );
  assert.equal(email.uploadProblem(2, 2), null);
  assert.equal(email.uploadProblem(3, 2), 'This email can take 2 more files.');
  assert.equal(email.uploadProblem(2, 1), 'This email can take 1 more file.');
  assert.equal(email.uploadProblem(1, 0), 'This email already has the most files it can take. Leave one out first.');
  assert.deepEqual(
    plain(email.withUploaded(['a', 'b'], ['c', 'a'])),
    ['a', 'b', 'c'],
    'already chosen files keep their place',
  );
});
