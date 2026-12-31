'use client';

import { percent } from '@/lib/taxes';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Check, FileText, RefreshCw, X } from 'lucide-react';
import { ApiError, api, date, getTimeZone, localInputToIso, money, save, time } from '@/lib/api';
import type {
  BatchGroup,
  BatchInput,
  BatchPreview,
  BatchResult,
  BatchSelection,
  BatchVisit,
  ClientInvoiceJob,
} from '@/lib/batch-invoicing-types';
import type { InvoicingOptions, InvoicingReminder } from '@/lib/invoicing-types';
import { countLabel, dueBatchSelections, resetBatchAcknowledgments } from '@/lib/batch-invoicing-presentation';
import { invoicingReason } from '@/lib/invoicing-presentation';
import { Badge, Button, Empty, ErrorMessage, Field, Loading, Modal } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';
import { ChargePeriod } from './invoice-sources';

/** Due reminders come from the invoicing queue; client jobs come from the client-profile chooser. */
export type BatchSource =
  | { mode: 'DUE_REMINDERS'; reminders: InvoicingReminder[] }
  | { mode: 'CLIENT_JOBS'; client: { id: string; name: string }; jobs: ClientInvoiceJob[] };

export function BatchReviewDialog({
  source,
  onClose,
  onCreated,
  onConflict,
  onBack,
}: {
  source: BatchSource;
  onClose: () => void;
  onCreated: () => void;
  onConflict?: () => void;
  onBack?: () => void;
}) {
  const [selections, setSelections] = useState<BatchSelection[] | null>(null),
    [setupError, setSetupError] = useState(''),
    [setupRevision, setSetupRevision] = useState(0);
  const [dueDate, setDueDate] = useState(''),
    [preview, setPreview] = useState<{ request: string; revision: number; value: BatchPreview } | null>(null);
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false),
    [stale, setStale] = useState(false),
    [revision, setRevision] = useState(0),
    [closeNotice, setCloseNotice] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const generation = useRef(0),
    keyFor = useRequestKey();
  const reminders = source.mode === 'DUE_REMINDERS' ? source.reminders : [],
    clientMode = source.mode === 'CLIENT_JOBS';
  const selectedKey =
    source.mode === 'DUE_REMINDERS'
      ? JSON.stringify(reminders.map(({ id, version, jobId, dueClass }) => ({ id, version, jobId, dueClass })))
      : JSON.stringify(source.jobs.map((job) => job.selection));
  useEffect(() => {
    let active = true;
    setSetupError('');
    setSelections(null);
    if (source.mode === 'CLIENT_JOBS') {
      setSelections(source.jobs.flatMap((job) => (job.selection ? [job.selection] : [])));
      return;
    }
    void Promise.all(
      [...new Set(reminders.map((row) => row.jobId))].map((jobId) =>
        api<InvoicingOptions>(`invoicing-options?jobId=${encodeURIComponent(jobId)}`),
      ),
    )
      .then((options) => {
        if (active)
          setSelections(
            dueBatchSelections(
              reminders,
              options.flatMap((option) => option.jobs),
            ),
          );
      })
      .catch((error) => {
        if (active) setSetupError(error instanceof Error ? error.message : 'Unable to load selected jobs.');
      });
    return () => {
      active = false;
    };
    // `selectedKey` stands for `source`, whose arrays are new on every render of the page behind this dialog. Loading
    // again for each of them would throw away the choices already made here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey, setupRevision]);

  let request = '',
    dateError = '';
  try {
    if (selections?.length)
      request = JSON.stringify({
        selectionMode: source.mode,
        ...(source.mode === 'CLIENT_JOBS' ? { clientId: source.client.id } : {}),
        selections,
        ...(dueDate ? { dueAt: localInputToIso(`${dueDate}T12:00:00`) } : {}),
      } satisfies BatchInput);
  } catch (error) {
    dateError = error instanceof Error ? error.message : 'Enter a valid payment due date.';
  }
  const current = preview?.request === request && preview.revision === revision ? preview.value : null;
  useEffect(() => {
    const currentGeneration = ++generation.current;
    if (!request || result) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setStale(false);
    void save<BatchPreview>('invoice-batches/preview', JSON.parse(request))
      .then((value) => {
        if (generation.current === currentGeneration) setPreview({ request, revision, value });
      })
      .catch((error) => {
        if (generation.current === currentGeneration)
          setError(error instanceof Error ? error.message : 'Unable to review this batch.');
      })
      .finally(() => {
        if (generation.current === currentGeneration) setLoading(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [request, revision, result]);
  function change(next: BatchSelection[], clearAcknowledgments = true) {
    setSelections(clearAcknowledgments ? resetBatchAcknowledgments(next) : next);
    setRevision((value) => value + 1);
  }
  function refreshPreview() {
    if (selections) change(selections);
  }
  function close() {
    if (saving) setCloseNotice(true);
    else onClose();
  }
  function removeJob(jobId: string) {
    change((selections || []).filter((selection) => selection.jobId !== jobId));
  }
  function removePeriod(jobId: string, periodStart: string, periodEnd: string) {
    change(
      (selections || []).flatMap((selection) => {
        if (selection.jobId !== jobId || selection.kind !== 'FIXED_PERIOD') return [selection];
        const periods = selection.periods.filter(
          (period) => period.periodStart !== periodStart || period.periodEnd !== periodEnd,
        );
        return periods.length ? [{ ...selection, periods }] : [];
      }),
    );
  }
  function toggleVisit(visit: BatchVisit, checked: boolean) {
    change(
      (selections || []).map((selection) => {
        if (selection.jobId !== visit.jobId || selection.kind !== 'PER_VISIT') return selection;
        const ids =
          selection.visitIds ||
          preview?.value.visits.filter((row) => row.jobId === visit.jobId && row.selected).map((row) => row.id) ||
          [];
        const completions = (selection.completeVisits || []).filter((row) => row.id !== visit.id);
        if (checked && ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status))
          completions.push({ id: visit.id, completeAnyway: false });
        return {
          ...selection,
          visitIds: checked ? [...new Set([...ids, visit.id])].sort() : ids.filter((id) => id !== visit.id),
          completeVisits: completions,
        };
      }),
    );
  }
  function acknowledge(visit: BatchVisit, checked: boolean) {
    change(
      (selections || []).map((selection) =>
        selection.jobId === visit.jobId && selection.kind === 'PER_VISIT'
          ? {
              ...selection,
              completeVisits: selection.completeVisits?.map((row) =>
                row.id === visit.id ? { ...row, completeAnyway: checked } : row,
              ),
            }
          : selection,
      ),
      false,
    );
  }
  async function create() {
    if (saving || loading || stale || !current?.eligible || !current.previewToken || !request) return;
    setSaving(true);
    setError('');
    try {
      const body = { ...(JSON.parse(request) as BatchInput), previewToken: current.previewToken };
      const created = await save<BatchResult>('invoice-batches', { ...body, idempotencyKey: keyFor(body) });
      setResult(created);
      onCreated();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Unable to create this batch. Retry the unchanged request to recover a successful result.',
      );
      if (error instanceof ApiError && error.status === 409) {
        setStale(true);
        onConflict?.();
      }
    } finally {
      setSaving(false);
    }
  }
  const jobNumbers = new Map<string, number>(
    source.mode === 'DUE_REMINDERS'
      ? reminders.map((row) => [row.jobId, row.jobNumber])
      : source.jobs.map((job) => [job.id, job.number]),
  );
  const reminderDue = (id: string) =>
    source.mode === 'DUE_REMINDERS'
      ? reminders.find((row) => row.id === id)?.dueDate
      : source.jobs.flatMap((job) => job.dueReminders).find((row) => row.id === id)?.dueDate;
  const clientName = (id: string) =>
    source.mode === 'CLIENT_JOBS' ? source.client.name : reminders.find((row) => row.client.id === id)?.client.name;
  return (
    <Modal
      title={
        result
          ? 'Draft invoices created'
          : clientMode
            ? `Review invoice for ${source.client.name}`
            : 'Review batch invoices'
      }
      subtitle={
        result
          ? 'These drafts are ready for individual review.'
          : 'Review covered work and recipients before creating draft invoices.'
      }
      onClose={close}
      wide
    >
      {result ? (
        <BatchResults
          result={result}
          jobNumber={(id) => jobNumbers.get(id)}
          clientName={clientName}
          backLabel={clientMode ? 'Back to client' : 'Back to queue'}
          onClose={onClose}
        />
      ) : (
        <>
          <p className="invoicing-notice">
            <FileText size={18} />
            <span>
              This creates the entire reviewed batch together. It does not issue invoices, send messages, collect
              payments, or close jobs. Only explicitly selected unfinished visits are completed.
            </span>
          </p>
          {setupError ? (
            <ErrorMessage message={setupError} retry={() => setSetupRevision((value) => value + 1)} />
          ) : !selections ? (
            <Loading />
          ) : !selections.length ? (
            <Empty
              title="No jobs selected"
              text={
                clientMode
                  ? 'Go back and choose the jobs you want to invoice.'
                  : 'Close this review and select the reminders you want to invoice.'
              }
            />
          ) : (
            <>
              <div className="batch-selected">
                <h3>Selected jobs</h3>
                <p className="invoicing-help">
                  Removing a job removes all its charge blocks from this batch and refreshes the preview.
                </p>
                <div>
                  {selections.map((selection) => (
                    <span key={selection.jobId}>
                      Job #{jobNumbers.get(selection.jobId)}
                      <button
                        type="button"
                        disabled={saving || loading}
                        aria-label={`Remove job ${jobNumbers.get(selection.jobId)} from batch`}
                        onClick={() => removeJob(selection.jobId)}
                      >
                        <X size={14} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
              <Field
                label="Payment due date for all drafts (optional)"
                hint={`Shown in ${getTimeZone()}. Changing this date requires a fresh review.`}
              >
                <input
                  type="date"
                  min="1900-01-01"
                  max="2200-12-31"
                  disabled={saving}
                  value={dueDate}
                  onChange={(event) => {
                    setDueDate(event.target.value);
                    if (selections) change(selections);
                  }}
                />
              </Field>
              {dateError && <ErrorMessage message={dateError} />}
              {loading && <Loading />}
              {!loading && current && (
                <>
                  {!!current.reasons.length && (
                    <div className="batch-reasons" role="alert">
                      <h3>Review needed before creating drafts</h3>
                      <ul>
                        {current.reasons.map((reason, index) => (
                          <li key={`${reason.code}:${index}`}>
                            {reason.jobId && <strong>Job #{jobNumbers.get(reason.jobId)}: </strong>}
                            {reason.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="batch-groups">
                    {current.groups.map((group, index) => (
                      <BatchGroupCard
                        group={group}
                        index={index}
                        key={group.groupId}
                        disabled={saving || loading}
                        onRemovePeriod={removePeriod}
                      />
                    ))}
                  </div>
                  {current.reminderResolutions.length > 0 && (
                    <section className="invoicing-resolutions">
                      <h3>Reminder outcomes</h3>
                      {current.reminderResolutions.map((resolution) => (
                        <div key={resolution.id}>
                          <strong>
                            Job #{jobNumbers.get(resolution.jobId)} ·{' '}
                            {reminderDue(resolution.id) || 'Selected reminder'}
                          </strong>
                          <span className={`badge ${resolution.willResolve ? 'green' : 'amber'}`}>
                            {resolution.willResolve ? 'Resolved by this batch' : 'Stays open'}
                          </span>
                          {resolution.reason && <p className="invoicing-help">{invoicingReason(resolution.reason)}</p>}
                        </div>
                      ))}
                    </section>
                  )}
                  <p className="invoicing-help">
                    Up to {current.limits.jobs} jobs, {current.limits.charges} charge blocks and{' '}
                    {current.limits.invoices} invoices per batch. All amounts and grouping are calculated by the server.
                    Changing work or refreshing the preview clears checklist omission acknowledgments.
                  </p>
                </>
              )}
              {selections
                .filter((selection) => selection.kind === 'PER_VISIT')
                .map((selection) => {
                  const visits = (preview?.value.visits || []).filter((visit) => visit.jobId === selection.jobId);
                  return (
                    <section className="batch-visit-section" key={selection.jobId}>
                      <h3>Visits for job #{jobNumbers.get(selection.jobId)}</h3>
                      <p className="invoicing-help">
                        Select completed visits to include. Selecting an unfinished visit explicitly completes and bills
                        it only if the entire batch succeeds. Reserved or cancelled visits cannot be selected.
                      </p>
                      {visits.length ? (
                        visits.map((visit) => {
                          const checked = selection.visitIds ? selection.visitIds.includes(visit.id) : visit.selected;
                          const completion = selection.completeVisits?.find((row) => row.id === visit.id);
                          const unfinished = ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status);
                          const missing =
                            visit.checklist?.checklists.flatMap((checklist) =>
                              checklist.missingRequired.map((field) => ({
                                ...field,
                                templateName: checklist.templateName,
                              })),
                            ) || [];
                          return (
                            <div className="batch-visit" key={visit.id}>
                              <label className="batch-visit-choice">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={saving || visit.reserved || visit.status === 'CANCELLED'}
                                  onChange={(event) => toggleVisit(visit, event.target.checked)}
                                />
                                <span>
                                  <strong>
                                    {unfinished ? 'Complete and include visit' : 'Include completed visit'} ·{' '}
                                    {date(visit.startAt)} at {time(visit.startAt)}
                                  </strong>
                                  <small>
                                    {visit.reserved
                                      ? 'Already reserved by an invoice'
                                      : visit.status === 'CANCELLED'
                                        ? 'Cancelled visit'
                                        : `${time(visit.startAt)} – ${time(visit.endAt)}`}
                                  </small>
                                </span>
                                <Badge status={visit.status} />
                              </label>
                              {completion && (
                                <div className="batch-completion-warning">
                                  <p>This visit will be marked completed when the drafts are created.</p>
                                  {missing.length > 0 && (
                                    <>
                                      <ul>
                                        {missing.map((field, index) => (
                                          <li key={`${field.fieldId}:${index}`}>
                                            {field.templateName}: {field.label}
                                          </li>
                                        ))}
                                      </ul>
                                      <label className="inline-checkbox">
                                        <input
                                          type="checkbox"
                                          checked={completion.completeAnyway}
                                          disabled={saving || loading}
                                          onChange={(event) => acknowledge(visit, event.target.checked)}
                                        />
                                        I acknowledge these required checklist answers are missing and choose to
                                        complete this visit anyway.
                                      </label>
                                    </>
                                  )}
                                  {preview?.value.completionWarnings.some(
                                    (warning) => warning.visitId === visit.id && warning.requiresOverride,
                                  ) &&
                                    !missing.length && (
                                      <label className="inline-checkbox">
                                        <input
                                          type="checkbox"
                                          checked={completion.completeAnyway}
                                          disabled={saving || loading}
                                          onChange={(event) => acknowledge(visit, event.target.checked)}
                                        />
                                        I acknowledge the missing required checklist answers and choose to complete this
                                        visit anyway.
                                      </label>
                                    )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <p className="invoicing-help">
                          No covered candidate visits were returned. Check the preview reasons above.
                        </p>
                      )}
                    </section>
                  );
                })}
            </>
          )}
          {error && <ErrorMessage message={error} />}
          {stale && (
            <p className="invoicing-notice warning">
              The reviewed work changed. Refresh and review again.{' '}
              {clientMode
                ? 'If a job’s reminders or status changed, go back and choose jobs again.'
                : 'If a selected reminder changed, close this review and select it again from the refreshed queue.'}
            </p>
          )}
          {closeNotice && saving && (
            <p role="status" className="invoicing-help">
              Please wait for batch creation to finish.
            </p>
          )}
          <div className="form-footer">
            {onBack && (
              <Button type="button" variant="ghost" disabled={saving} onClick={onBack}>
                Back to job selection
              </Button>
            )}
            <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              busy={loading}
              disabled={saving || !request}
              onClick={refreshPreview}
            >
              <RefreshCw size={14} />
              Refresh preview
            </Button>
            <Button
              type="button"
              busy={saving}
              disabled={loading || stale || !current?.eligible || !current.previewToken || !request}
              onClick={create}
            >
              Create {countLabel(current?.groups.length || 0, 'draft invoice')}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function BatchGroupCard({
  group,
  index,
  disabled,
  onRemovePeriod,
}: {
  group: BatchGroup;
  index: number;
  disabled: boolean;
  onRemovePeriod: (jobId: string, start: string, end: string) => void;
}) {
  return (
    <section className="batch-group">
      <header>
        <div>
          <span className="eyebrow">DRAFT {index + 1}</span>
          <h3>{group.client.name}</h3>
          <p>
            {group.sourceJobs.length} job{group.sourceJobs.length === 1 ? '' : 's'} ·{' '}
            {group.taxName ? `${group.taxName} (${percent(group.taxBps)})` : `${group.taxBps / 100}% tax rate`}
          </p>
        </div>
        <strong>{money(group.totals.totalCents)}</strong>
      </header>
      <div className="batch-charges">
        {group.charges.map((charge) => (
          <article key={charge.key}>
            <div>
              <Link href={`/jobs/${charge.jobId}`} target="_blank" rel="noopener noreferrer">
                Job #{charge.jobNumber}
              </Link>
              <span>
                {charge.kind === 'WHOLE_JOB'
                  ? 'Whole job'
                  : charge.kind === 'PER_VISIT'
                    ? countLabel(charge.visitIds.length, 'visit')
                    : 'Fixed billing period'}
              </span>
            </div>
            {charge.serviceAddress ? (
              <p>
                {charge.serviceAddress.name} · {charge.serviceAddress.address}
                {charge.serviceAddress.city && `, ${charge.serviceAddress.city}`}
              </p>
            ) : (
              <p>No service property</p>
            )}
            {charge.periodStart && charge.periodEnd && (
              <ChargePeriod start={charge.periodStart} end={charge.periodEnd} />
            )}
            <dl>
              <div>
                <dt>Subtotal</dt>
                <dd>{money(charge.subtotalCents)}</dd>
              </div>
              <div>
                <dt>Discount</dt>
                <dd>{money(charge.discountCents)}</dd>
              </div>
              <div>
                <dt>Tax</dt>
                <dd>{money(charge.taxCents)}</dd>
              </div>
              <div>
                <dt>Charge total</dt>
                <dd>{money(charge.totalCents)}</dd>
              </div>
            </dl>
            {charge.kind === 'FIXED_PERIOD' && charge.periodStart && charge.periodEnd && (
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                onClick={() => onRemovePeriod(charge.jobId, charge.periodStart!, charge.periodEnd!)}
              >
                Remove this period
              </Button>
            )}
          </article>
        ))}
      </div>
      <details className="batch-line-details">
        <summary>Review {countLabel(group.lineItems.length, 'line item')}</summary>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Job / service</th>
                <th scope="col" className="numeric">
                  Quantity
                </th>
                <th scope="col" className="numeric">
                  Unit price
                </th>
                <th scope="col" className="numeric">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {group.lineItems.map((line, index) => (
                <tr key={`${line.chargeKey}:${index}`}>
                  <td>
                    <strong>{line.name}</strong>
                    <small className="cell-note">
                      Job #{line.jobNumber}
                      {line.serviceDate && ` · ${date(line.serviceDate)}`}
                      {!line.taxable && ' · Tax exempt'}
                    </small>
                  </td>
                  <td className="numeric">{Number(line.quantity)}</td>
                  <td className="numeric">{money(line.unitPriceCents)}</td>
                  <td className="numeric">{money(line.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <dl className="invoicing-totals">
        <div>
          <dt>Subtotal</dt>
          <dd>{money(group.totals.subtotalCents)}</dd>
        </div>
        <div>
          <dt>Discounts</dt>
          <dd>{money(group.totals.discountCents)}</dd>
        </div>
        <div>
          <dt>Tax</dt>
          <dd>{money(group.totals.taxCents)}</dd>
        </div>
        <div>
          <dt>Draft total</dt>
          <dd>{money(group.totals.totalCents)}</dd>
        </div>
      </dl>
      <p className="invoicing-help">
        Totals preserve each charge’s discount and rounded tax. Amounts are locked after this draft is created.
      </p>
      <details className="batch-recipient-details">
        <summary>Review intended recipients and exclusions</summary>
        <h4>Eligible if this invoice is later issued</h4>
        {group.plannedRecipients.length ? (
          <ul>
            {group.plannedRecipients.map((recipient, index) => (
              <li key={`${recipient.source}:${recipient.contactId || index}`}>
                <strong>{recipient.name}</strong>
                <span>{recipient.email}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No eligible email recipients. A draft can still be created and issued offline.</p>
        )}
        {!!group.excludedRecipients.length && (
          <>
            <h4>Excluded from this combined invoice</h4>
            <ul>
              {group.excludedRecipients.map(({ recipient }, index) => (
                <li key={`${recipient.source}:${recipient.contactId || index}`}>
                  <strong>{recipient.name}</strong>
                  <span>{recipient.email}</span>
                  <small>This billing contact is not authorized for every included service property.</small>
                </li>
              ))}
            </ul>
          </>
        )}
        <p>Recipients are checked again when issuing. Creating drafts sends no messages.</p>
      </details>
    </section>
  );
}

function BatchResults({
  result,
  jobNumber,
  clientName,
  backLabel,
  onClose,
}: {
  result: BatchResult;
  jobNumber: (id: string) => number | undefined;
  clientName: (id: string) => string | undefined;
  backLabel: string;
  onClose: () => void;
}) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    summary.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="batch-results">
      <div ref={summary} tabIndex={-1} className="success-box" role="status">
        <Check size={18} />
        {countLabel(result.invoices.length, 'draft invoice')} created together.
      </div>
      <p className="invoicing-help">
        {countLabel(result.resolvedReminderIds.length, 'reminder')} resolved ·{' '}
        {countLabel(result.retainedReminderIds.length, 'remains open', 'remain open')} ·{' '}
        {countLabel(result.completedVisitIds.length, 'visit')} completed. No invoices were issued, messages sent,
        payments recorded or jobs closed.
      </p>
      {result.invoices.map((invoice) => (
        <article key={invoice.id}>
          <div>
            <h3>Invoice #{invoice.number}</h3>
            <p>{clientName(invoice.clientId) || 'Client invoice'}</p>
            <small>Jobs {invoice.sourceJobIds.map((id) => `#${jobNumber(id) || 'Linked job'}`).join(', ')}</small>
          </div>
          <strong>{money(invoice.totalCents)}</strong>
          <Link className="button secondary" href={`/invoices/${invoice.id}`}>
            View invoice
          </Link>
        </article>
      ))}
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onClose}>
          {backLabel}
        </Button>
      </div>
    </div>
  );
}
