import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appointmentRecipients,
  appointmentRulesInput,
  appointmentSettingsInput,
  appointmentValues,
  chooseDueSlots,
  defaultAppointmentRules,
  manualReminderInput,
  renderAppointmentTemplate,
  reminderDueAt,
} from './appointment-policy';

// Schedules are tied to the appointment time or a time of day, in the company time zone; a reminder that should
// already have gone out is sent right away. Choosing only the latest overdue slot is deliberate.
test('reminders are due a number of local days before, at the appointment time or a set time', () => {
  const start = new Date('2026-10-20T04:30:00.000Z'); // 10:00 in Kolkata
  assert.equal(
    reminderDueAt(start, { daysBefore: 1, at: 'APPOINTMENT_TIME' }, 'Asia/Kolkata')?.toISOString(),
    '2026-10-19T04:30:00.000Z',
  );
  assert.equal(
    reminderDueAt(start, { daysBefore: 0, at: '08:00' }, 'Asia/Kolkata')?.toISOString(),
    '2026-10-20T02:30:00.000Z',
  );
  assert.equal(
    reminderDueAt(start, { daysBefore: 0, at: '11:00' }, 'Asia/Kolkata'),
    null,
    'a same-day time after the start never applies',
  );
  assert.equal(reminderDueAt(start, { daysBefore: 0, at: 'APPOINTMENT_TIME' }, 'Asia/Kolkata'), null);
  // New York leaves daylight time on 2026-11-01: the day before keeps the 09:00 wall-clock time.
  assert.equal(
    reminderDueAt(
      new Date('2026-11-02T14:00:00.000Z'),
      { daysBefore: 1, at: 'APPOINTMENT_TIME' },
      'America/New_York',
    )?.toISOString(),
    '2026-11-01T14:00:00.000Z',
  );
  assert.equal(
    reminderDueAt(
      new Date('2026-11-02T14:00:00.000Z'),
      { daysBefore: 2, at: 'APPOINTMENT_TIME' },
      'America/New_York',
    )?.toISOString(),
    '2026-10-31T13:00:00.000Z',
  );
});

test('only the latest overdue slot sends; older overdue slots are skipped', () => {
  const now = new Date('2026-10-20T03:00:00.000Z');
  const day = { slot: 1, dueAt: new Date('2026-10-19T04:30:00.000Z') },
    morning = { slot: 2, dueAt: new Date('2026-10-20T02:30:00.000Z') },
    later = { slot: 2, dueAt: new Date('2026-10-20T03:30:00.000Z') };
  assert.deepEqual(chooseDueSlots([day, morning], now), { send: morning, skip: [day] });
  assert.deepEqual(chooseDueSlots([day, later], now), { send: day, skip: [] });
  assert.deepEqual(chooseDueSlots([later], now), { send: null, skip: [] });
});

test('recipients are the primary address and active contacts for the property, unless opted out', () => {
  const contact = (id: string, extra = {}) => ({
    id,
    email: `${id}@example.invalid`,
    active: true,
    appointmentRemindersEnabled: true,
    properties: [] as { propertyId: string }[],
    ...extra,
  });
  const client = {
    email: 'Client@example.invalid',
    appointmentRemindersEnabled: true,
    contacts: [
      contact('site', { properties: [{ propertyId: 'p1' }] }),
      contact('other', { properties: [{ propertyId: 'p2' }] }),
      contact('all'),
      contact('off', { appointmentRemindersEnabled: false }),
      contact('gone', { active: false }),
      contact('bad', { email: 'not-an-address' }),
      contact('dup', { email: 'client@EXAMPLE.invalid' }),
    ],
  };
  assert.deepEqual(appointmentRecipients(client, 'p1'), [
    'Client@example.invalid',
    'site@example.invalid',
    'all@example.invalid',
  ]);
  assert.deepEqual(appointmentRecipients({ ...client, appointmentRemindersEnabled: false }, 'p2'), [
    'other@example.invalid',
    'all@example.invalid',
    'client@EXAMPLE.invalid',
  ]);
  assert.deepEqual(appointmentRecipients({ email: null, appointmentRemindersEnabled: true, contacts: [] }, null), []);
});

test('templates accept the documented variables only and render plain text', () => {
  const rules = defaultAppointmentRules();
  assert.equal(appointmentRulesInput.safeParse(rules).success, true);
  assert.equal(
    rules.visit.every((rule) => !rule.enabled),
    true,
    'reminders start disabled',
  );
  for (const broken of [
    { ...rules, visit: [{ ...rules.visit[0], body: 'Hi {{balance}}' }, rules.visit[1]] },
    { ...rules, visit: [rules.visit[1], rules.visit[0]] },
    { ...rules, visit: [{ ...rules.visit[0], daysBefore: 15 }, rules.visit[1]] },
    { ...rules, visit: [{ ...rules.visit[0], at: '8am' }, rules.visit[1]] },
    { ...rules, visit: [{ ...rules.visit[0], subject: 'Two\nlines' }, rules.visit[1]] },
    { ...rules, sms: [] },
  ])
    assert.equal(appointmentRulesInput.safeParse(broken).success, false);
  const unknown = appointmentRulesInput.safeParse({
    ...rules,
    visit: [rules.visit[0], { ...rules.visit[1], subject: 'Due {{balance}} {{balance}} {{amount}}' }],
  });
  assert.deepEqual(unknown.success ? [] : unknown.error.flatten().fieldErrors.visit, [
    'Reminder 2 subject uses an unknown variable: {{balance}}, {{amount}}',
  ]);
  const manual = manualReminderInput.safeParse({ body: 'Pay {{balance}}' });
  assert.deepEqual(manual.success ? [] : manual.error.flatten().fieldErrors.body, [
    'Message uses an unknown variable: {{balance}}',
  ]);
  for (const subject of ['Visit for {{Client_Name}}', 'Visit for {client_name}', 'Visit for {{client-name}}'])
    assert.equal(manualReminderInput.safeParse({ subject }).success, false, subject);
  assert.equal(manualReminderInput.safeParse({ subject: 'Visit for {{ client_name }}' }).success, true);
  const stray = { ...rules, visit: [{ ...rules.visit[0], body: 'Hi {{Client_Name}}' }, rules.visit[1]] };
  const refused = appointmentSettingsInput.safeParse({ ...stray, version: 1 });
  assert.deepEqual(refused.success ? [] : refused.error.flatten().fieldErrors.visit, [
    'Reminder 1 message: write variables as {{client_name}}, in lower case',
  ]);
  assert.equal(appointmentRulesInput.safeParse(stray).success, true, 'saved settings stay in force');
  const values = appointmentValues({
    companyName: 'Greenway',
    clientName: 'Larch Office',
    kind: 'VISIT',
    startAt: new Date('2026-10-20T04:30:00.000Z'),
    endAt: new Date('2026-10-20T05:30:00.000Z'),
    timeZone: 'Asia/Kolkata',
    address: '12 Garden Road, Chennai',
    jobTitle: 'Garden care',
  });
  assert.equal(
    renderAppointmentTemplate(rules.visit[0].subject, values),
    'Reminder: your visit on Tuesday, October 20, 2026',
  );
  assert.match(
    renderAppointmentTemplate(rules.visit[0].body, values),
    /Greenway has your visit scheduled for Tuesday, October 20, 2026 at 10:00 AM at 12 Garden Road, Chennai\./,
  );
  assert.equal(
    renderAppointmentTemplate('{{end_time}} · {{job_title}} · {{appointment_type}}', values),
    '11:00 AM · Garden care · visit',
  );
});
