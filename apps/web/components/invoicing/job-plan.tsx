'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, Eye, Plus, Settings2 } from 'lucide-react';
import { companyDateKey, save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import type {
  InvoicingCustom,
  InvoicingMode,
  InvoicingPlan,
  InvoicingPlanInput,
  InvoicingPlanPreview,
} from '@/lib/invoicing-types';
import { invoicingModeLabel } from '@/lib/invoicing-presentation';
import { Button, ErrorMessage, Field, Loading, Modal, SectionTitle, Select } from '../ui';
import { InvoicingReasons, InvoicingStatus } from './shared';
import { InvoicingReminderDialog } from './reminder-dialog';
import { ManualInvoicingDialog } from './manual-reminder';

export function JobInvoicingPlan({
  job,
  refresh,
  notify,
}: {
  job: Work;
  refresh: number;
  notify: (message: string) => void;
}) {
  const resource = useResource<InvoicingPlan>(`jobs/${job.id}/invoicing-plan`, refresh);
  const [dialog, setDialog] = useState<'plan' | 'manual' | null>(null),
    [reminderId, setReminderId] = useState<string | null>(null);
  const plan = resource.data;
  return (
    <section id="invoicing-plan" className="card invoicing-job-plan">
      <SectionTitle
        title="Invoicing plan"
        description="Internal reminders for preparing this job’s draft invoices."
        action={
          <div className="invoicing-actions">
            {plan?.capabilities.canEdit && (
              <Button type="button" variant="secondary" onClick={() => setDialog('plan')}>
                <Settings2 size={14} />
                Edit plan
              </Button>
            )}
            {job.status !== 'ARCHIVED' && plan?.capabilities.canEdit && (
              <Button type="button" variant="ghost" onClick={() => setDialog('manual')}>
                <Plus size={14} />
                Add reminder
              </Button>
            )}
          </div>
        }
      />
      {resource.loading && !plan ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        plan && (
          <>
            <div className="invoicing-plan-summary">
              <CalendarDays size={20} />
              <div>
                <strong>{invoicingModeLabel(plan.mode)}</strong>
                <p>
                  {plan.origin === 'LEGACY'
                    ? 'No historical work was enrolled. Set up a plan explicitly to begin.'
                    : plan.origin === 'DEFAULT'
                      ? 'Default plan for this job. Change it to suit your billing process.'
                      : 'This job has an explicitly configured plan.'}
                </p>
                {plan.startDate && (
                  <small>
                    {dateLabel(plan.startDate)}
                    {plan.endDate
                      ? ` – ${dateLabel(plan.endDate)}`
                      : plan.openEnded
                        ? ' onwards, no end date'
                        : ''} · {plan.timeZone}
                  </small>
                )}
                {plan.openEnded && plan.generatedThrough && (
                  <small>
                    Reminders are kept a year ahead, through {dateLabel(plan.generatedThrough, { year: 'numeric' })} for
                    now; the next ones are added as time passes.
                  </small>
                )}
              </div>
            </div>
            {plan.billingBasis === 'MANUAL' && job.recurrence && (
              <p className="invoicing-notice warning">
                Choose a recurring billing method before preparing recurring invoices. Reminder timing does not choose a
                price.
              </p>
            )}
            <div className="invoicing-plan-reminders">
              {plan.reminders.slice(0, 6).map((reminder) => (
                <button type="button" key={reminder.id} onClick={() => setReminderId(reminder.id)}>
                  <div>
                    <strong>{dateLabel(reminder.dueDate, { year: 'numeric' })}</strong>
                    <small>
                      {reminder.assignee?.name || 'Unassigned'}
                      {reminder.manuallyEdited && ' · Edited individually'}
                    </small>
                  </div>
                  <InvoicingStatus reminder={reminder} />
                </button>
              ))}
            </div>
            <Link className="text-link" href={`/invoicing?jobId=${job.id}`}>
              View this job’s reminder queue and history
            </Link>
            <p className="invoicing-help">
              Preparing a draft remains a staff action. No customer messages, automatic invoice issue, or payments are
              scheduled here.
            </p>
          </>
        )
      )}
      {dialog === 'plan' && plan && (
        <InvoicingPlanDialog
          initial={plan}
          recurring={!!job.recurrence}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void resource.reload();
            notify('Invoicing plan saved.');
          }}
        />
      )}
      {dialog === 'manual' && (
        <ManualInvoicingDialog
          initialJobId={job.id}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void resource.reload();
            notify('Internal invoicing reminder added.');
          }}
        />
      )}
      {reminderId && (
        <InvoicingReminderDialog
          id={reminderId}
          onClose={() => setReminderId(null)}
          notify={notify}
          onChanged={resource.reload}
        />
      )}
    </section>
  );
}

