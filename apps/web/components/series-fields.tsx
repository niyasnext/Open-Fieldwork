'use client';
import { useEffect, useState } from 'react';
import { calendarDate, save } from '@/lib/api';
import {
  choosePreset,
  ordinal,
  presets,
  withStartDate,
  previewLine,
  toggle,
  weekdayLetters,
  weekdayNames,
  type CustomState,
  type EndUnit,
  type PresetKey,
  type SeriesForm,
  type SeriesPattern,
  type SeriesPreview,
} from '@/lib/recurrence';
import { Field, Select } from './ui';

export const seriesDay = (day: string) => calendarDate(day, { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * The start date, times or Anytime, Repeats (the preset choices for the start date, or a custom schedule) and Ends
 * after or Ends on. Controlled; the caller keeps the form state.
 */
export function SeriesFields({
  form,
  onChange,
  startLabel = 'Start date',
}: {
  form: SeriesForm;
  onChange: (form: SeriesForm) => void;
  startLabel?: string;
}) {
  const set = (patch: Partial<SeriesForm>) => onChange({ ...form, ...patch });
  const setCustom = (patch: Partial<CustomState>) => set({ custom: { ...form.custom, ...patch } });
  const choices = presets(form.startDate || '2026-01-01');
  // "As needed": no visits are made, so there are no times and no end.
  const asNeeded = form.preset === 'AS_NEEDED';
  return (
    <div className="series-fields">
      <div className="form-row">
        <Field label={startLabel} required>
          <input
            type="date"
            aria-label={startLabel}
            required
            value={form.startDate}
            onChange={(event) => onChange(withStartDate(form, event.target.value))}
          />
        </Field>
        {!asNeeded && (
          <>
            <Field label="Start time">
              <input
                type="time"
                aria-label="Start time"
                value={form.anytime ? '' : form.startTime}
                disabled={form.anytime}
                required={!form.anytime}
                onChange={(event) => set({ startTime: event.target.value })}
              />
            </Field>
            <Field label="End time">
              <input
                type="time"
                aria-label="End time"
                value={form.anytime ? '' : form.endTime}
                disabled={form.anytime}
                required={!form.anytime}
                onChange={(event) => set({ endTime: event.target.value })}
              />
            </Field>
          </>
        )}
      </div>
      {!asNeeded && (
        <label className="inline-checkbox">
          <input
            type="checkbox"
            aria-label="Anytime"
            checked={form.anytime}
            onChange={(event) => set({ anytime: event.target.checked })}
          />
          Anytime (a date but no set time)
        </label>
      )}
      <Field label="Repeats">
        <Select
          aria-label="Repeats"
          value={form.preset}
          onChange={(event) => onChange(choosePreset(form, event.target.value as PresetKey))}
        >
          {choices.map((choice) => (
            <option key={choice.key} value={choice.key}>
              {choice.label}
            </option>
          ))}
          <option value="CUSTOM">Custom schedule…</option>
        </Select>
      </Field>
      {form.preset === 'CUSTOM' && (
        <fieldset className="series-custom">
          <legend>Custom schedule</legend>
          <div className="series-every">
            <span>Every</span>
            <input
              type="number"
              aria-label="Repeat every"
              min={1}
              max={99}
              value={form.custom.interval}
              onChange={(event) => setCustom({ interval: Number(event.target.value) })}
            />
            <Select
              aria-label="Interval type"
              value={form.custom.every}
              onChange={(event) => setCustom({ every: event.target.value as CustomState['every'] })}
            >
              <option value="DAY">{form.custom.interval === 1 ? 'Day' : 'Days'}</option>
              <option value="WEEK">{form.custom.interval === 1 ? 'Week' : 'Weeks'}</option>
              <option value="MONTH">{form.custom.interval === 1 ? 'Month' : 'Months'}</option>
              <option value="YEAR">{form.custom.interval === 1 ? 'Year' : 'Years'}</option>
            </Select>
          </div>
          {form.custom.every === 'WEEK' && (
            <div className="series-days" role="group" aria-label="On these days">
              {weekdayLetters.map((letter, day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={form.custom.weekdays.includes(day)}
                  aria-label={weekdayNames[day]}
                  className={form.custom.weekdays.includes(day) ? 'selected' : undefined}
                  onClick={() => setCustom({ weekdays: toggle(form.custom.weekdays, day) })}
                >
                  {letter}
                </button>
              ))}
            </div>
          )}
          {form.custom.every === 'MONTH' && (
            <>
              <div className="segmented compact" role="radiogroup" aria-label="Monthly on">
                {(
                  [
                    ['DAYS', 'Day of month'],
                    ['WEEKDAYS', 'Day of week'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={form.custom.monthMode === mode}
                    className={form.custom.monthMode === mode ? 'selected' : ''}
                    onClick={() => setCustom({ monthMode: mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {form.custom.monthMode === 'DAYS' ? (
                <div className="series-month-days" role="group" aria-label="Days of the month">
                  {[...Array.from({ length: 31 }, (_, index) => index + 1), 'LAST' as const].map((day) => (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={form.custom.monthDays.includes(day)}
                      className={`${form.custom.monthDays.includes(day) ? 'selected' : ''}${day === 'LAST' ? ' wide' : ''}`}
                      onClick={() => setCustom({ monthDays: toggle(form.custom.monthDays, day) })}
                    >
                      {day === 'LAST' ? 'Last day' : day}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="series-month-weeks" role="group" aria-label="Weekdays of the month">
                  {[1, 2, 3, 4].map((week) => (
                    <div key={week}>
                      <span>{ordinal(week)}</span>
                      {weekdayLetters.map((letter, day) => {
                        const chosen = form.custom.monthWeekdays.some(
                          (item) => item.week === week && item.weekday === day,
                        );
                        return (
                          <button
                            key={day}
                            type="button"
                            aria-pressed={chosen}
                            aria-label={`${ordinal(week)} ${weekdayNames[day]}`}
                            className={chosen ? 'selected' : undefined}
                            onClick={() =>
                              setCustom({ monthWeekdays: toggle(form.custom.monthWeekdays, { week, weekday: day }) })
                            }
                          >
                            {letter}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {form.custom.every === 'YEAR' && (
            <small>On the start date’s month and day each time (29 February falls on the 28th in other years).</small>
          )}
        </fieldset>
      )}
      {asNeeded && (
        <p className="info-note" role="note">
          No visits are made now. The job stays recurring; add visits to it when they are needed, or change the schedule
          later.
        </p>
      )}
      {!asNeeded && (
        <fieldset className="series-ends">
          <legend>Ends</legend>
          <label className="series-end-option">
            <input
              type="radio"
              name="seriesEnds"
              aria-label="Ends after a length of time"
              checked={form.endsMode === 'AFTER'}
              onChange={() => set({ endsMode: 'AFTER' })}
            />
            Ends after
            <input
              type="number"
              aria-label="Ends after"
              min={1}
              max={999}
              value={form.after}
              disabled={form.endsMode !== 'AFTER'}
              onChange={(event) => set({ after: Number(event.target.value) })}
            />
            <Select
              aria-label="Ends after unit"
              value={form.unit}
              disabled={form.endsMode !== 'AFTER'}
              onChange={(event) => set({ unit: event.target.value as EndUnit })}
            >
              <option value="DAYS">Days</option>
              <option value="WEEKS">Weeks</option>
              <option value="MONTHS">Months</option>
              <option value="YEARS">Years</option>
            </Select>
          </label>
          <label className="series-end-option">
            <input
              type="radio"
              name="seriesEnds"
              aria-label="Ends on a date"
              checked={form.endsMode === 'ON'}
              onChange={() => set({ endsMode: 'ON', on: form.on < form.startDate ? form.startDate : form.on })}
            />
            Ends on
            <input
              type="date"
              aria-label="Ends on"
              value={form.on}
              disabled={form.endsMode !== 'ON'}
              onChange={(event) => set({ on: event.target.value })}
            />
          </label>
        </fieldset>
      )}
    </div>
  );
}

/** The quick reference: asks the API how many visits the pattern makes (and, for a change, what it replaces). */
export function useSeriesPreview(
  jobId: string | null,
  body: (SeriesPattern & { from?: string; assignedUserIds?: string[] }) | null,
) {
  const key = jobId && body ? JSON.stringify(body) : '';
  const [state, setState] = useState<{ key: string; data: SeriesPreview | null; error: string }>({
    key: '',
    data: null,
    error: '',
  });
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = window.setTimeout(() => {
      save<SeriesPreview>(`jobs/${encodeURIComponent(jobId!)}/recurrence/preview`, JSON.parse(key))
        .then((data) => {
          if (live) setState({ key, data, error: '' });
        })
        .catch((failure) => {
          if (live)
            setState({
              key,
              data: null,
              error: failure instanceof Error ? failure.message : 'Unable to count the visits.',
            });
        });
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, jobId]);
  return {
    data: state.key === key ? state.data : null,
    error: state.key === key ? state.error : '',
    loading: !!key && state.key !== key,
  };
}

export function SeriesSummary({ preview }: { preview: ReturnType<typeof useSeriesPreview> }) {
  const text =
    preview.error ||
    (preview.data
      ? `${previewLine(preview.data, seriesDay)}${preview.data.visits && !preview.data.tooMany ? ` · ${preview.data.description}` : ''}`
      : 'Counting visits…');
  return (
    <p
      className={`series-summary${preview.error || preview.data?.tooMany ? ' problem' : ''}`}
      role="status"
      aria-live="polite"
    >
      {text}
    </p>
  );
}
