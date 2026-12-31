'use client';
import { useState } from 'react';
import { companyDateKey, humanize, save, type User, type Visit } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { formFrom, patternFrom, replaceWarning, type SeriesForm, type SeriesView } from '@/lib/recurrence';
import { chosenCrews, CrewChoices } from './crews';
import { SeriesFields, SeriesSummary, seriesDay, useSeriesPreview } from './series-fields';
import { ErrorMessage, Field, Form, Loading, Modal } from './ui';

/**
 * Change a recurring job's repeating schedule, from today (the job's Visits card) or from a visit ("Save and update
 * future visits"). The quick reference counts the new visits; the warning lists what is replaced and kept and needs
 * "I understand" before the upcoming visits are regenerated.
 */
export function ChangeSeriesDialog({
  jobId,
  visit,
  onClose,
  onSaved,
}: {
  jobId: string;
  /** From this visit's date. */ visit?: Visit;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const current = useResource<SeriesView & { visits: Visit[] }>(`jobs/${encodeURIComponent(jobId)}/recurrence`);
  const team = useResource<User[]>('team');
  return (
    <Modal
      title="Change repeating schedule"
      subtitle={
        visit?.startAt
          ? `From the visit on ${seriesDay(companyDateKey(visit.startAt))}. Earlier visits stay as they are.`
          : 'Upcoming visits follow the new schedule; earlier ones stay as they are.'
      }
      onClose={onClose}
      wide
    >
      {current.loading || team.loading ? (
        <Loading />
      ) : current.error || team.error ? (
        <ErrorMessage message={current.error || team.error} retry={current.error ? current.reload : team.reload} />
      ) : !current.data?.series ? (
        <p className="muted">This job has no repeating schedule.</p>
      ) : (
        <ChangeSeriesForm
          jobId={jobId}
          view={current.data}
          visit={visit}
          team={team.data ?? []}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </Modal>
  );
}

function ChangeSeriesForm({
  jobId,
  view,
  visit,
  team,
  onClose,
  onSaved,
}: {
  jobId: string;
  view: SeriesView & { visits: Visit[] };
  visit?: Visit;
  team: User[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = companyDateKey(new Date());
  const series = view.series!;
  const [form, setForm] = useState<SeriesForm>(() => {
    const start = formFrom(series, today);
    if (!visit?.startAt) return start;
    // From a visit, the new pattern starts on its date; a series that ends "after" a length keeps its last date.
    const dates = view.visits
      .filter((row) => row.startAt)
      .map((row) => companyDateKey(row.startAt!))
      .sort();
    const last = dates[dates.length - 1] ?? today;
    return {
      ...formFrom({ ...series, startDate: companyDateKey(visit.startAt) }, today),
      ...(start.endsMode === 'AFTER' ? { endsMode: 'ON' as const, on: last } : {}),
    };
  });
  const [from, setFrom] = useState(visit?.startAt ? companyDateKey(visit.startAt) : today);
  const [understood, setUnderstood] = useState(false);
  const pattern = patternFrom(form);
  const preview = useSeriesPreview(jobId, { ...pattern, from });
  const warning = preview.data ? replaceWarning(preview.data, seriesDay) : '';
  return (
    <Form
      submitLabel="Update schedule"
      onCancel={onClose}
      onSubmit={async (data) => {
        if (warning && !understood) throw new Error('Tick “I understand” to replace the upcoming visits.');
        const assignedUserIds = data.getAll('assignedUserIds').map(String);
        const saved = await save<{ removed: number; created: number }>(
          `jobs/${encodeURIComponent(jobId)}/recurrence`,
          { ...pattern, from, assignedUserIds, ...chosenCrews(data), confirmReplace: understood },
          'PUT',
        );
        onSaved(
          `Schedule updated: ${saved.created} ${saved.created === 1 ? 'visit' : 'visits'} from ${seriesDay(from)}${saved.removed ? `, ${saved.removed} replaced` : ''}.`,
        );
      }}
    >
      {!visit && (
        <Field label="Changes apply from" required hint="Visits before this date stay as they are.">
          <input
            type="date"
            required
            min={today}
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              setUnderstood(false);
            }}
          />
        </Field>
      )}
      <SeriesFields
        form={form}
        onChange={(next) => {
          setForm(next);
          setUnderstood(false);
        }}
      />
      <SeriesSummary preview={preview} />
      <CrewChoices />
      <div className="field">
        <span>Assigned team members</span>
        <div className="checkbox-list">
          {team
            .filter((member) => member.active !== false)
            .map((member) => (
              <label key={member.id}>
                <input
                  type="checkbox"
                  name="assignedUserIds"
                  value={member.id}
                  defaultChecked={series.assignedUserIds?.includes(member.id)}
                />
                <span>
                  {member.name}
                  <small>{humanize(member.role)}</small>
                </span>
              </label>
            ))}
        </div>
        <small>The new visits get this team and the job’s current line items.</small>
      </div>
      {warning && (
        <div className="series-warning" role="alert">
          <p>{warning}</p>
          <label className="inline-checkbox">
            <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />I
            understand
          </label>
        </div>
      )}
      <p className="reminder-help">
        A month-end invoicing plan made with the schedule follows its new last visit; a plan set under Invoicing stays
        as it is.
      </p>
    </Form>
  );
}
