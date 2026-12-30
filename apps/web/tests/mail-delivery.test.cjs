const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const mail = load('mail-delivery');

test('Screens say what happens to a message, by how email leaves this Open Fieldwork installation', () => {
  assert.equal(mail.getMailDelivery(), 'LOCAL_MAILPIT', 'local until the session says otherwise');
  assert.equal(
    `Statement ${mail.mailQueued()} with the PDF attached.`,
    'Statement queued for the local test mailbox with the PDF attached.',
    'local wording is unchanged',
  );
  assert.equal(`queued.${mail.mailNotDelivered()}`, 'queued. It is not delivered to the customer.');
  mail.setMailDelivery('SMTP_RELAY');
  assert.equal(
    `Statement ${mail.mailQueued()} with the PDF attached.`,
    'Statement queued to send with the PDF attached.',
  );
  assert.deepEqual(
    [mail.mailNotDelivered(), mail.mailOnly(), mail.mailVia(), mail.mailCapture(), mail.mailCaptured()],
    ['', '', 'by email', 'sending', 'sent'],
  );
  assert.equal(mail.mailWhere(), 'They are sent through your email provider.');
  mail.setMailDelivery('DISABLED');
  assert.deepEqual(
    [mail.mailQueued(), mail.mailNotDelivered('client'), mail.mailOnly()],
    ['queued; email is not set up yet', ' Nothing is sent until email is set up.', ' (email is not set up yet)'],
  );
  mail.setMailDelivery('something else');
  assert.equal(mail.getMailDelivery(), 'LOCAL_MAILPIT', 'anything unknown reads as local');
  assert.equal(mail.mailNotDelivered('client'), ' It is not delivered to the client.');
  assert.deepEqual(
    [mail.mailFor(), mail.mailQueuedTo('a@example.invalid')],
    ['for the local test mailbox', 'queued for a@example.invalid in the local test mailbox'],
  );
  assert.deepEqual(
    [
      mail.mailFor('SMTP_RELAY'),
      mail.mailQueuedTo('a@example.invalid', 'SMTP_RELAY'),
      mail.mailQueuedTo('a@example.invalid', 'DISABLED'),
    ],
    [
      'to send to the client',
      'queued to send to a@example.invalid',
      'queued for a@example.invalid; email is not set up yet',
    ],
  );
});
