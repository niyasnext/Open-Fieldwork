const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { acceptanceLabel, editRemovesApproval, changedAfterApproval } = load('quote-approval');

test('acceptance wording follows how the client approved', () => {
  assert.equal(
    acceptanceLabel({ acceptanceMethod: 'PORTAL_TYPED_NAME', typedName: 'Larch Office' }),
    'Approved in the client portal by Larch Office',
  );
  assert.equal(acceptanceLabel({ acceptanceMethod: 'STAFF_RECORDED', typedName: null }), 'Approval recorded by staff');
  assert.equal(
    acceptanceLabel({ acceptanceMethod: 'RECORDED_BEFORE_VERSIONING' }),
    'Approved before version history was kept',
  );
});

test('only a standing approval needs acknowledgement, and the portal explains a removed one', () => {
  assert.equal(
    editRemovesApproval({ status: 'APPROVED', acceptanceRemoved: false, acceptance: { version: 1, acceptedAt: 'x' } }),
    true,
  );
  assert.equal(editRemovesApproval({ status: 'APPROVED', acceptanceRemoved: true, acceptance: null }), false);
  assert.equal(editRemovesApproval({ status: 'DRAFT', acceptance: null }), false);
  assert.equal(changedAfterApproval({ status: 'APPROVED', versions: [] }), true);
  assert.equal(changedAfterApproval({ status: 'APPROVED', versions: [{ version: 1 }] }), false);
  assert.equal(changedAfterApproval({ status: 'AWAITING_RESPONSE', versions: [] }), false);
  assert.equal(changedAfterApproval({ status: 'APPROVED' }), false, 'older payloads without versions stay quiet');
});