function InvoicingPlanDialog({
  initial,
  recurring,
  onClose,
  onSaved,
}: {
  initial: InvoicingPlan;
  recurring: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState<InvoicingMode>(initial.mode),
    [startDate, setStartDate] = useState(initial.startDate || ''),
    [endDate, setEndDate] = useState(initial.endDate || '');
  const [custom, setCustom] = useState<InvoicingCustom>(
      initial.custom || { unit: 'MONTH', interval: 1, monthDays: ['LAST'] },
    ),
    [includePast, setIncludePast] = useState(false);
  // A calendar plan may run with no end date.
  const [noEnd, setNoEnd] = useState(!!initial.openEnded);
  const [preview, setPreview] = useState<{ key: string; value: InvoicingPlanPreview } | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState<'preview' | 'save' | null>(null),
    [discard, setDiscard] = useState(false);
  const [touched, setTouched] = useState(false),
    [closeNotice, setCloseNotice] = useState(false);
  const form = useRef<HTMLFormElement>(null),
    generation = useRef(0);
  const calendar = mode === 'MONTH_END' || mode === 'CUSTOM';
  const body: InvoicingPlanInput = {
    version: initial.version,
    mode,
    ...(calendar
      ? { startDate, ...(noEnd ? {} : { endDate }), includePast }
      : mode === 'ON_CLOSE' && initial.billingBasis === 'FIXED_PERIOD' && startDate
        ? { startDate }
        : {}),
    ...(mode === 'CUSTOM' ? { custom } : {}),
  };
  const key = JSON.stringify(body),
    current = preview?.key === key ? preview.value : null;
  function close() {
    if (busy === 'save') setCloseNotice(true);
    else if (touched) setDiscard(true);
    else onClose();
  }
  useEffect(() => {
    if (!touched) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [touched]);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  async function run(kind: 'preview' | 'save') {
    if (busy) return;
    if (kind === 'save' && !current) {
      setError('Preview this exact plan before saving.');
      return;
    }
    if (!form.current?.reportValidity()) return;
    setError('');
    setBusy(kind);
    const requestGeneration = ++generation.current;
    try {
      if (kind === 'preview') {
        const result = await save<InvoicingPlanPreview>(`jobs/${initial.jobId}/invoicing-plan/preview`, body);
        if (generation.current === requestGeneration) setPreview({ key, value: result });
      } else {
        await save(`jobs/${initial.jobId}/invoicing-plan`, body, 'PATCH');
        onSaved();
      }
    } catch (error) {
      if (generation.current === requestGeneration)
        setError(error instanceof Error ? error.message : 'Unable to update the plan.');
    } finally {
      if (generation.current === requestGeneration) setBusy(null);
    }
  }
  return (
    <Modal
      title="Invoicing reminder plan"
      subtitle="Choose when staff should prepare invoices. Billing prices remain separate."
      onClose={close}
      wide
    >
      <form
        ref={form}
        onChange={() => setTouched(true)}
        onSubmit={(event) => {
          event.preventDefault();
          void run('save');
        }}
      >
        <fieldset className="form-fields" disabled={!!busy}>
          <Field label="When to remind staff">
            <Select
              value={mode}
              onChange={(event) => {
                const next = event.target.value as InvoicingMode;
                setMode(next);
                if (['MONTH_END', 'CUSTOM'].includes(next) && !startDate) setStartDate(companyDateKey(new Date()));
              }}
            >
              {(['NONE', 'ON_CLOSE', 'AFTER_VISIT', 'MONTH_END', 'CUSTOM'] as const).map((option) => (
                <option
                  key={option}
                  value={option}
                  disabled={
                    option === 'AFTER_VISIT'
                      ? !recurring || initial.billingBasis !== 'PER_VISIT'
                      : ['MONTH_END', 'CUSTOM'].includes(option)
                        ? !recurring || initial.billingBasis === 'MANUAL'
                        : false
                  }
                >
                  {invoicingModeLabel(option)}
                </option>
              ))}
            </Select>
          </Field>
          {calendar && (
            <div className="form-row">
              <Field label="Schedule starts" required>
                <input
                  type="date"
                  required
                  min="1900-01-01"
                  max="2200-12-31"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </Field>
              {!noEnd && (
                <Field label="Schedule ends (inclusive)" required>
                  <input
                    type="date"
                    required
                    min={startDate || '1900-01-01'}
                    max="2200-12-31"
                    value={endDate}
                    onChange={(event) => setEndDate(event.target.value)}
                  />
                </Field>
              )}
            </div>
          )}
          {calendar && (
            <label className="inline-checkbox">
              <input type="checkbox" checked={noEnd} onChange={(event) => setNoEnd(event.target.checked)} />
              No end date: keep a year of reminders ahead and add the next ones as time passes
            </label>
          )}
          {mode === 'ON_CLOSE' && initial.billingBasis === 'FIXED_PERIOD' && (
            <Field
              label="Fixed-period service start (optional)"
              hint="When omitted, the earliest visit date is used. Existing invoices can still block overlapping coverage."
            >
              <input
                type="date"
                min="1900-01-01"
                max="2200-12-31"
                value={startDate}
                onChange={(event) => setStartDate(event.target.value)}
              />
            </Field>
          )}
          {mode === 'CUSTOM' && (
            <CustomFields
              value={custom}
              onChange={(value) => {
                setCustom(value);
                setTouched(true);
              }}
            />
          )}
          {calendar && (
            <label className="inline-checkbox">
              <input type="checkbox" checked={includePast} onChange={(event) => setIncludePast(event.target.checked)} />
              Explicitly include reminder dates before today
            </label>
          )}
        </fieldset>
        <p className="invoicing-help">
          Calendar plans with an end date cover up to five years and 366 reminders; with no end date they start with a
          year of reminders and continue in the same rhythm until you set an end or close the job. Numbered dates
          missing from a month are skipped. “Last day” uses the actual month end. New service windows use the current
          company time zone, shown in the preview. Existing coverage keeps its original time zone.
        </p>
        <p className="invoicing-help">
          Editing preserves already-due work, individually edited exceptions and resolved history. Only future
          unmodified calendar reminders are replaced. Choosing no automatic reminders does not dismiss existing due
          work.
        </p>
        {error && <ErrorMessage message={error} />}
        {closeNotice && busy === 'save' && (
          <p role="status" className="invoicing-help">
            Please wait for the plan save to finish.
          </p>
        )}
        <div className="form-footer">
          <Button type="button" variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="secondary"
            busy={busy === 'preview'}
            disabled={busy === 'save'}
            onClick={() => void run('preview')}
          >
            <Eye size={14} />
            Preview plan
          </Button>
          <Button type="submit" busy={busy === 'save'} disabled={!current || !!busy}>
            Save plan
          </Button>
        </div>
      </form>
      {preview && !current && (
        <p className="invoicing-help" role="status">
          The plan changed. Preview again before saving.
        </p>
      )}
      {current && (
        <section className="invoicing-plan-preview">
          <h3>Schedule preview</h3>
          <InvoicingReasons reasons={current.warnings} />
          <p className="invoicing-help">
            {current.retainedReminderIds.length} existing reminders retained · {current.replacedReminderIds.length}{' '}
            future reminders replaced.{' '}
            {current.mode === 'ON_CLOSE' || current.mode === 'AFTER_VISIT'
              ? 'This plan responds only to future completion events.'
              : ''}
          </p>
          {current.dates.length > 0 && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Staff reminder</th>
                    <th scope="col">Service window</th>
                  </tr>
                </thead>
                <tbody>
                  {current.dates.map((item, index) => (
                    <tr key={`${item.dueDate}:${index}`}>
                      <td>
                        {dateLabel(item.dueDate, { year: 'numeric' })}
                        {item.past && <span className="badge amber">Past date</span>}
                      </td>
                      <td>
                        {item.coverageStartDate} – {item.coverageEndDate}
                        <small className="cell-note">End excluded · {current.timeZone}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {discard && (
        <Modal
          title="Discard plan changes?"
          subtitle="The saved invoicing plan will remain unchanged."
          onClose={() => setDiscard(false)}
        >
          <div className="form-footer">
            <Button type="button" variant="secondary" onClick={() => setDiscard(false)}>
              Keep editing
            </Button>
            <Button type="button" variant="danger" onClick={onClose}>
              Discard changes
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
function CustomFields({ value, onChange }: { value: InvoicingCustom; onChange: (value: InvoicingCustom) => void }) {
  const [monthlyMode, setMonthlyMode] = useState(value.ordinalWeekdays ? 'ordinal' : 'dates');
  const maximum = { DAY: 365, WEEK: 52, MONTH: 60, YEAR: 5 }[value.unit];
  function toggle<T extends string | number>(items: T[] | undefined, item: T) {
    return items?.includes(item) ? items.filter((existing) => existing !== item) : [...(items || []), item];
  }
  return (
    <div className="invoicing-custom">
      <div className="form-row">
        <Field label="Repeat every" required>
          <input
            type="number"
            required
            min={1}
            max={maximum}
            step={1}
            value={Number.isNaN(value.interval) ? '' : value.interval}
            onChange={(event) => onChange({ ...value, interval: event.target.valueAsNumber })}
          />
        </Field>
        <Field label="Repeat unit">
          <Select
            value={value.unit}
            onChange={(event) => {
              const unit = event.target.value as InvoicingCustom['unit'];
              setMonthlyMode('dates');
              onChange({
                unit,
                interval: 1,
                ...(unit === 'WEEK'
                  ? { weekdays: [1] }
                  : unit === 'MONTH'
                    ? { monthDays: ['LAST'] }
                    : unit === 'YEAR'
                      ? { months: [1], monthDays: [1] }
                      : {}),
              });
            }}
          >
            <option value="DAY">Days</option>
            <option value="WEEK">Weeks</option>
            <option value="MONTH">Months</option>
            <option value="YEAR">Years</option>
          </Select>
        </Field>
      </div>
      {value.unit === 'WEEK' && (
        <fieldset className="invoicing-choice-grid">
          <legend>On weekdays</legend>
          {weekdays.map((label, day) => (
            <label key={day}>
              <input
                type="checkbox"
                checked={value.weekdays?.includes(day) || false}
                onChange={() => onChange({ ...value, weekdays: toggle(value.weekdays, day) })}
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {value.unit === 'YEAR' && (
        <fieldset className="invoicing-choice-grid">
          <legend>In months</legend>
          {months.map((label, index) => (
            <label key={label}>
              <input
                type="checkbox"
                checked={value.months?.includes(index + 1) || false}
                onChange={() => onChange({ ...value, months: toggle(value.months, index + 1) })}
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {['MONTH', 'YEAR'].includes(value.unit) && (
        <>
          <Field label="Monthly date pattern">
            <Select
              value={monthlyMode}
              onChange={(event) => {
                const next = event.target.value;
                setMonthlyMode(next);
                onChange({
                  unit: value.unit,
                  interval: value.interval,
                  ...(value.months ? { months: value.months } : {}),
                  ...(next === 'dates' ? { monthDays: ['LAST'] } : { ordinalWeekdays: [{ ordinal: 1, weekday: 1 }] }),
                });
              }}
            >
              <option value="dates">Numbered dates or last day</option>
              <option value="ordinal">First, second, third or fourth weekday</option>
            </Select>
          </Field>
          {monthlyMode === 'dates' ? (
            <fieldset className="invoicing-month-days">
              <legend>Days of the month</legend>
              {[...Array.from({ length: 31 }, (_, index) => index + 1), 'LAST' as const].map((day) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    checked={value.monthDays?.includes(day) || false}
                    onChange={() => onChange({ ...value, monthDays: toggle(value.monthDays, day) })}
                  />
                  {day === 'LAST' ? 'Last day' : day}
                </label>
              ))}
            </fieldset>
          ) : (
            <div className="invoicing-ordinals">
              {(value.ordinalWeekdays || []).map((item, index) => (
                <div key={index}>
                  <Field label={`Pattern ${index + 1}: occurrence`}>
                    <Select
                      value={item.ordinal}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          ordinalWeekdays: value.ordinalWeekdays!.map((row, rowIndex) =>
                            rowIndex === index ? { ...row, ordinal: Number(event.target.value) as 1 | 2 | 3 | 4 } : row,
                          ),
                        })
                      }
                    >
                      {['First', 'Second', 'Third', 'Fourth'].map((label, ordinal) => (
                        <option key={label} value={ordinal + 1}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={`Pattern ${index + 1}: weekday`}>
                    <Select
                      value={item.weekday}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          ordinalWeekdays: value.ordinalWeekdays!.map((row, rowIndex) =>
                            rowIndex === index ? { ...row, weekday: Number(event.target.value) } : row,
                          ),
                        })
                      }
                    >
                      {weekdays.map((label, day) => (
                        <option key={day} value={day}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Remove weekday pattern ${index + 1}`}
                    onClick={() =>
                      onChange({
                        ...value,
                        ordinalWeekdays: value.ordinalWeekdays!.filter((_, rowIndex) => rowIndex !== index),
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  onChange({
                    ...value,
                    ordinalWeekdays: [...(value.ordinalWeekdays || []), { ordinal: 1, weekday: 1 }],
                  })
                }
              >
                <Plus size={14} />
                Add weekday pattern
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
