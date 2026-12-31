const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../lib/reminder-presentation.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
// The one helper it imports (the local test mailbox wording by default).
const mailDelivery = (() => {
  const mail = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/mail-delivery.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    mail,
  );
  return mail.exports;
})();
const context = {
  exports: {},
  Intl,
  Date,
  JSON,
  require: (id) => {
    if (id === './mail-delivery') return mailDelivery;
    throw new Error(`Unexpected dependency ${id}`);
  },
};
vm.runInNewContext(compiled, context);
const { currentReminderPlan, reminderStateLabel, reminderReasonLabel, reminderDateTime, reminderPreviewKey } =
  context.exports;

test('the current plan follows company slots without reordering or including retained send history', () => {
  const rows = Object.freeze([
    Object.freeze({ id: 'current-second', episodeId: 'current', slot: 2, dueAt: '2026-10-20T10:00:00Z' }),
    Object.freeze({ id: 'earlier-first', episodeId: 'earlier', slot: 1, dueAt: '2026-10-18T10:00:00Z' }),
    Object.freeze({ id: 'current-first', episodeId: 'current', slot: 1, dueAt: '2026-10-17T10:00:00Z' }),
  ]);
  assert.equal(
    currentReminderPlan(rows, 'current')
      .map((row) => row.id)
      .join(','),
    'current-first,current-second',
  );
  assert.equal(rows.map((row) => row.id).join(','), 'current-second,earlier-first,current-first');
  assert.equal(currentReminderPlan(rows, null).length, 0);
});

test('queued and authorized messages never present as captured or delivered to a client', () => {
  assert.equal(reminderStateLabel('QUEUED'), 'Queued for local capture');
  assert.equal(reminderStateLabel('AUTHORIZED'), 'Authorized; capture not confirmed');
  assert.equal(reminderStateLabel('DELIVERED_LOCAL'), 'Captured locally');
  assert.equal(reminderStateLabel('CANCELED'), 'Cancelled');
  assert.equal(reminderStateLabel('UNRECOGNIZED_STATUS'), 'Unrecognized status');
  assert.doesNotMatch(reminderStateLabel('UNRECOGNIZED_STATUS'), /captured|delivered|sent/i);
  assert.match(reminderReasonLabel('NO_SEND_EPISODE'), /No original send and recipient record/);
  assert.equal(
    reminderReasonLabel('ORIGINAL_RECIPIENTS_EMPTY'),
    'No email recipient was recorded for this send. Adding an address later does not enroll this send in reminders.',
  );
  assert.equal(reminderReasonLabel('Client asked Alex to wait.'), 'Client asked Alex to wait.');
});

test('historical reminder instants display in the stored zone, not the browser or current company zone', () => {
  const instant = '2026-10-15T23:30:00.000Z';
  assert.equal(reminderDateTime(instant, 'Asia/Kolkata'), '16 Oct 2026, 05:00');
  assert.equal(reminderDateTime(instant, 'America/New_York'), '15 Oct 2026, 19:30');
  assert.equal(reminderDateTime('2026-11-01T05:30:00.000Z', 'America/New_York'), '1 Nov 2026, 01:30');
  assert.equal(reminderDateTime('2026-11-01T06:30:00.000Z', 'America/New_York'), '1 Nov 2026, 01:30');
  assert.equal(reminderDateTime(null, 'UTC'), 'Not scheduled');
  assert.equal(reminderDateTime('not-a-date', 'UTC'), 'Date unavailable');
});

test('a preview is invalidated by either rule group, its document, kind, or invoice clock edits', () => {
  const rules = {
    quoteRules: [{ slot: 1, enabled: false, daysAfter: 2, subject: 'Hello {{client_name}}', body: 'Original body' }],
    invoiceRules: [
      { slot: 1, enabled: true, daysAfter: 0, localTime: '08:00', subject: 'Invoice', body: 'Balance {{balance}}' },
    ],
  };
  const original = reminderPreviewKey(rules, 'QUOTE', 'quote-1');
  assert.equal(reminderPreviewKey(JSON.parse(JSON.stringify(rules)), 'QUOTE', 'quote-1'), original);
  for (const change of [
    (draft) => {
      draft.quoteRules[0].body = 'Revised body';
    },
    (draft) => {
      draft.quoteRules[0].enabled = true;
    },
    (draft) => {
      draft.quoteRules[0].daysAfter = 3;
    },
    (draft) => {
      draft.invoiceRules[0].localTime = '09:00';
    },
  ]) {
    const edited = JSON.parse(JSON.stringify(rules));
    change(edited);
    assert.notEqual(reminderPreviewKey(edited, 'QUOTE', 'quote-1'), original);
  }
  assert.notEqual(reminderPreviewKey(rules, 'QUOTE', 'quote-2'), original);
  assert.notEqual(reminderPreviewKey(rules, 'INVOICE', 'quote-1'), original);
  assert.equal(rules.quoteRules[0].body, 'Original body');
});
