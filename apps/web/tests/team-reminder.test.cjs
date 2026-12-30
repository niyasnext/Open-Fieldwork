const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const reminder = load('team-reminder');
const form = (entries) => {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
};
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Team reminder: the offered choices and what the forms send', () => {
  assert.deepEqual(plain(reminder.teamReminderChoices.map((choice) => choice.value)), [
    null,
    0,
    30,
    60,
    120,
    300,
    1440,
  ]);
  assert.deepEqual(plain(reminder.teamReminderBody(form([['teamReminderMinutes', '60']]))), {
    teamReminderMinutes: 60,
  });
  assert.deepEqual(
    plain(reminder.teamReminderBody(form([['teamReminderMinutes', '']]))),
    { teamReminderMinutes: null },
    'a new appointment sends none explicitly',
  );
  assert.deepEqual(
    plain(reminder.teamReminderBody(form([]))),
    {},
    'not on the form (anytime or unscheduled): nothing is sent',
  );
  assert.deepEqual(
    plain(reminder.teamReminderBody(form([['teamReminderMinutes', '0']]), 0)),
    {},
    'unchanged when editing',
  );
  assert.deepEqual(
    plain(reminder.teamReminderBody(form([['teamReminderMinutes', '']]), 30)),
    { teamReminderMinutes: null },
    'turned off when editing',
  );
  assert.equal(reminder.readTeamReminder(form([['teamReminderMinutes', '45']])), null, 'an unknown value is none');
});

test('The reminder as appointment cards show it', () => {
  assert.equal(reminder.teamReminderSummary(0), 'Team reminder: at start');
  assert.equal(reminder.teamReminderSummary(1440), 'Team reminder: 24 hours before');
  assert.equal(reminder.teamReminderSummary(null), null);
  assert.equal(reminder.teamReminderSummary(undefined), null);
});
