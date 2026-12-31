const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const deliverability = load('email-deliverability');

test('Bounces and complaints are worded for people, and the setup line says where feedback stands', () => {
  assert.equal(deliverability.feedbackDetail('BOUNCE', 'PERMANENT/General'), 'Permanent bounce (general)');
  assert.equal(deliverability.feedbackDetail('BOUNCE', 'TRANSIENT/MailboxFull'), 'Temporary bounce (mailbox full)');
  assert.equal(deliverability.feedbackDetail('BOUNCE', null), 'Bounce');
  assert.equal(deliverability.feedbackDetail('COMPLAINT', 'abuse'), 'Spam complaint (abuse)');
  assert.equal(deliverability.feedbackDetail('COMPLAINT', 'complaint'), 'Spam complaint');
  assert.equal(deliverability.feedbackDetail('COMPLAINT', 'not-spam'), 'Reported as not spam');
  assert.equal(deliverability.feedbackDetail('DELIVERY', null), 'Delivered to the mailbox server');
  assert.equal(deliverability.communicationFeedbackNote([]), null);
  assert.equal(
    deliverability.communicationFeedbackNote([
      {
        kind: 'BOUNCE',
        detail: 'PERMANENT/General',
        recipients: ['gone@example.invalid'],
        occurredAt: '2026-10-20T10:00:00.000Z',
      },
      { kind: 'COMPLAINT', detail: 'abuse', recipients: [], occurredAt: '2026-10-20T11:00:00.000Z' },
    ]),
    'Permanent bounce (general): gone@example.invalid · Spam complaint (abuse): a recipient',
  );
  assert.match(
    deliverability.communicationErrorText('RECIPIENT_SUPPRESSED'),
    /Settings → Email replies and delivery, then retry/,
  );
  assert.match(deliverability.communicationErrorText('RECIPIENT_NOT_ALLOWED'), /allowed for testing/);
  assert.match(deliverability.communicationErrorText('RELAY_RECIPIENT_NOT_ACCEPTED'), /refused every recipient/);
  assert.equal(deliverability.refusedNote([]), null);
  assert.equal(
    deliverability.refusedNote(['gone@example.invalid']),
    'Not delivered to gone@example.invalid: the mail server refused this address. Check it on the client.',
  );
  assert.match(deliverability.communicationErrorText('DELIVERED_NOT_RECORDED'), /^Sent, but .* may arrive twice.$/);
  assert.equal(
    deliverability.communicationErrorText('CLIENT_EMAIL_CHANGED'),
    'CLIENT_EMAIL_CHANGED',
    'other codes are unchanged',
  );
  assert.match(
    deliverability.feedbackSetup({ configured: false, topics: 0, subscription: null }),
    /not set up yet.*SES_FEEDBACK_TOPIC_ARNS/,
  );
  assert.equal(
    deliverability.feedbackSetup({ configured: true, topics: 1, subscription: null }),
    'Listening on 1 SNS topic; no subscription has been confirmed yet.',
  );
  assert.equal(
    deliverability.feedbackSetup({
      configured: true,
      topics: 2,
      subscription: { state: 'CONFIRMED', at: '2026-10-20T10:00:00.000Z' },
    }),
    'Listening on 2 SNS topics; the subscription is confirmed.',
  );
  assert.match(
    deliverability.feedbackSetup({
      configured: true,
      topics: 1,
      subscription: { state: 'UNSUBSCRIBED', at: '2026-10-20T10:00:00.000Z' },
    }),
    /removed at SNS/,
  );
  assert.deepEqual(
    { ...deliverability.suppressionReasonLabels },
    { HARD_BOUNCE: 'Bounced', COMPLAINT: 'Marked as spam' },
  );
});
