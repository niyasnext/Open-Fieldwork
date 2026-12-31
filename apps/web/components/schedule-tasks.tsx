'use client';

import { useState } from 'react';
import { CheckCircle2, ListChecks, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import {
  companyDateKey,
  companyDateTimeInput,
  date,
  getTimeZone,
  humanize,
  localInputToIso,
  save,
  time,
  type Client,
  type User,
} from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { readTeamReminder } from '@/lib/team-reminder';
import { chosenTeam } from '@/lib/visit-edit';
import {
  assigneeNames,
  mayCompleteTask,
  mayDeleteTask,
  mayEditTask,
  taskBody,
  taskRepeats,
  type TaskRepeat,
  type TeamTask,
} from '@/lib/schedule-tasks';
import { Button, ErrorMessage, Field, Form, Modal, Select, value } from './ui';
import { TeamReminderField } from './visit-form';

const whenLabel = (task: TeamTask) =>
  `${date(task.startAt, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ${task.anytime ? 'All day' : `${time(task.startAt)} – ${time(task.endAt)}`}`;

export function TeamTaskCard({ task, compact, onClick }: { task: TeamTask; compact?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`calendar-visit calendar-task team-task ${compact ? 'compact' : ''}${task.completedAt ? ' status-completed' : ''}`}
      aria-haspopup="dialog"
    >
      <div className="appointment-kind">
        <ListChecks size={10} />
        {task.completedAt ? 'Task · done' : 'Task'}
      </div>
      <div className="calendar-visit-time">
        {task.anytime ? 'All day' : compact ? time(task.startAt) : `${time(task.startAt)} – ${time(task.endAt)}`}
      </div>
      <strong>{task.title}</strong>
      {task.client && <span>{task.client.name}</span>}
      {!compact && <small>{assigneeNames(task)}</small>}
    </button>
  );
}

