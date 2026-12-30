const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const tasks = load('schedule-tasks');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Tasks: the request body for a new task', () => {
  const base = {
    title: '  Pick up mulch ',
    instructions: ' ',
    clientId: '',
    allDay: false,
    date: '2026-10-20',
    startAt: '2026-10-20T03:30:00.000Z',
    endAt: '2026-10-20T04:30:00.000Z',
    assignedUserIds: ['u1', 'u1', 'u2'],
    repeat: 'NONE',
    occurrences: 4,
    emailTeam: true,
    teamReminderMinutes: 60,
  };
  assert.deepEqual(plain(tasks.taskBody(base)), {
    title: 'Pick up mulch',
    instructions: null,
    clientId: null,
    startAt: base.startAt,
    endAt: base.endAt,
    assignedUserIds: ['u1', 'u2'],
    emailTeam: true,
    teamReminderMinutes: 60,
  });
  assert.deepEqual(
    plain(
      tasks.taskBody({ ...base, allDay: true, clientId: 'c1', repeat: 'WEEKLY', assignedUserIds: [], emailTeam: true }),
    ),
    {
      title: 'Pick up mulch',
      instructions: null,
      clientId: 'c1',
      date: '2026-10-20',
      assignedUserIds: [],
      repeat: { frequency: 'WEEKLY', occurrences: 4 },
    },
    'all day: a date, no reminder; nobody to email',
  );
});

test('What the task dialog offers, by schedule level', () => {
  const people = {
    admin: { id: 'me', role: 'ADMIN' },
    manager: { id: 'me', role: 'OFFICE', permissions: { schedule: 'DELETE_ALL' } },
    editor: { id: 'me', role: 'OFFICE', permissions: { schedule: 'EDIT_ALL' } },
    own: { id: 'me', role: 'OFFICE', permissions: { schedule: 'EDIT_OWN' } },
    viewer: { id: 'me', role: 'OFFICE', permissions: { schedule: 'VIEW_ALL' } },
    field: { id: 'me', role: 'FIELD' },
  };
  const mine = { assignees: [{ id: 'me', name: 'Me' }] },
    theirs = { assignees: [{ id: 'x', name: 'Ama' }] };
  const row = (who) => [
    tasks.mayAddTasks(who),
    tasks.mayEditTask(who, theirs),
    tasks.mayEditTask(who, mine),
    tasks.mayDeleteTask(who, theirs),
    tasks.mayCompleteTask(who, mine),
    tasks.mayCompleteTask(who, theirs),
  ];
  assert.deepEqual(Object.values(people).map(row), [
    [true, true, true, true, true, true],
    [true, true, true, true, true, true],
    [true, true, true, false, true, true],
    [true, false, true, false, true, false],
    [false, false, false, false, true, false],
    [false, false, false, false, true, false],
  ]);
  assert.equal(tasks.assigneeNames({ assignees: [] }), 'Unassigned');
  assert.equal(
    tasks.assigneeNames({
      assignees: [
        { id: 'a', name: 'Asha' },
        { id: 'b', name: 'Ben' },
      ],
    }),
    'Asha, Ben',
  );
});
