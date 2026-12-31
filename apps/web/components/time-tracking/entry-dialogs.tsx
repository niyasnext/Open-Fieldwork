'use client';

import { useState } from 'react';
import { breakLengthLabel, breakLengths } from '@/lib/break-reminder';
import { companyDateTimeInput, date, getTimeZone, humanize, localInputToIso, save, time, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { durationLabel, timestampFromInput, validEntryRange } from '@/lib/time-presentation';
import type { TimeCategory, TimeEntry, TimeHistory } from '@/lib/time-types';
import { Badge, Empty, ErrorMessage, Field, Form, Loading, Modal, Select, value } from '../ui';
import { ActivityFields, activityBody } from './activity-fields';
import { useRequestKey } from './timer-state';
import { useSync } from '../sync-queue';
import { locate, waypointLink, waypointText } from '@/lib/timer-location';

type DialogProps = { onClose: () => void; onSaved: (message: string) => void };

function exactDateTimeInput(instant: string) {
  const seconds = new Intl.DateTimeFormat('en-GB', { timeZone: getTimeZone(), second: '2-digit' })
    .format(new Date(instant))
    .padStart(2, '0');
  return `${companyDateTimeInput(instant)}:${seconds}`;
}

export function TimerDialog({
  categories,
  userId,
  userName,
  activeId,
  recordLocation,
  onClose,
  onSaved,
}: DialogProps & {
  categories: TimeCategory[];
  userId: string;
  userName: string;
  activeId: string | null;
  recordLocation?: boolean;
}) {
  // Without a connection the start or switch is kept on this device and syncs with the time it was tapped.
  const sync = useSync();
  // A break may have a length, for a reminder near its end; or no reminder.
  const [categoryId, setCategoryId] = useState('');
  const chosenBreak = categories.find((item) => item.id === categoryId)?.code === 'BREAK';
  return (
    <Modal
      title={activeId ? 'Switch activity' : 'Start timer'}
      subtitle={`${userName} · A timer continues until you stop or switch it.`}
      onClose={onClose}
    >
      <Form
        onCancel={onClose}
        submitLabel={activeId ? 'Switch activity' : 'Start timer'}
        onSubmit={async (data) => {
          const body: Record<string, unknown> = {
            ...activityBody(data),
            userId,
            expectedActiveId: activeId,
            note: value(data, 'note'),
          };
          const category = categories.find((item) => item.id === body.categoryId);
          const breakMinutes =
            category?.code === 'BREAK' && value(data, 'breakMinutes') ? Number(value(data, 'breakMinutes')) : null;
          if (breakMinutes) body.breakMinutes = breakMinutes;
          // One location for the start (and, when switching, the end of the previous activity); none if the browser gives none.
          const location = recordLocation ? await locate() : null;
          if (location) body.location = location;
          const result = await sync.submit({
            kind: 'timer.start',
            label: `${activeId ? 'Switch to' : 'Start'} ${category?.name ?? 'a'} timer`,
            path: 'timers/start',
            body,
            localId: `local-${crypto.randomUUID()}`,
            userId,
            display: category
              ? {
                  categoryId: category.id,
                  categoryCode: category.code,
                  categoryName: category.name,
                  payable: category.payable,
                  breakMinutes,
                }
              : undefined,
          });
          onSaved(
            result.queued
              ? 'Timer started on this device. It will sync when you are back online.'
              : activeId
                ? 'Previous activity saved. New timer started.'
                : 'Timer started.',
          );
        }}
      >
        {activeId && (
          <p className="time-notice">Switching saves the current activity and starts the new one at the same moment.</p>
        )}
        {recordLocation && (
          <p className="time-help">
            Your company records where timers start and stop. Your browser may ask to share your location; the timer
            works without it.
          </p>
        )}
        <div
          onChange={(event) => {
            const target = event.target;
            if (target instanceof HTMLSelectElement && target.name === 'categoryId') setCategoryId(target.value);
          }}
        >
          <ActivityFields categories={categories} />
        </div>
        {chosenBreak && (
          <Field
            label="Remind me after"
            hint="A reminder shows two minutes before the end while Open Fieldwork is open (and as a browser notification if you allow them)."
          >
            <Select name="breakMinutes" defaultValue="15">
              <option value="">No reminder</option>
              {breakLengths.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {breakLengthLabel(minutes)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Notes">
          <textarea name="note" rows={3} maxLength={4000} placeholder="What are you working on?" />
        </Field>
      </Form>
    </Modal>
  );
}

export function EntryDialog({
  entry,
  categories,
  users,
  currentUser,
  selectedUserId,
  onClose,
  onSaved,
}: DialogProps & {
  entry?: TimeEntry;
  categories: TimeCategory[];
  users: User[];
  currentUser: User;
  selectedUserId: string;
}) {
  const keyFor = useRequestKey();
  const running = entry?.isRunning;
  return (
    <Modal
      title={entry ? (running ? 'Edit running timer' : 'Edit time entry') : 'Add time entry'}
      subtitle={`Dates and times are in ${getTimeZone()}.`}
      onClose={onClose}
    >
      <Form
        onCancel={onClose}
        submitLabel="Save time entry"
        onSubmit={async (data) => {
          const startedAt = timestampFromInput(
            value(data, 'startedAt'),
            entry ? exactDateTimeInput(entry.startedAt) : undefined,
            entry?.startedAt,
            localInputToIso,
          );
          const endedAt = running
            ? undefined
            : timestampFromInput(
                value(data, 'endedAt'),
                entry?.endedAt ? exactDateTimeInput(entry.endedAt) : undefined,
                entry?.endedAt || undefined,
                localInputToIso,
              );
          if (endedAt && !validEntryRange(startedAt, endedAt, entry?.source))
            throw new Error(
              entry?.source === 'TIMER'
                ? 'End time cannot be before start time.'
                : 'End time must be after start time.',
            );
          const activity = activityBody(data, !!entry);
          const unchangedActivity =
            entry &&
            activity.categoryId === entry.categoryId &&
            (entry.categoryCode === 'VISIT'
              ? activity.visitId === entry.visitId
              : entry.categoryCode === 'JOB'
                ? activity.jobId === entry.jobId
                : entry.categoryCode === 'ASSESSMENT'
                  ? activity.assessmentId === entry.assessmentId
                  : !activity.jobId && !activity.visitId && !activity.assessmentId);
          const body = {
            ...(running
              ? {}
              : {
                  ...(unchangedActivity ? {} : activity),
                  userId: currentUser.role === 'FIELD' ? currentUser.id : value(data, 'userId'),
                }),
            startedAt,
            endedAt,
            note: value(data, 'note'),
          };
          if (entry) await save(`time-entries/${entry.id}`, { ...body, version: entry.version }, 'PATCH');
          else await save('time-entries', { ...body, idempotencyKey: keyFor(body) });
          onSaved(entry ? 'Time entry updated.' : 'Time entry added.');
        }}
      >
        {entry?.status === 'APPROVED' && (
          <p className="time-notice">
            This entry is approved. It stays approved, and your changes are kept in its history.
          </p>
        )}
        {running && (
          <p className="time-notice">
            A running timer allows changes to its start time and notes. Stop it before changing the employee or
            activity.
          </p>
        )}
        {!running && (
          <>
            {currentUser.role !== 'FIELD' && (
              <Field label="Team member" required>
                <Select name="userId" defaultValue={entry?.userId || selectedUserId} required>
                  <option value="">Select a team member</option>
                  {users
                    .filter((user) => user.active !== false || user.id === entry?.userId)
                    .map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.name}
                        {user.active === false ? ' · Inactive' : ''}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            <ActivityFields categories={categories} entry={entry} manual />
          </>
        )}
        <div className="form-row">
          <Field label="Start time" required>
            <input
              name="startedAt"
              type="datetime-local"
              step="1"
              required
              defaultValue={entry ? exactDateTimeInput(entry.startedAt) : companyDateTimeInput(new Date())}
            />
          </Field>
          {!running && (
            <Field label="End time" required>
              <input
                name="endedAt"
                type="datetime-local"
                step="1"
                required
                defaultValue={entry?.endedAt ? exactDateTimeInput(entry.endedAt) : ''}
              />
            </Field>
          )}
        </div>
        {!running && (
          <p className="time-help">
            Manual entries must be between one second and 24 hours, end in the past, and not overlap another entry.
            Start a Break timer to record unpaid breaks; existing breaks can be edited here.
          </p>
        )}
        <Field label="Notes">
          <textarea name="note" rows={3} maxLength={4000} defaultValue={entry?.note || ''} />
        </Field>
      </Form>
    </Modal>
  );
}

export function DeleteEntryDialog({ entry, onClose, onSaved }: DialogProps & { entry: TimeEntry }) {
  const keyFor = useRequestKey();
  return (
    <Modal title="Delete time entry" subtitle={`${entry.user.name} · ${entry.categoryName}`} onClose={onClose}>
      <Form
        onCancel={onClose}
        submitLabel="Delete entry"
        onSubmit={async () => {
          const body = { version: entry.version };
          await save(`time-entries/${entry.id}/delete`, { ...body, idempotencyKey: keyFor(body) });
          onSaved('Time entry deleted.');
        }}
      >
        <p className="time-notice">
          Delete {durationLabel(entry.durationSeconds, true)} recorded on {date(entry.startedAt)}? This removes the
          entry from timesheet totals. Its change history remains available.
        </p>
        {entry.status === 'PAID' && (
          <p className="time-notice warning">
            This entry was marked paid. Deleting it records a correction; it does not reverse any payment. Add a
            replacement entry if needed.
          </p>
        )}
      </Form>
    </Modal>
  );
}

const historyFields: { key: keyof TimeEntry; label: string; format?: (value: unknown) => string }[] = [
  { key: 'categoryName', label: 'Activity' },
  { key: 'userId', label: 'Employee ID' },
  { key: 'jobId', label: 'Job ID' },
  { key: 'visitId', label: 'Visit ID' },
  { key: 'assessmentId', label: 'Assessment ID' },
  {
    key: 'startedAt',
    label: 'Started',
    format: (value) => (value ? `${date(String(value))} ${time(String(value))}` : '—'),
  },
  {
    key: 'endedAt',
    label: 'Ended',
    format: (value) => (value ? `${date(String(value))} ${time(String(value))}` : 'Running'),
  },
  { key: 'durationSeconds', label: 'Duration', format: (value) => durationLabel(Number(value || 0), true) },
  { key: 'payable', label: 'Payable', format: (value) => (value ? 'Yes' : 'No') },
  { key: 'status', label: 'Review status', format: (value) => humanize(String(value)) },
  { key: 'note', label: 'Notes' },
  {
    key: 'deletedAt',
    label: 'Deleted',
    format: (value) => (value ? `${date(String(value))} ${time(String(value))}` : 'No'),
  },
];

/** Where a timer started and stopped, as the browser reported it. */
export function EntryLocationsDialog({ entry, onClose }: { entry: TimeEntry; onClose: () => void }) {
  return (
    <Modal
      title="Timer locations"
      subtitle={`${entry.user.name} · ${entry.categoryName} · ${date(entry.startedAt)}`}
      onClose={onClose}
    >
      <ul className="time-waypoints">
        {(entry.waypoints ?? []).map((waypoint) => (
          <li key={waypoint.kind}>
            <div>
              <strong>{waypointText(waypoint)}</strong>
              <small>
                Captured {date(waypoint.capturedAt)} at {time(waypoint.capturedAt)}
              </small>
            </div>
            <a className="text-link" href={waypointLink(waypoint)} target="_blank" rel="noopener noreferrer">
              Open in Google Maps
            </a>
          </li>
        ))}
      </ul>
      <p className="time-help">
        The browser reported these places when the timer was started or stopped on the person’s own device. “Within” is
        the browser’s own accuracy estimate. Nothing was tracked in between.
      </p>
    </Modal>
  );
}

export function EntryHistoryDialog({ entry, onClose }: { entry: TimeEntry; onClose: () => void }) {
  const history = useResource<TimeHistory>(`time-entries/${entry.id}/history`);
  return (
    <Modal
      title="Time entry history"
      subtitle={`${entry.user.name} · ${entry.categoryName} · ${getTimeZone()}`}
      onClose={onClose}
      wide
    >
      {history.loading ? (
        <Loading />
      ) : history.error ? (
        <ErrorMessage message={history.error} retry={history.reload} />
      ) : !history.data?.items.length ? (
        <Empty title="No history available" />
      ) : (
        <div className="time-history">
          {history.data.items.map((item) => (
            <section key={item.id}>
              <div className="time-history-heading">
                <div>
                  <strong>{humanize(item.action.replace(/^time\./, '').replaceAll('.', ' '))}</strong>
                  <small>
                    {item.actor?.name || 'System'} · {date(item.createdAt)} {time(item.createdAt)}
                  </small>
                </div>
                <Badge status={item.after?.status || item.before?.status} />
              </div>
              <dl>
                {historyFields
                  .filter(
                    (field) => JSON.stringify(item.before?.[field.key]) !== JSON.stringify(item.after?.[field.key]),
                  )
                  .map((field) => {
                    const format = (snapshot: Partial<TimeEntry> | null) => {
                      const input = snapshot?.[field.key];
                      if (input === undefined || input === null) return '—';
                      if (field.key === 'userId')
                        return snapshot?.user?.name || (input === entry.userId ? entry.user.name : String(input));
                      if (field.key === 'jobId')
                        return (
                          snapshot?.job?.title ||
                          (input === entry.jobId ? entry.job?.title : undefined) ||
                          String(input)
                        );
                      if (field.key === 'startedAt' || field.key === 'endedAt')
                        return `${date(String(input))} ${new Date(String(input)).toLocaleTimeString(undefined, { timeZone: getTimeZone(), hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
                      return field.format ? field.format(input) : String(input);
                    };
                    return (
                      <div key={field.key}>
                        <dt>{field.key === 'userId' ? 'Team member' : field.key === 'jobId' ? 'Job' : field.label}</dt>
                        <dd>
                          <span>{format(item.before)}</span>
                          <span aria-label="changed to">→</span>
                          <strong>{format(item.after)}</strong>
                        </dd>
                      </div>
                    );
                  })}
              </dl>
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
