const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const files = load('client-files');
const plain = (value) => JSON.parse(JSON.stringify(value));
const file = (kind, id, size) => ({
  kind,
  id,
  size,
  fileName: `${id}.png`,
  contentType: 'image/png',
  addedAt: '2026-10-17T05:00:00Z',
  addedBy: null,
  property: null,
  downloadPath: '',
  source: { kind: 'CLIENT', id: null, number: null, title: null, formName: null },
});

test('Files and Media Library: several chosen files make one ZIP request, within 50 files and 100 MB', () => {
  const list = [file('ATTACHMENT', 'a1', 1500), file('CHECKLIST_IMAGE', 'c1', 2048), file('ATTACHMENT', 'a2', 10)];
  const keys = [files.fileKey(list[0]), files.fileKey(list[1]), 'ATTACHMENT:gone'];
  assert.deepEqual(
    plain(files.downloadRequest(list, keys)),
    {
      body: {
        files: [
          { kind: 'ATTACHMENT', id: 'a1' },
          { kind: 'CHECKLIST_IMAGE', id: 'c1' },
        ],
      },
    },
    'a file no longer listed is left out',
  );
  assert.equal(files.chosenSummary(list, keys), '2 files · 3 KB');
  assert.deepEqual(
    [
      files.downloadRequest(list, []).error,
      files.downloadRequest(
        Array.from({ length: 51 }, (_, index) => file('ATTACHMENT', `x${index}`, 1)),
        Array.from({ length: 51 }, (_, index) => `ATTACHMENT:x${index}`),
      ).error,
      files.downloadRequest([file('ATTACHMENT', 'big', 100 * 1024 * 1024 + 1)], ['ATTACHMENT:big']).error,
    ],
    ['Choose at least one file.', 'Choose at most 50 files at a time.', 'Choose files totalling at most 100 MB.'],
  );
});

test('The ZIP is saved under the name the server gives', () => {
  assert.equal(
    files.downloadName(
      'attachment; filename="Asha-files-2026-10-17.zip"; filename*=UTF-8\'\'Ash%C3%A1%20files%202026-10-17.zip',
    ),
    'Ashá files 2026-10-17.zip',
  );
  assert.equal(files.downloadName('attachment; filename="plain.zip"'), 'plain.zip');
  assert.equal(files.downloadName(null), 'client-files.zip');
});
