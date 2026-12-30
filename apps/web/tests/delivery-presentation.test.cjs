const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const {
  toggleDeliveryGroup,
  emailResultSummary,
  emailReviewSummary,
  deliveryActionLabel,
  deliveryReason,
  plannedDeliveryLabel,
  deliveryOutcomeLabel,
  deliveryGroupLabels,
} = load('delivery-presentation');

test('group selection adds within the run limit, reports truncation and clears only that group', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(toggleDeliveryGroup(['a'], ['a', 'b', 'c'], true, 100))), {
    selected: ['a', 'b', 'c'],
    capped: false,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(toggleDeliveryGroup(['x', 'y'], ['a', 'b', 'c'], true, 3))), {
    selected: ['x', 'y', 'a'],
    capped: true,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(toggleDeliveryGroup(['x', 'a', 'b'], ['a', 'b'], false))), {
    selected: ['x'],
    capped: false,
  });
});

test('labels state the delivery action and skip reasons plainly', () => {
  assert.equal(deliveryActionLabel('EMAIL', 1), 'Send 1 invoice email');
  assert.equal(deliveryActionLabel('EMAIL', 3), 'Send 3 invoice emails');
  assert.equal(deliveryActionLabel('PRINT', 2), 'Create print files for 2 invoices');
  assert.equal(deliveryReason('NO_EMAIL_RECIPIENTS'), 'No billing email address for this invoice');
  assert.equal(deliveryReason('UNKNOWN_CODE'), 'Not delivered');
  assert.equal(deliveryReason(null), '');
  assert.equal(plannedDeliveryLabel('ISSUE_AND_EMAIL'), 'Issue and email');
  assert.equal(deliveryOutcomeLabel('ISSUED_AND_QUEUED'), 'Issued and queued');
  assert.equal(deliveryGroupLabels.PAST_DUE, 'Past due');
});

test('email review summaries name only applicable outcomes and never call a first email a re-send', () => {
  assert.equal(
    emailReviewSummary({ issueAndEmail: 0, email: 1, remindersStarted: 1, skip: 0 }, false),
    '1 invoice never emailed before will be emailed and start its payment reminders. PDFs are not attached.',
  );
  // Files from the invoice's notes are named beside the PDF choice.
  assert.equal(
    emailReviewSummary({ issueAndEmail: 0, email: 1, remindersStarted: 0, skip: 0 }, false, 1),
    "1 invoice will be emailed again without restarting its payment reminders. The email attaches 1 file from the invoice's notes, without the PDF.",
  );
  assert.equal(
    emailReviewSummary({ issueAndEmail: 0, email: 1, remindersStarted: 0, skip: 0 }, true, 2),
    "1 invoice will be emailed again without restarting its payment reminders. The email attaches its invoice PDF and 2 files from the invoice's notes.",
  );
  assert.equal(
    emailReviewSummary({ issueAndEmail: 2, email: 3, remindersStarted: 1, skip: 1 }, true),
    '2 drafts will be issued and emailed; 1 invoice never emailed before will be emailed and start its payment reminders; 2 invoices will be emailed again without restarting their payment reminders. Each email attaches its invoice PDF. 1 invoice will be skipped.',
  );
  assert.equal(
    emailReviewSummary({ issueAndEmail: 0, email: 0, remindersStarted: 0, skip: 2 }, false),
    'Nothing will be emailed. PDFs are not attached. 2 invoices will be skipped.',
  );
});

test('email result headlines mention issued drafts and skips only when present', () => {
  assert.equal(emailResultSummary({ issuedAndQueued: 0, queued: 1, skipped: 0 }), '1 email queued.');
  assert.equal(
    emailResultSummary({ issuedAndQueued: 2, queued: 1, skipped: 1 }),
    '3 emails queued; 2 drafts issued first; 1 skipped.',
  );
});
