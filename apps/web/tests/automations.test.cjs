const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const auto = load('automations');
const plain = (value) => JSON.parse(JSON.stringify(value));
const options = {
  tags: [{ id: 'vip', name: 'VIP' }],
  products: [{ id: 'fert', name: 'Lawn fertiliser' }],
  quoteStatuses: ['AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'],
  invoiceStatuses: ['DUE', 'PAID'],
  maxDays: 90,
};

test('Conditions, actions, runs and results read in plain words', () => {
  assert.deepEqual(
    [
      auto.conditionText({ type: 'STATUS', op: 'IS', value: 'AWAITING_RESPONSE' }, options),
      auto.conditionText({ type: 'CLIENT_TAG', op: 'EXCLUDES', tagId: 'vip' }, options),
      auto.conditionText({ type: 'LINE_ITEM', op: 'INCLUDES', productId: 'gone', productName: 'Old service' }, options),
      auto.conditionText({ type: 'CLIENT_TAG', op: 'INCLUDES', tagId: 'gone' }, options),
    ],
    [
      'Status is Awaiting response',
      'Client tag is not VIP',
      'Line items include Old service',
      'Client tag is an archived tag',
    ],
  );
  assert.deepEqual(
    [
      auto.actionText({ action: 'NOTIFY', subject: 'Hello' }),
      auto.actionText({ action: 'ADD_TAG', actionTag: { name: 'Late payer' } }),
      auto.actionText({ action: 'ARCHIVE_QUOTE' }),
    ],
    ['Email the client: “Hello”', 'Tag the client Late payer', 'Archive the quote'],
  );
  assert.deepEqual(
    [auto.runsText({ done: 2, skipped: 1, failed: 0 }), auto.runsText({ done: 0, skipped: 0, failed: 0 })],
    ['2 done · 1 skipped', 'Not run yet'],
  );
  assert.deepEqual(
    [
      auto.runLabel({ outcome: 'SKIPPED', detail: 'CONDITIONS_NOT_MET' }),
      auto.runLabel({ outcome: 'DONE', detail: null }),
      auto.runLabel({ outcome: 'FAILED', detail: 'TAG_ARCHIVED' }),
      auto.runLabel({ outcome: 'SKIPPED', detail: 'INVOICE_NOT_OPEN' }),
    ],
    ['Skipped · Conditions not met', 'Done', 'Failed · The tag is archived', 'Skipped · The invoice is not open'],
  );
});

test('The builder sends the trigger, timing and one action with only its own fields', () => {
  const draft = {
    ...auto.emptyDraft(),
    title: '  Lawn reminder ',
    trigger: 'INVOICE:PAID',
    timing: 'DAYS_AFTER',
    days: '14',
    conditions: [{ type: 'LINE_ITEM', op: 'INCLUDES', productId: 'fert' }],
    action: 'NOTIFY',
    subject: ' Your lawn ',
    message: ' Keep pets off. ',
  };
  assert.deepEqual(plain(auto.ruleBody(draft)), {
    title: 'Lawn reminder',
    entity: 'INVOICE',
    event: 'PAID',
    timing: 'DAYS_AFTER',
    days: 14,
    conditions: [{ type: 'LINE_ITEM', op: 'INCLUDES', productId: 'fert' }],
    action: { type: 'NOTIFY', subject: 'Your lawn', message: 'Keep pets off.' },
  });
  assert.deepEqual(
    plain(auto.ruleBody({ ...draft, timing: 'MORNING', action: 'ADD_TAG', tagId: 'vip' })).days,
    null,
    'morning takes no days',
  );
  assert.deepEqual(plain(auto.ruleBody({ ...draft, action: 'ADD_TAG', tagId: 'vip' })).action, {
    type: 'ADD_TAG',
    tagId: 'vip',
  });
  assert.deepEqual(plain(auto.newCondition('STATUS', 'INVOICE', options)), { type: 'STATUS', op: 'IS', value: 'DUE' });
  assert.deepEqual(plain(auto.newCondition('LINE_ITEM', 'QUOTE', options)), {
    type: 'LINE_ITEM',
    op: 'INCLUDES',
    productId: 'fert',
  });
  const rule = {
    id: 'r',
    title: 'T',
    entity: 'QUOTE',
    event: 'SENT',
    timing: 'DAYS_AFTER',
    days: 30,
    conditions: [{ type: 'LINE_ITEM', op: 'EXCLUDES', productId: 'fert', productName: 'Lawn fertiliser' }],
    action: 'ARCHIVE_QUOTE',
    actionTagId: null,
    subject: null,
    message: null,
  };
  assert.deepEqual(
    plain(auto.draftOf(rule)),
    {
      title: 'T',
      trigger: 'QUOTE:SENT',
      timing: 'DAYS_AFTER',
      days: '30',
      conditions: [{ type: 'LINE_ITEM', op: 'EXCLUDES', productId: 'fert' }],
      action: 'ARCHIVE_QUOTE',
      tagId: '',
      subject: '',
      message: '',
    },
    'the stored product name is not sent back',
  );
});
