'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CheckCircle2, ListTodo } from 'lucide-react';
import { calendarDate, date, save, type User } from '@/lib/api';
import { can } from '@/lib/permissions';
import type { ScheduleTask } from '@/lib/pipeline';
import { Button, ErrorMessage, Modal } from './ui';

const dueDay = (dueOn: string) => calendarDate(dueOn, { weekday: 'short', month: 'short', day: 'numeric' });
const opportunityLabel = (task: ScheduleTask) =>
  task.opportunity.kind === 'quote' ? `Quote #${task.opportunity.number}` : 'Request';
/** People with pipeline access open the opportunity on the board; others see the task only. */
const pipelineAccess = (user: User) =>
  user.role === 'ADMIN' ||
  (user.role === 'OFFICE' &&
    can(user, { area: 'requests', level: 'EDIT' }) &&
    can(user, { area: 'quotes', level: 'EDIT' }) &&
    can(user, { schedule: true }) &&
    can(user, { switch: 'showPricing' }) &&
    can(user, { switch: 'reports' }));

export function CalendarTaskCard({
  task,
  compact,
  onClick,
}: {
  task: ScheduleTask;
  compact?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`calendar-visit calendar-task ${compact ? 'compact' : ''}${task.completedAt ? ' status-completed' : ''}`}
      aria-haspopup="dialog"
    >
      <div className="appointment-kind">
        <ListTodo size={10} />
        {task.completedAt ? 'Task · done' : 'Task'}
      </div>
      <strong>{task.title}</strong>
      <span>{task.opportunity.client.name}</span>
      {!compact && (
        <small>
          {opportunityLabel(task)} · {task.opportunity.title}
          {task.owner ? ` · ${task.owner.name}` : ''}
        </small>
      )}
    </button>
  );
}

export function CalendarTaskDialog({
  task,
  user,
  onClose,
  onChanged,
}: {
  task: ScheduleTask;
  user: User;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // The owner, or anyone with pipeline access, completes or reopens it (the API decides).
  const mayComplete = pipelineAccess(user) || task.owner?.id === user.id;
  return (
    <Modal
      title={task.title}
      subtitle={`${opportunityLabel(task)} · ${task.opportunity.client.name} · ${task.opportunity.title}`}
      onClose={onClose}
    >
      <dl className="brief-facts">
        {task.dueOn && (
          <div>
            <dt>Due</dt>
            <dd>{dueDay(task.dueOn)}</dd>
          </div>
        )}
        <div>
          <dt>Owner</dt>
          <dd>{task.owner?.name ?? 'No owner'}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            {task.completedAt ? (
              <span className="badge green">
                <CheckCircle2 size={12} /> Completed {date(task.completedAt)}
              </span>
            ) : (
              'Open'
            )}
          </dd>
        </div>
        {task.instructions && (
          <div className="wide">
            <dt>Instructions</dt>
            <dd>{task.instructions}</dd>
          </div>
        )}
      </dl>
      <p className="muted">An internal sales follow-up. Clients never see tasks.</p>
      {error && <ErrorMessage message={error} />}
      <div className="form-footer">
        {pipelineAccess(user) && (
          <Link className="button ghost" href="/pipeline">
            Open the sales pipeline
          </Link>
        )}
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        {mayComplete && (
          <Button
            busy={busy}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                await save(
                  `opportunity-tasks/${encodeURIComponent(task.id)}`,
                  { completed: !task.completedAt },
                  'PATCH',
                );
                onChanged(task.completedAt ? 'Task reopened.' : 'Task completed.');
              } catch (problem) {
                setError(problem instanceof Error ? problem.message : 'The task could not be updated.');
              } finally {
                setBusy(false);
              }
            }}
          >
            {task.completedAt ? 'Reopen task' : 'Mark complete'}
          </Button>
        )}
      </div>
    </Modal>
  );
}
