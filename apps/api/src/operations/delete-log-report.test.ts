import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteLogQuery, deletionKinds } from './delete-log-report';

test('Delete log: types and titles from what each deletion kept', () => {
  const title = (action: string, meta: Record<string, unknown>) => [
    deletionKinds[action].type,
    deletionKinds[action].title(meta, 'Asia/Kolkata'),
  ];
  assert.deepEqual(title('client.deleted', { name: 'Asha Rao' }), ['Client', 'Asha Rao']);
  assert.deepEqual(title('property.deleted', { name: 'Home', address: '12 Lake Road', clientId: 'c1' }), [
    'Property',
    'Home — 12 Lake Road',
  ]);
  assert.deepEqual(title('job.deleted', { number: 42, title: 'Hedges' }), ['Job', 'Job #42 — Hedges']);
  // A deleted draft invoice.
  assert.deepEqual(
    [
      title('invoice.deleted', { number: 7, title: 'Gutters', clientId: 'c1' }),
      deletionKinds['invoice.deleted'].clientId!({ clientId: 'c1' }),
    ],
    [['Invoice', 'Invoice #7 — Gutters'], 'c1'],
  );
  assert.deepEqual(
    title('visit.deleted', {
      jobNumber: 42,
      schedule: { startAt: '2026-10-16T20:00:00.000Z', endAt: '2026-10-16T21:00:00.000Z' },
    }),
    ['Visit', 'Visit on job #42 (2026-10-17)'],
    'the local date',
  );
  assert.deepEqual(title('visit.deleted', { jobNumber: 42, schedule: { anytime: '2026-10-20' } }), [
    'Visit',
    'Visit on job #42 (2026-10-20)',
  ]);
  assert.deepEqual(title('visit.deleted', { jobNumber: 42, schedule: null }), [
    'Visit',
    'Visit on job #42 (unscheduled)',
  ]);
  assert.deepEqual(title('expense.deleted', { before: { name: 'Saw blades', jobId: 'j1' } }), [
    'Expense',
    'Saw blades',
  ]);
  assert.deepEqual(
    title('time.deleted', { before: { categoryName: 'Visit', startedAt: '2026-10-16T20:00:00.000Z' } }),
    ['Time entry', 'Visit on 2026-10-17'],
  );
  assert.deepEqual(
    title('note.deleted', {
      entityType: 'JOB',
      entityId: 'j1',
      changes: [{ field: 'note', before: 'x'.repeat(100), after: null }],
    })[1]?.length,
    80,
    'long notes are shortened',
  );
  assert.deepEqual(title('request_form.deleted', { title: 'Spring cleanup' }), ['Request form', 'Spring cleanup']);
  assert.deepEqual(title('schedule_task.deleted', { title: 'Order mulch', scope: 'ONE', deleted: 1, seriesId: null }), [
    'Schedule task',
    'Order mulch',
  ]);
  assert.deepEqual(
    title('schedule_task.deleted', { title: 'Order mulch', scope: 'LATER', deleted: 12, seriesId: 's1' }),
    ['Schedule task', 'Order mulch (12 tasks)'],
    'a repeating task deleted with its later dates',
  );
  assert.deepEqual(
    title('schedule_event.deleted', { title: 'Team lunch', startAt: '2026-10-16T20:00:00.000Z' }),
    ['Schedule event', 'Team lunch (2026-10-17)'],
    'the local date',
  );
  assert.deepEqual(title('payment_term.deleted', { name: 'Net 45', days: 45 }), ['Payment term', 'Net 45']);
  assert.equal(deletionKinds['expense.deleted'].jobId?.({ before: { jobId: 'j1' } }), 'j1');
  assert.equal(deletionKinds['note.deleted'].clientId?.({ entityType: 'CLIENT', entityId: 'c9' }), 'c9');
  assert.deepEqual(deleteLogQuery.parse({}), {});
  assert.equal(deleteLogQuery.safeParse({ type: 'JOB' }).success, false);
});
