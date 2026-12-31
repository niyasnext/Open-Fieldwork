'use client';
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  calendarDate,
  companyDateKey,
  getTimeZone,
  humanize,
  localInputToIso,
  save,
  type User,
  type Work,
} from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { chosenCrews, CrewChoices } from './crews';
import {
  MAX_VISITS_PER_FLOW,
  extraDates,
  rangeDates,
  scheduleBody,
  scheduleOptions,
  shiftLocalInputs,
  type ScheduleBody,
  type ScheduleKind,
} from '@/lib/visit-schedule';
import { Button, ErrorMessage, Field, Form, Modal, Select, value } from './ui';
import { teamReminderBody, teamReminderChoices } from '@/lib/team-reminder';
import { formFrom, patternFrom, type SeriesForm } from '@/lib/recurrence';
import { SeriesFields, SeriesSummary, useSeriesPreview } from './series-fields';
import { ScheduleHelper } from './schedule-helper';
import { mailVia } from '@/lib/mail-delivery';

/** Choose a timed, anytime or unscheduled visit; field names are startAt, endAt and date. */
export function VisitScheduleFields({
  kind,
  onKind,
  startAt,
  endAt,
  date,
  noun = 'visit',
}: {
  kind: ScheduleKind;
  onKind: (kind: ScheduleKind) => void;
  startAt?: string;
  endAt?: string;
  date?: string;
  noun?: 'visit' | 'assessment';
}) {
  return (
    <>
      <fieldset className="schedule-kind">
        <legend>When</legend>
        {scheduleOptions.map((option) => (
          <label key={option.kind} className={kind === option.kind ? 'selected' : undefined}>
            <input
              type="radio"
              name="scheduleKind"
              value={option.kind}
              checked={kind === option.kind}
              onChange={() => onKind(option.kind)}
            />
            <span>
              <strong>{option.label}</strong>
              <small>{option.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {kind === 'TIMED' && (
        <div className="form-row">
          <Field label="Start" required>
            <input type="datetime-local" name="startAt" required defaultValue={startAt} />
          </Field>
          <Field label="End" required>
            <input type="datetime-local" name="endAt" required defaultValue={endAt} />
          </Field>
        </div>
      )}
      {kind === 'ANYTIME' && (
        <Field label="Date" required hint={`The ${noun} can happen any time that day.`}>
          <input type="date" name="date" required defaultValue={date} />
        </Field>
      )}
      {kind === 'UNSCHEDULED' && (
        <p className="info-note">
          The {noun} waits in the schedule’s Unscheduled list. Give it a date before starting or completing it.
        </p>
      )}
    </>
  );
}

/** Read the schedule fields of a submitted form (local inputs become instants in the company time zone). */
export function readSchedule(data: FormData, kind: ScheduleKind): ScheduleBody {
  if (kind === 'TIMED')
    return scheduleBody(kind, {
      startAt: localInputToIso(value(data, 'startAt')),
      endAt: localInputToIso(value(data, 'endAt')),
    });
  return scheduleBody(kind, { date: value(data, 'date') });
}

export function VisitForm({
  jobId,
  onClose,
  onSaved,
}: {
  jobId?: string;
  onClose: () => void;
  onSaved: (message?: string) => void;
}) {
  const [kind, setKind] = useState<ScheduleKind>('TIMED');
  // A one-off visit or a repeating schedule ("Recurring"), with its repeat and end choices.
  const [recurring, setRecurring] = useState(false);
  const [series, setSeries] = useState<SeriesForm>(() => formFrom(null, companyDateKey(new Date())));
  const [chosenJob, setChosenJob] = useState('');
  const preview = useSeriesPreview(
    recurring ? jobId || chosenJob || null : null,
    recurring ? patternFrom(series) : null,
  );
  const [dates, setDates] = useState<string[]>([]);
  const [pending, setPending] = useState('');
  // More visits on chosen dates, or one a day through a last day.
  const [spread, setSpread] = useState<'custom' | 'range'>('custom');
  const [lastDay, setLastDay] = useState('');
  const users = useResource<User[]>('team');
  const jobs = useResource<Work[]>(jobId ? null : 'jobs');
  const multiple = !recurring && kind !== 'UNSCHEDULED';
  return (
    <Modal
      title="Schedule a visit"
      subtitle={`Make a plan. All dates and times are in ${getTimeZone()}.`}
      onClose={onClose}
    >
      <Form
        submitLabel={
          recurring
            ? series.preset === 'AS_NEEDED'
              ? 'Set up recurring job'
              : 'Schedule visits'
            : multiple && spread === 'range' && lastDay
              ? 'Schedule visits'
              : dates.length && multiple && spread === 'custom'
                ? `Schedule ${dates.length + 1} visits`
                : 'Schedule visit'
        }
        onCancel={onClose}
        onSubmit={async (data) => {
          const target = jobId || value(data, 'jobId');
          const assignedUserIds = data.getAll('assignedUserIds').map(String);
          // "Email team when assigned" (one-off visits; not for repeating series).
          const notifyTeam = data.get('notifyTeam') === 'on' ? { notifyTeam: true } : {};
          // The team reminder (one-off timed visits).
          const reminder = teamReminderBody(data);
          if (recurring) {
            const made = await save<{ visits: unknown[] }>(`jobs/${target}/recurrence`, {
              ...patternFrom(series),
              assignedUserIds,
              ...chosenCrews(data),
            });
            onSaved(
              made.visits.length
                ? `${made.visits.length} visits scheduled.`
                : 'Recurring job set up as needed. Add visits when they are needed.',
            );
            return;
          }
          const first = readSchedule(data, kind);
          // "Custom select": the same time (or anytime) on several chosen dates, created together.
          const firstDate =
            first.schedule === 'ANYTIME'
              ? first.date
              : first.schedule === 'TIMED'
                ? value(data, 'startAt').slice(0, 10)
                : '';
          const more = !multiple
            ? []
            : spread === 'range'
              ? rangeDates(firstDate, lastDay)
              : extraDates(dates, firstDate);
          if (!more.length) {
            await save(`jobs/${target}/visits`, {
              ...first,
              assignedUserIds,
              ...chosenCrews(data),
              ...notifyTeam,
              ...reminder,
            });
            onSaved(first.schedule === 'UNSCHEDULED' ? 'Visit added to the unscheduled list.' : undefined);
            return;
          }
          const visits = [
            first,
            ...more.map((day) => {
              if (first.schedule === 'ANYTIME') return { schedule: 'ANYTIME' as const, date: day };
              const shifted = shiftLocalInputs(value(data, 'startAt'), value(data, 'endAt'), day);
              return scheduleBody('TIMED', {
                startAt: localInputToIso(shifted.startInput),
                endAt: localInputToIso(shifted.endInput),
              });
            }),
          ].map((visit) => ({ ...visit, assignedUserIds, ...chosenCrews(data), ...notifyTeam, ...reminder }));
          await save(`jobs/${target}/visits/batch`, { visits });
          onSaved(`${visits.length} visits scheduled.`);
        }}
      >
        {!jobId && (
          <Field label="Job" required>
            <Select name="jobId" required value={chosenJob} onChange={(event) => setChosenJob(event.target.value)}>
              <option value="">Choose a job</option>
              {jobs.data
                ?.filter((job) => job.status === 'ACTIVE')
                .map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.title} · {job.client?.name}
                  </option>
                ))}
            </Select>
          </Field>
        )}
        <div className="segmented compact" role="radiogroup" aria-label="Schedule">
          {(
            [
              [false, 'One-off'],
              [true, 'Recurring'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={recurring === value}
              className={recurring === value ? 'selected' : ''}
              onClick={() => setRecurring(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {recurring ? (
          <>
            <SeriesFields form={series} onChange={setSeries} />
            {jobId || chosenJob ? (
              <SeriesSummary preview={preview} />
            ) : (
              <p className="series-summary">Choose a job to count the visits.</p>
            )}
            <p className="confirm-copy">
              Visits keep these local times in your company’s time zone and take the job’s line items. Invoices are
              created manually. Each job has one repeating schedule; change it later from the job’s Visits.
            </p>
          </>
        ) : (
          <VisitScheduleFields kind={kind} onKind={setKind} />
        )}
        {multiple && (
          <div className="field extra-dates">
            <span>More dates (optional)</span>
            <div className="segmented compact" role="radiogroup" aria-label="How to add more dates">
              {(
                [
                  ['custom', 'Custom select'],
                  ['range', 'Continuous range'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={spread === value}
                  className={spread === value ? 'selected' : ''}
                  onClick={() => setSpread(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {spread === 'range' ? (
              <>
                <Field
                  label="Every day through"
                  hint={`One visit a day from the first visit’s date through this day, ${MAX_VISITS_PER_FLOW} days at most.`}
                >
                  <input
                    type="date"
                    aria-label="Last day of the range"
                    value={lastDay}
                    onChange={(event) => setLastDay(event.target.value)}
                  />
                </Field>
              </>
            ) : (
              <>
                <div className="extra-dates-add">
                  <input
                    type="date"
                    aria-label="Another date for this visit"
                    value={pending}
                    onChange={(event) => setPending(event.target.value)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={!pending || dates.includes(pending) || dates.length + 1 >= MAX_VISITS_PER_FLOW}
                    onClick={() => {
                      setDates((current) => [...current, pending].sort());
                      setPending('');
                    }}
                  >
                    <Plus size={14} />
                    Add date
                  </Button>
                </div>
                {!!dates.length && (
                  <ul className="extra-dates-list">
                    {dates.map((day) => (
                      <li key={day}>
                        <span>
                          {calendarDate(day, {
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                        </span>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Remove ${day}`}
                          onClick={() => setDates((current) => current.filter((item) => item !== day))}
                        >
                          <X size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <small>
                  Each date gets its own visit with the same {kind === 'ANYTIME' ? 'anytime schedule' : 'times'} and
                  team, up to {MAX_VISITS_PER_FLOW} visits; dates need not be consecutive.
                </small>
              </>
            )}
          </div>
        )}
        <CrewChoices />
        <div className="field">
          <span>Assigned team members</span>
          {users.loading ? (
            <p className="muted">Loading team…</p>
          ) : users.error ? (
            <ErrorMessage message={users.error} retry={users.reload} />
          ) : (
            <div className="checkbox-list">
              {users.data
                ?.filter((user) => user.active !== false)
                .map((user) => (
                  <label key={user.id}>
                    <input type="checkbox" name="assignedUserIds" value={user.id} />
                    <span>
                      {user.name}
                      <small>{humanize(user.role)}</small>
                    </span>
                  </label>
                ))}
            </div>
          )}
          <small>
            Leave empty to schedule an unassigned visit.
            {kind !== 'TIMED' ? ' Anytime and unscheduled visits do not block anyone’s calendar.' : ''}
          </small>
        </div>
        {/* Find a Time: whether the time fits the team, and free times with drive time. */}
        {!recurring && kind === 'TIMED' && <ScheduleHelper jobId={jobId || chosenJob || null} />}
        {!recurring && kind !== 'UNSCHEDULED' && (
          <label className="inline-checkbox">
            <input type="checkbox" name="notifyTeam" />
            Email team when assigned
          </label>
        )}
        {!recurring && kind === 'TIMED' && <TeamReminderField />}
      </Form>
    </Modal>
  );
}

/** For work with a set time; anytime and unscheduled work has no start to remind before. */
export function TeamReminderField({ defaultValue }: { defaultValue?: number | null }) {
  return (
    <Field label="Team reminder" hint={`Emails the assigned team before the start, ${mailVia()}.`}>
      <Select
        name="teamReminderMinutes"
        defaultValue={defaultValue === null || defaultValue === undefined ? '' : String(defaultValue)}
      >
        {teamReminderChoices.map((choice) => (
          <option key={choice.label} value={choice.value === null ? '' : String(choice.value)}>
            {choice.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}
