import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../common/access';
import { presets } from '../common/permissions';
import { mayCompleteTask, mayDeleteTask, mayEditTask, taskInput, taskPatch } from './schedule-tasks';

const actor = (role: string, schedule?: keyof typeof scheduleSeats) =>
  ({
    id: 'me',
    companyId: 'co',
    role,
    ...(schedule ? { permissions: { ...scheduleSeats[schedule] } } : {}),
  }) as unknown as Actor;
const scheduleSeats = {
  DELETE_ALL: presets.MANAGER,
  EDIT_OWN: presets.SENIOR_FIELD,
  VIEW_ALL: presets.VIEWER,
  EDIT_ALL: { ...presets.MANAGER, schedule: 'EDIT_ALL' },
};

test('Tasks: who adds, changes, deletes and completes a task, by schedule level', () => {
  const admin = actor('ADMIN'),
    manager = actor('OFFICE', 'DELETE_ALL'),
    editor = actor('OFFICE', 'EDIT_ALL'),
    own = actor('OFFICE', 'EDIT_OWN'),
    viewer = actor('OFFICE', 'VIEW_ALL'),
    field = actor('FIELD');
  const mine = ['me'],
    theirs = ['someone'],
    shared = ['me', 'someone'];
  assert.deepEqual(
    [admin, manager, editor, own, viewer, field].map((who) => [mayEditTask(who, theirs), mayEditTask(who, mine)]),
    [
      [true, true],
      [true, true],
      [true, true],
      [false, true],
      [false, false],
      [false, false],
    ],
  );
  assert.equal(mayEditTask(own, shared), false, 'their own schedule only: a task assigned to just themselves');
  assert.equal(mayEditTask(own, []), false, "an unassigned task is no one's own schedule");
  assert.deepEqual(
    [admin, manager, editor, own, viewer, field].map((who) => [mayDeleteTask(who, theirs), mayDeleteTask(who, mine)]),
    [
      [true, true],
      [true, true],
      [false, false],
      [false, true],
      [false, false],
      [false, false],
    ],
    "deleting someone else's needs Edit and delete everyone's schedule",
  );
  assert.deepEqual(
    [admin, editor, own, viewer, field].map((who) => [mayCompleteTask(who, theirs), mayCompleteTask(who, shared)]),
    [
      [true, true],
      [true, true],
      [false, true],
      [false, true],
      [false, true],
    ],
    'the people assigned complete it, field users included',
  );
});

test('An update leaves out what was not sent; empty instructions clear them', () => {
  assert.deepEqual(taskPatch.parse({ title: 'Order parts' }), { title: 'Order parts' });
  assert.deepEqual(taskPatch.parse({ instructions: ' ' }), { instructions: null });
});

test("A task's input — trimmed title and instructions, a repeat of 2 to 52, each person once", () => {
  assert.deepEqual(taskInput.parse({ title: '  Pick up mulch ', instructions: '  ', date: '2026-10-20' }), {
    title: 'Pick up mulch',
    instructions: null,
    date: '2026-10-20',
    assignedUserIds: [],
  });
  for (const invalid of [
    { title: '' },
    { title: 'x'.repeat(201) },
    { repeat: { frequency: 'WEEKLY', occurrences: 1 } },
    { repeat: { frequency: 'DAILY', occurrences: 3 } },
    { assignedUserIds: ['a', 'a'] },
    { teamReminderMinutes: 45 },
    { colour: 'blue' },
  ])
    assert.equal(
      taskInput.safeParse({ title: 'Task', date: '2026-10-20', ...invalid }).success,
      false,
      JSON.stringify(invalid).slice(0, 40),
    );
});
