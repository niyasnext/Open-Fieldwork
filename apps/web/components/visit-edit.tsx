'use client';
import { useState } from 'react';
import {
  calendarDate,
  companyDateKey,
  companyDateTimeInput,
  getTimeZone,
  humanize,
  save,
  type User,
  type Visit,
} from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { can } from '@/lib/permissions';
import { chosenCrews, CrewChoices } from './crews';
import { chosenTeam, rescheduleNotice } from '@/lib/visit-edit';
import {
  canNotifySchedule,
  scheduleChanged,
  scheduleKind,
  type ScheduleKind,
  type VisitPreset,
} from '@/lib/visit-schedule';
import { Trash2 } from 'lucide-react';
import { Button, ErrorMessage, Form, Modal } from './ui';
import { readSchedule, TeamReminderField, VisitScheduleFields } from './visit-form';
import { teamReminderBody } from '@/lib/team-reminder';
import { ScheduleHelper } from './schedule-helper';
import { mailQueued } from '@/lib/mail-delivery';

// Edit one visit: a new date, time or team applies to this visit only, and any visit can change between
// a set time, anytime and unscheduled. Rescheduling cancels reminders tied to the old time;
// administrators can also email the client the new time.
export function EditVisitDialog({
  visit,
  user,
  preset,
  onClose,
  onSaved,
  onChangeSeries,
}: {
  visit: Visit;
  user: User;
  /** A calendar drop fills in the new day (and time). */ preset?: VisitPreset;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** A recurring job's repeating schedule, changed from this visit. */ onChangeSeries?: () => void;
}) {
  const team = useResource<User[]>('team');
  const [notify, setNotify] = useState(false);
  // Save and update future visits.
  const [future, setFuture] = useState(false);
  // A visit with nothing recorded can be deleted; the server says what blocks it otherwise.
  const [deleting, setDeleting] = useState(false),
    [deleteError, setDeleteError] = useState(''),
    [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<ScheduleKind>(preset?.kind ?? scheduleKind(visit));
  const admin = user.role === 'ADMIN';
  // Without everyone's schedule, only this visit's date and time change.
  const timeOnly = !can(user, { schedule: true });
  const current = scheduleKind(visit);
  return (
    <Modal
      title={current === 'UNSCHEDULED' ? 'Schedule visit' : 'Edit visit'}
      subtitle={`Changes apply to this visit only. Times are in ${getTimeZone()}.`}
      onClose={onClose}
    >
      <Form
        submitLabel={future ? 'Save and update future visits' : 'Save visit'}
        onCancel={onClose}
        onSubmit={async (data) => {
          const body = readSchedule(data, kind);
          const { assignedUserIds } = chosenTeam(data, team);
          if (future && !assignedUserIds)
            throw new Error(
              'The team has not loaded, so the later visits cannot get it. Load the team first, or save only this visit.',
            );
          const rescheduled = scheduleChanged(visit, body, companyDateKey);
          const before = (visit.assignments ?? [])
            .map((assignment) => assignment.userId)
            .sort()
            .join();
          // Chosen crews add their members to the people ticked here.
          const crews = chosenCrews(data);
          const reassigned =
            !timeOnly &&
            ((!!assignedUserIds && before !== [...new Set(assignedUserIds)].sort().join()) || !!crews.crewIds);
          // The people added to the team are emailed when asked (only for this visit, not later ones).
          const notifyTeam = reassigned && data.get('notifyTeam') === 'on' ? { notifyTeam: true } : {};
          // The team reminder, sent only when it changed.
          const reminder = teamReminderBody(data, visit.teamReminderMinutes ?? null);
          if (!future && !rescheduled && !reassigned && !('teamReminderMinutes' in reminder)) {
            onSaved('No changes to save.');
            return;
          }
          // With future visits, the time of day and team shown here go to the later visits even when this one is unchanged.
          const saved = await save<{ updatedFuture?: number }>(
            `visits/${visit.id}`,
            future
              ? { ...body, assignedUserIds, ...crews, applyToFuture: true, ...notifyTeam, ...reminder }
              : {
                  ...(rescheduled ? body : {}),
                  ...(reassigned ? { assignedUserIds, ...crews, ...notifyTeam } : {}),
                  ...reminder,
                },
            'PATCH',
          );
          if (future) {
            const count = saved.updatedFuture ?? 0;
            onSaved(
              count
                ? `Visit saved and ${count} later ${count === 1 ? 'visit' : 'visits'} updated.`
                : 'Visit saved; no later visits needed changes.',
            );
            return;
          }
          const done =
            body.schedule === 'UNSCHEDULED'
              ? 'Visit moved to the unscheduled list.'
              : current === 'UNSCHEDULED'
                ? 'Visit scheduled.'
                : rescheduled
                  ? 'Visit rescheduled.'
                  : reassigned
                    ? 'Visit team updated.'
                    : 'Team reminder updated.';
          if (!(admin && notify && rescheduled && canNotifySchedule(body, Date.now(), companyDateKey(new Date())))) {
            onSaved(done);
            return;
          }
          // The visit is already saved; a failed notice is reported without undoing the reschedule.
          try {
            await save(`visits/${visit.id}/reminders`, rescheduleNotice);
            onSaved(`${done} The client notice was ${mailQueued()}.`);
          } catch (failure) {
            onSaved(
              `${done} The client notice was not queued: ${failure instanceof Error ? failure.message : 'unknown error'}`,
            );
          }
        }}
      >
        {preset && (
          <p className="info-note" role="note">
            {preset.note ??
              (preset.kind === 'UNSCHEDULED'
                ? 'Moving this visit to the unscheduled list removes its date and time.'
                : `Moving this visit to ${calendarDate(preset.date!, { weekday: 'long', month: 'short', day: 'numeric' })}. Check the time, then save.`)}
          </p>
        )}
        <VisitScheduleFields
          kind={kind}
          onKind={setKind}
          startAt={
            preset?.startInput ?? (visit.startAt && !visit.anytime ? companyDateTimeInput(visit.startAt) : undefined)
          }
          endAt={preset?.endInput ?? (visit.endAt && !visit.anytime ? companyDateTimeInput(visit.endAt) : undefined)}
          date={preset?.date ?? (visit.startAt ? companyDateKey(visit.startAt) : undefined)}
        />
        {timeOnly ? (
          <p className="reminder-help">
            You can change the date and time of visits you are assigned to. The team stays as it is.
          </p>
        ) : (
          <>
            <CrewChoices />
            <div className="field">
              <span>Assigned team members</span>
              {team.loading ? (
                <p className="muted">Loading team…</p>
              ) : team.error ? (
                <ErrorMessage message={team.error} retry={team.reload} />
              ) : (
                <div className="checkbox-list">
                  {team.data?.map((member) => (
                    <label key={member.id}>
                      <input
                        name="assignedUserIds"
                        type="checkbox"
                        value={member.id}
                        defaultChecked={visit.assignments?.some((assignment) => assignment.userId === member.id)}
                      />
                      <span>
                        {member.name}
                        <small>{humanize(member.role)}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <small>
                Leave empty for an unassigned visit. Overlapping timed visits for the same person are refused; anytime
                and unscheduled visits do not block anyone.
              </small>
            </div>
            {/* Find a Time: whether the time fits the team, and free times with drive time. */}
            {!timeOnly && kind === 'TIMED' && (
              <ScheduleHelper
                propertyId={visit.job?.property?.id ?? null}
                jobId={visit.jobId}
                exceptVisitId={visit.id}
              />
            )}
            {kind !== 'UNSCHEDULED' && (
              <label className="inline-checkbox">
                <input type="checkbox" name="notifyTeam" />
                Email people added to the team
              </label>
            )}
            {kind === 'TIMED' && <TeamReminderField defaultValue={visit.teamReminderMinutes} />}
          </>
        )}
        {!timeOnly && visit.startAt && visit.status === 'SCHEDULED' && kind !== 'UNSCHEDULED' && (
          <label className="inline-checkbox">
            <input type="checkbox" checked={future} onChange={(event) => setFuture(event.target.checked)} />
            Also give this job’s later scheduled visits this time of day and team (each keeps its date)
          </label>
        )}
        {onChangeSeries && !preset && visit.startAt && visit.status === 'SCHEDULED' && (
          <p className="reminder-help">
            To change how the visits repeat (the days, how often or when they end),{' '}
            <button type="button" className="text-link" onClick={onChangeSeries}>
              change the repeating schedule from this visit
            </button>
            .
          </p>
        )}
        <p className="reminder-help">
          A new date or time cancels reminders tied to the old one; enabled reminders follow the new schedule, and an
          unscheduled visit gets none.
          {visit.clientConfirmedAt ? ' The client confirmed the current time; a change clears that confirmation.' : ''}
        </p>
        {admin ? (
          kind !== 'UNSCHEDULED' && (
            <label className="inline-checkbox">
              <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
              Email the client the new date or time (if it changed and is still ahead)
            </label>
          )
        ) : (
          <p className="reminder-help">Administrators can email the client about a new time.</p>
        )}
      </Form>
      {!preset && can(user, { scheduleDelete: true }) && (
        <div className="visit-delete">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setDeleteError('');
              setDeleting(true);
            }}
          >
            <Trash2 size={14} />
            Delete visit
          </Button>
        </div>
      )}
      {deleting && (
        <Modal
          title="Delete this visit?"
          subtitle={visit.job?.title ? `Job #${visit.job.number} · ${visit.job.title}` : undefined}
          onClose={() => {
            if (!busy) setDeleting(false);
          }}
        >
          <p className="confirm-copy">
            The visit is removed with its team, prices and unanswered forms. The job and its other visits stay as they
            are. A visit with recorded work (a start or completion, time, reminders, an invoice, a client confirmation
            or a completed form) cannot be deleted; cancel it instead. This cannot be undone.
          </p>
          {deleteError && <ErrorMessage message={deleteError} />}
          <div className="form-footer">
            <Button variant="secondary" disabled={busy} onClick={() => setDeleting(false)}>
              Keep visit
            </Button>
            <Button
              variant="danger"
              busy={busy}
              onClick={async () => {
                setBusy(true);
                setDeleteError('');
                try {
                  await save(`visits/${encodeURIComponent(visit.id)}`, {}, 'DELETE');
                  setDeleting(false);
                  onSaved('Visit deleted.');
                } catch (problem) {
                  setDeleteError(problem instanceof Error ? problem.message : 'The visit could not be deleted.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Delete visit
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