/** New task (from the schedule or a client's page) or an edit of one task. */
export function TaskFormDialog({
  task,
  client,
  user,
  onClose,
  onSaved,
}: {
  task?: TeamTask;
  client?: { id: string; name: string };
  user: User;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [allDay, setAllDay] = useState(task?.anytime ?? false),
    [repeat, setRepeat] = useState<TaskRepeat>('NONE');
  const users = useResource<User[]>('team');
  const clients = useResource<Client[]>(client || task?.client ? null : 'clients?status=active&limit=500');
  const own = user.role === 'OFFICE' && user.permissions?.schedule === 'EDIT_OWN';
  const assigned = task ? task.assignees.map((person) => person.id) : own ? [user.id] : [];
  const today = companyDateKey(new Date());
  return (
    <Modal
      title={task ? 'Edit task' : 'New task'}
      subtitle={`Time for work that is not invoiced. Times are in ${getTimeZone()}.`}
      onClose={onClose}
    >
      <Form
        submitLabel={task ? 'Save task' : 'Save task'}
        onCancel={onClose}
        onSubmit={async (data) => {
          const team = own ? { assignedUserIds: [user.id] } : chosenTeam(data, users);
          const times = {
            allDay,
            date: value(data, 'date'),
            startAt: allDay ? '' : localInputToIso(value(data, 'startAt')),
            endAt: allDay ? '' : localInputToIso(value(data, 'endAt')),
          };
          const reminder = readTeamReminder(data);
          if (task) {
            await save(
              `schedule-tasks/${encodeURIComponent(task.id)}`,
              {
                title: value(data, 'title'),
                instructions: value(data, 'instructions') || null,
                ...(times.allDay ? { date: times.date } : { startAt: times.startAt, endAt: times.endAt }),
                ...team,
                teamReminderMinutes: allDay ? null : reminder,
                ...(data.get('emailTeam') ? { emailTeam: true } : {}),
              },
              'PATCH',
            );
            onSaved('Task saved.');
            return;
          }
          const occurrences = Number(value(data, 'occurrences') || 2);
          const body = taskBody({
            title: value(data, 'title'),
            instructions: value(data, 'instructions'),
            clientId: client?.id ?? value(data, 'clientId'),
            ...times,
            assignedUserIds: team.assignedUserIds ?? [],
            repeat,
            occurrences,
            emailTeam: !!data.get('emailTeam'),
            teamReminderMinutes: reminder,
          });
          const created = await save<TeamTask[]>('schedule-tasks', body);
          onSaved(
            created.length > 1 ? `${created.length} tasks added to the schedule.` : 'Task added to the schedule.',
          );
        }}
      >
        <Field label="Title" required>
          <input
            name="title"
            required
            maxLength={200}
            defaultValue={task?.title}
            placeholder="For example: pick up mulch"
          />
        </Field>
        {client || task?.client ? (
          <p className="muted">Client: {(client ?? task?.client)!.name}</p>
        ) : (
          <Field
            label="Client (optional)"
            hint="Their contact details come with the task; clients are never notified about tasks."
          >
            {clients.loading ? (
              <p className="muted">Loading clients…</p>
            ) : (
              <Select name="clientId" defaultValue="">
                <option value="">No client</option>
                {clients.data?.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Instructions">
          <textarea name="instructions" rows={3} maxLength={5000} defaultValue={task?.instructions ?? ''} />
        </Field>
        <label className="inline-checkbox">
          <input type="checkbox" checked={allDay} onChange={(event) => setAllDay(event.target.checked)} />
          All day
        </label>
        {allDay ? (
          <Field label="Date" required>
            <input type="date" name="date" required defaultValue={task ? companyDateKey(task.startAt) : today} />
          </Field>
        ) : (
          <div className="form-row">
            <Field label="Start" required>
              <input
                type="datetime-local"
                name="startAt"
                required
                defaultValue={task && !task.anytime ? companyDateTimeInput(task.startAt) : `${today}T09:00`}
              />
            </Field>
            <Field label="End" required>
              <input
                type="datetime-local"
                name="endAt"
                required
                defaultValue={task && !task.anytime ? companyDateTimeInput(task.endAt) : `${today}T10:00`}
              />
            </Field>
          </div>
        )}
        {!task && (
          <div className="form-row">
            <Field label="Repeats">
              <Select
                aria-label="Repeats"
                value={repeat}
                onChange={(event) => setRepeat(event.target.value as TaskRepeat)}
              >
                {taskRepeats.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            {repeat !== 'NONE' && (
              <Field label="Number of tasks" required>
                <input type="number" name="occurrences" min={2} max={52} defaultValue={4} required />
              </Field>
            )}
          </div>
        )}
        {own ? (
          <p className="muted">Assigned to you: you work with your own schedule.</p>
        ) : (
          <div className="field">
            <span>Assigned to</span>
            {users.loading ? (
              <p className="muted">Loading team…</p>
            ) : users.error ? (
              <ErrorMessage message={users.error} retry={users.reload} />
            ) : (
              <div className="checkbox-list">
                {users.data
                  ?.filter((person) => person.active !== false)
                  .map((person) => (
                    <label key={person.id}>
                      <input
                        type="checkbox"
                        name="assignedUserIds"
                        value={person.id}
                        defaultChecked={assigned.includes(person.id)}
                      />
                      <span>
                        {person.name}
                        <small>{humanize(person.role)}</small>
                      </span>
                    </label>
                  ))}
              </div>
            )}
          </div>
        )}
        <label className="inline-checkbox">
          <input type="checkbox" name="emailTeam" />
          Email team about assignment
        </label>
        {!allDay && <TeamReminderField defaultValue={task?.teamReminderMinutes} />}
      </Form>
    </Modal>
  );
}

/** A task's details: complete or reopen it, edit it, or delete it (this one or this and later ones in its series). */
export function TaskDetailsDialog({
  task,
  user,
  onClose,
  onEdit,
  onChanged,
}: {
  task: TeamTask;
  user: User;
  onClose: () => void;
  onEdit: () => void;
  onChanged: (message: string) => void;
}) {
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [deleting, setDeleting] = useState(false);
  const act = async (label: string, run: () => Promise<unknown>, message: string) => {
    setBusy(label);
    setError('');
    try {
      await run();
      onChanged(message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Something went wrong.');
      setBusy('');
    }
  };
  return (
    <Modal title={task.title} subtitle={task.client ? `Task for ${task.client.name}` : 'Task'} onClose={onClose}>
      <dl className="brief-facts">
        <div>
          <dt>When</dt>
          <dd>{whenLabel(task)}</dd>
        </div>
        <div>
          <dt>Assigned to</dt>
          <dd>{assigneeNames(task)}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{task.completedAt ? `Completed ${date(task.completedAt)}` : 'Open'}</dd>
        </div>
        {task.seriesId && (
          <div>
            <dt>Repeats</dt>
            <dd>Part of a series</dd>
          </div>
        )}
        {task.instructions && (
          <div className="wide">
            <dt>Instructions</dt>
            <dd>{task.instructions}</dd>
          </div>
        )}
      </dl>
      {error && <ErrorMessage message={error} />}
      {deleting ? (
        <div className="info-note" role="group" aria-label="Delete task">
          <p>
            Delete this task{task.seriesId ? ', or this one and the later tasks of its series' : ''}? This cannot be
            undone.
          </p>
          <div className="action-group">
            <Button variant="secondary" disabled={!!busy} onClick={() => setDeleting(false)}>
              Keep it
            </Button>
            {task.seriesId && (
              <Button
                variant="danger"
                busy={busy === 'later'}
                onClick={() =>
                  void act(
                    'later',
                    () => save(`schedule-tasks/${encodeURIComponent(task.id)}`, { scope: 'LATER' }, 'DELETE'),
                    'Task and later tasks deleted.',
                  )
                }
              >
                This and later
              </Button>
            )}
            <Button
              variant="danger"
              busy={busy === 'one'}
              onClick={() =>
                void act(
                  'one',
                  () => save(`schedule-tasks/${encodeURIComponent(task.id)}`, { scope: 'ONE' }, 'DELETE'),
                  'Task deleted.',
                )
              }
            >
              {task.seriesId ? 'Only this one' : 'Delete task'}
            </Button>
          </div>
        </div>
      ) : (
        <footer className="form-footer">
          {mayDeleteTask(user, task) && (
            <Button variant="ghost" onClick={() => setDeleting(true)}>
              <Trash2 size={14} />
              Delete
            </Button>
          )}
          {mayEditTask(user, task) && (
            <Button variant="secondary" onClick={onEdit}>
              <Pencil size={14} />
              Edit
            </Button>
          )}
          {mayCompleteTask(user, task) &&
            (task.completedAt ? (
              <Button
                variant="secondary"
                busy={busy === 'reopen'}
                onClick={() =>
                  void act(
                    'reopen',
                    () => save(`schedule-tasks/${encodeURIComponent(task.id)}/reopen`, {}),
                    'Task reopened.',
                  )
                }
              >
                <RotateCcw size={14} />
                Reopen
              </Button>
            ) : (
              <Button
                busy={busy === 'complete'}
                onClick={() =>
                  void act(
                    'complete',
                    () => save(`schedule-tasks/${encodeURIComponent(task.id)}/complete`, {}),
                    'Task completed.',
                  )
                }
              >
                <CheckCircle2 size={14} />
                Mark complete
              </Button>
            ))}
        </footer>
      )}
    </Modal>
  );
}
