const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const signatures = load('job-signatures');

test('A drawn or PNG signature of at most 1 MiB is accepted', () => {
  assert.equal(signatures.signatureFileProblem({ type: 'image/png', size: 4096 }), null);
  assert.equal(
    signatures.signatureFileProblem({ type: 'image/jpeg', size: 4096 }),
    'Use a drawn signature or a PNG image.',
  );
  assert.equal(
    signatures.signatureFileProblem({ type: 'image/png', size: 1024 * 1024 + 1 }),
    'The signature image must be at most 1 MiB.',
  );
  assert.equal(signatures.signatureFileProblem({ type: 'image/png', size: 0 }), 'The signature image is empty.');
  assert.equal(signatures.MAX_SIGNATURE_BYTES, 1024 * 1024);
});
