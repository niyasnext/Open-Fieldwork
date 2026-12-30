'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { ArrowRight, FileText, Layers, Pencil, Plus, Trash2 } from 'lucide-react';
import { localInputToIso, money, save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { editRemovesApproval } from '@/lib/quote-approval';
import {
  blankRow,
  clientStatusLabels,
  draftRows,
  quoteDraftRows,
  shareText,
  type QuoteSchedule,
  draftSummary,
  installmentTitle,
  maxInstallments,
  percentText,
  progressSegments,
  removable,
  schedulePayload,
  stateLabels,
  type DraftRow,
  type InstallmentKind,
  type InstallmentState,
  type PaymentSchedule,
  type ProgressSummary,
  type ScheduleRow,
} from '@/lib/payment-schedule';
import { Button, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select, value } from './ui';

const tones: Record<InstallmentState, string> = {
  NEXT: 'amber',
  UPCOMING: 'gray',
  DRAFT: 'gray',
  AWAITING_PAYMENT: 'amber',
  PAID: 'green',
  CLOSED: 'red',
};

/** Bill a one-off job in installments, a draft progress invoice at a time. */
export function PaymentScheduleCard({
  job,
  refresh,
  notify,
  canEdit,
  canInvoice,
}: {
  job: Work;
  refresh: number;
  notify: (message: string) => void;
  canEdit: boolean;
  canInvoice: boolean;
}) {
  const resource = useResource<PaymentSchedule>(`jobs/${job.id}/payment-schedule`, refresh);
  const [modal, setModal] = useState<'edit' | 'remove' | ScheduleRow | null>(null);
  const router = useRouter();
  const data = resource.data;
  const editable = canEdit && job.status === 'ACTIVE';
  const left = data?.installments.filter((row) => !row.invoice).length ?? 0;
  return (
    <section id="payment-schedule" className="card payment-schedule">
      <SectionTitle
        title="Payment schedule"
        description="Bill this job in installments: a deposit, progress payments and a final payment."
        action={
          data?.scheduled &&
          editable &&
          left > 0 && (
            <div className="action-group">
              {!data.installments.some((row) => row.fixed) && (
                <Button variant="ghost" onClick={() => setModal('remove')}>
                  <Trash2 size={14} />
                  Remove
                </Button>
              )}
              <Button variant="secondary" onClick={() => setModal('edit')}>
                <Pencil size={14} />
                Edit schedule
              </Button>
            </div>
          )
        }
      />
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        data &&
        (!data.scheduled ? (
          <div className="billing-summary">
            <span className="square-icon">
              <Layers size={20} />
            </span>
            <div>
              <strong>{job.invoice ? 'This job is invoiced as a whole' : 'No payment schedule'}</strong>
              <p>
                {job.invoice
                  ? 'To bill it in installments instead, void its invoice first.'
                  : `Split the job total of ${money(job.totalCents)} into percentages or fixed amounts, then create a draft invoice for each installment when it is due.`}
              </p>
              {!job.invoice && editable && (
                <Button variant="secondary" onClick={() => setModal('edit')}>
                  <Plus size={14} />
                  Set up payment schedule
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            <ScheduleProgress schedule={data} />
            {data.problems.map((problem) => (
              <div className="info-note warning-note" role="alert" key={problem}>
                <FileText size={17} />
                <span>{problem}</span>
              </div>
            ))}
            <div className="table-scroll">
              <table className="schedule-table">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Installment</th>
                    <th scope="col" className="numeric">
                      Share
                    </th>
                    <th scope="col" className="numeric">
                      Amount
                    </th>
                    <th scope="col">Status</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {data.installments.map((row) => (
                    <tr key={row.id} className={row.state === 'NEXT' ? 'schedule-next' : undefined}>
                      <td className="col-n">{row.position}</td>
                      <td className="col-name">
                        <strong>{row.description}</strong>
                        {!row.invoice && row.last && (
                          <small className="cell-note">Takes what is left of the job total</small>
                        )}
                        {row.fixed && !row.invoice && <small className="cell-note">Its invoice was voided</small>}
                      </td>
                      <td className="numeric col-share">{row.kind === 'PERCENT' ? percentText(row.value) : 'Fixed'}</td>
                      <td className="numeric col-amount">
                        <strong>{money(row.plannedCents)}</strong>
                        {row.invoice && row.invoice.balanceCents > 0 && row.invoice.status !== 'DRAFT' && (
                          <small className="cell-note">{money(row.invoice.balanceCents)} outstanding</small>
                        )}
                      </td>
                      <td className="col-status">
                        <span className={`badge ${tones[row.state]}`}>
                          <span />
                          {stateLabels[row.state]}
                        </span>
                      </td>
                      <td className="numeric col-action">
                        {row.invoice ? (
                          <Link className="subtitle-link" href={`/invoices/${row.invoice.id}`}>
                            Invoice #{row.invoice.number}
                          </Link>
                        ) : (
                          row.state === 'NEXT' &&
                          canInvoice &&
                          job.status !== 'ARCHIVED' && (
                            <Button onClick={() => setModal(row)}>
                              Create invoice
                              <ArrowRight size={14} />
                            </Button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="schedule-footnote">
              Installments are invoiced in order. Each draft bills its share of every item, discount and tax; the last
              installment takes whatever is left so the invoices add up to the job exactly.
              {left === 0 && ' Every installment has been invoiced.'}
            </p>
          </>
        ))
      )}
      {modal === 'edit' && (
        <ScheduleEditor
          noun="job"
          totalCents={job.totalCents || 0}
          initial={draftRows(data?.scheduled ? data : null)}
          editing={!!data?.scheduled}
          note="Installments are invoiced in order. A percentage is of the job total when its invoice is created, and the last installment takes whatever is left, so rounding never leaves a cent behind. Invoiced installments keep their place and amount. Job prices can still change while installments remain to invoice."
          onClose={() => setModal(null)}
          onSubmit={async (payload) => {
            await save(`jobs/${job.id}/payment-schedule`, payload, 'PUT');
            setModal(null);
            notify(data?.scheduled ? 'Payment schedule updated.' : 'Payment schedule set up.');
          }}
        />
      )}
      {modal === 'remove' && (
        <Modal title="Remove payment schedule" onClose={() => setModal(null)}>
          <p className="confirm-copy">
            Remove this job’s payment schedule. Nothing has been invoiced from it, so the job can be invoiced as a whole
            again.
          </p>
          <Form
            submitLabel="Remove schedule"
            onCancel={() => setModal(null)}
            onSubmit={async () => {
              await save(`jobs/${job.id}/payment-schedule`, {}, 'DELETE');
              setModal(null);
              notify('Payment schedule removed.');
            }}
          >
            <span />
          </Form>
        </Modal>
      )}
      {modal && typeof modal === 'object' && data && (
        <InstallmentInvoiceDialog
          job={job}
          row={modal}
          count={data.installments.length}
          onClose={() => setModal(null)}
          onCreated={(invoice) => {
            setModal(null);
            notify('Progress invoice draft created.');
            router.push(`/invoices/${invoice.id}`);
          }}
        />
      )}
    </section>
  );
}

function ScheduleProgress({ schedule }: { schedule: PaymentSchedule }) {
  const segments = progressSegments(schedule);
  const { paidCents, awaitingCents, draftCents, remainingCents } = schedule.progress;
  return (
    <div className="schedule-progress">
      <div className="schedule-progress-heading">
        <strong>
          {money(schedule.invoicedCents)} invoiced of {money(schedule.jobTotalCents)}
        </strong>
        <small>{money(paidCents)} paid</small>
      </div>
      <div
        className="schedule-bar"
        role="img"
        aria-label={`${money(paidCents)} paid, ${money(awaitingCents)} awaiting payment, ${money(draftCents)} in drafts and ${money(remainingCents)} not yet invoiced`}
      >
        <span className="paid" style={{ width: `${segments.paid}%` }} />
        <span className="awaiting" style={{ width: `${segments.awaiting}%` }} />
        <span className="draft" style={{ width: `${segments.draft}%` }} />
      </div>
      <div className="schedule-legend">
        <span>
          <i className="paid" />
          Paid {money(paidCents)}
        </span>
        <span>
          <i className="awaiting" />
          Awaiting payment {money(awaitingCents)}
        </span>
        <span>
          <i className="draft" />
          Draft {money(draftCents)}
        </span>
        <span>
          <i />
          Not yet invoiced {money(remainingCents)}
        </span>
      </div>
    </div>
  );
}

/** The schedule editor for a job or a quote; `noun` names what the percentages are of. */
export function ScheduleEditor({
  noun,
  totalCents,
  initial,
  editing,
  note,
  children,
  onClose,
  onSubmit,
}: {
  noun: 'job' | 'quote';
  totalCents: number;
  initial: { kind: InstallmentKind; rows: DraftRow[] };
  editing: boolean;
  note: string;
  children?: ReactNode;
  onClose: () => void;
  onSubmit: (payload: ReturnType<typeof schedulePayload>) => Promise<void>;
}) {
  const [start] = useState(initial);
  const [kind, setKind] = useState<InstallmentKind>(start.kind);
  const [rows, setRows] = useState<DraftRow[]>(start.rows);
  const total = totalCents || 0;
  const summary = draftSummary(kind, rows, total, noun);
  const lockedKind = rows.some((row) => row.locked);
  const update = (index: number, patch: Partial<DraftRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const sumText =
    kind === 'PERCENT' ? `${percentText(summary.sum)} of 100%` : `${money(summary.sum)} of ${money(total)}`;
  const differenceText =
    summary.difference === 0
      ? 'Adds up'
      : summary.difference > 0
        ? `${kind === 'PERCENT' ? percentText(summary.difference) : money(summary.difference)} left to assign`
        : `${kind === 'PERCENT' ? percentText(-summary.difference) : money(-summary.difference)} too much`;
  return (
    <Modal
      title={editing ? 'Edit payment schedule' : 'Set up payment schedule'}
      subtitle={`${noun === 'job' ? 'Job' : 'Quote'} total ${money(total)}`}
      onClose={onClose}
      wide
    >
      <Form
        submitLabel={editing ? 'Save schedule' : 'Set up schedule'}
        onCancel={onClose}
        onSubmit={async () => {
          if (summary.problems.length) throw new Error(summary.problems[0]);
          await onSubmit(schedulePayload(kind, rows));
        }}
      >
        <Field label={`Split the ${noun} by`} hint={lockedKind ? 'An invoiced schedule keeps its kind.' : undefined}>
          <Select
            value={kind}
            disabled={lockedKind}
            onChange={(event) => {
              const next = event.target.value as InstallmentKind;
              setKind(next);
              setRows((current) => current.map((row) => ({ ...row, amount: '' })));
            }}
          >
            <option value="PERCENT">Percentages of the {noun} total</option>
            <option value="FIXED">Fixed amounts</option>
          </Select>
        </Field>
        <div className="schedule-editor">
          <div className="schedule-editor-labels">
            <span>#</span>
            <span>Description</span>
            <span>{kind === 'PERCENT' ? 'Percent' : 'Amount'}</span>
            <span>Bills</span>
            <span />
          </div>
          {rows.map((row, index) => (
            <div className={`schedule-editor-row${row.locked ? ' locked' : ''}`} key={row.key}>
              <span>{index + 1}</span>
              <input
                aria-label={`Installment ${index + 1} description`}
                value={row.description}
                maxLength={200}
                disabled={row.locked}
                onChange={(event) => update(index, { description: event.target.value })}
              />
              <div className="amount-input">
                <input
                  aria-label={`Installment ${index + 1} ${kind === 'PERCENT' ? 'percent' : 'amount'}`}
                  inputMode="decimal"
                  value={row.amount}
                  disabled={row.locked}
                  placeholder={kind === 'PERCENT' ? '25' : '0.00'}
                  onChange={(event) => update(index, { amount: event.target.value })}
                />
                <small>{kind === 'PERCENT' ? '%' : ''}</small>
              </div>
              <strong>{summary.amounts[index] === null ? '—' : money(summary.amounts[index]!)}</strong>
              {row.locked ? (
                <small className="cell-note">Invoiced</small>
              ) : (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove installment ${index + 1}`}
                  disabled={!removable(rows, index)}
                  onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))}
          <div className="schedule-editor-footer">
            <Button
              type="button"
              variant="ghost"
              disabled={rows.length >= maxInstallments}
              onClick={() => setRows((current) => [...current, blankRow()])}
            >
              <Plus size={15} />
              Add installment
            </Button>
            <span className={summary.difference === 0 ? 'sum-ok' : 'sum-off'}>
              <strong>{sumText}</strong> · {differenceText}
            </span>
          </div>
        </div>
        {summary.problems[0] && (
          <p className="schedule-problem" role="status">
            {summary.problems[0]}
          </p>
        )}
        {children}
        <p className="confirm-copy">{note}</p>
      </Form>
    </Modal>
  );
}

function InstallmentInvoiceDialog({
  job,
  row,
  count,
  onClose,
  onCreated,
}: {
  job: Work;
  row: ScheduleRow;
  count: number;
  onClose: () => void;
  onCreated: (invoice: Work) => void;
}) {
  return (
    <Modal
      title="Create progress invoice"
      subtitle={`Installment ${row.position} of ${count} · ${row.description}`}
      onClose={onClose}
    >
      <Form
        submitLabel="Create draft invoice"
        onCancel={onClose}
        onSubmit={async (form) => {
          const due = value(form, 'dueAt');
          onCreated(
            await save<Work>(
              `jobs/${job.id}/payment-schedule/${row.id}/invoice`,
              due ? { dueAt: localInputToIso(`${due}T12:00:00`) } : {},
            ),
          );
        }}
      >
        <div className="estimate-total">
          <span>Due on this invoice</span>
          <strong>{money(row.plannedCents)}</strong>
          <small>
            {row.kind === 'PERCENT'
              ? `${percentText(row.value)} of ${money(job.totalCents)}`
              : `Fixed amount of the ${money(job.totalCents)} job`}
            {row.last ? ' · the final installment bills what is left' : ''}
          </small>
        </div>
        <Field label="Payment due date">
          <input name="dueAt" type="date" />
        </Field>
        <div className="info-note">
          <FileText size={17} />
          <span>
            This creates a draft invoice. Each line shows the item’s total and the share due on this invoice, and the
            amount is locked to the schedule. To change it, void the draft, adjust the job or schedule and create it
            again.
          </span>
        </div>
      </Form>
    </Modal>
  );
}

/** On a progress invoice: its place in the job's payment schedule. */
export function InvoiceProgress({ invoice }: { invoice: Work & { progress?: ProgressSummary } }) {
  const progress = invoice.progress;
  if (!progress) return null;
  return (
    <section className="card table-card">
      <div className="section-title padded">
        <div>
          <h2>Payment schedule</h2>
          <p>
            {installmentTitle(progress)} ·{' '}
            {invoice.jobId ? (
              <Link className="subtitle-link" href={`/jobs/${invoice.jobId}#payment-schedule`}>
                job #{progress.jobNumber}
              </Link>
            ) : (
              `job #${progress.jobNumber}`
            )}{' '}
            · {money(progress.jobTotalCents)}
          </p>
        </div>
      </div>
      <ProgressScheduleTable progress={progress} />
    </section>
  );
}

/** The schedule as an invoice shows it (also used by the client hub). */
export function ProgressScheduleTable({ progress, currency }: { progress: ProgressSummary; currency?: string }) {
  return (
    <div className="table-scroll">
      <table className="schedule-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Installment</th>
            <th scope="col" className="numeric">
              Share
            </th>
            <th scope="col">Status</th>
            <th scope="col" className="numeric">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {progress.schedule.map((row) => (
            <tr key={row.position} className={row.current ? 'schedule-next' : undefined}>
              <td className="col-n">{row.position}</td>
              <td className="col-name">
                <strong>{row.description}</strong>
                {row.current && <small className="cell-note">This invoice</small>}
              </td>
              <td className="numeric col-share">{row.percentBps === null ? 'Fixed' : percentText(row.percentBps)}</td>
              <td className="col-status">
                <span
                  className={`badge ${row.status === 'PAID' ? 'green' : row.status === 'AWAITING_PAYMENT' ? 'amber' : row.status === 'CLOSED' ? 'red' : 'gray'}`}
                >
                  <span />
                  {clientStatusLabels[row.status]}
                </span>
              </td>
              <td className="numeric col-amount">
                <strong>{money(row.totalCents, currency)}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A quote's payment schedule; part of the terms the client accepts, and copied to the job. */
export function QuotePaymentScheduleCard({
  quote,
  refresh,
  notify,
  canEdit,
}: {
  quote: Work;
  refresh: number;
  notify: (message: string) => void;
  canEdit: boolean;
}) {
  const resource = useResource<QuoteSchedule>(`quotes/${quote.id}/payment-schedule`, refresh);
  const [modal, setModal] = useState<'edit' | 'remove' | null>(null);
  const data = resource.data;
  const editable = canEdit && ['DRAFT', 'CHANGES_REQUESTED', 'APPROVED'].includes(quote.status);
  const approved = editRemovesApproval(quote);
  return (
    <section id="payment-schedule" className="card payment-schedule">
      <SectionTitle
        title="Payment schedule"
        description="Agree how the work will be billed: a deposit, progress payments and a final payment."
        action={
          data?.scheduled &&
          editable && (
            <div className="action-group">
              <Button variant="ghost" onClick={() => setModal('remove')}>
                <Trash2 size={14} />
                Remove
              </Button>
              <Button variant="secondary" onClick={() => setModal('edit')}>
                <Pencil size={14} />
                Edit schedule
              </Button>
            </div>
          )
        }
      />
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        data &&
        (!data.scheduled ? (
          <div className="billing-summary">
            <span className="square-icon">
              <Layers size={20} />
            </span>
            <div>
              <strong>No payment schedule</strong>
              <p>{`Split the quote total of ${money(quote.totalCents)} into percentages or fixed amounts. The client sees the schedule with the quote, and the job created from it is billed one installment at a time.`}</p>
              {editable && (
                <Button variant="secondary" onClick={() => setModal('edit')}>
                  <Plus size={14} />
                  Set up payment schedule
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            {data.problems.map((problem) => (
              <div className="info-note warning-note" role="alert" key={problem}>
                <FileText size={17} />
                <span>{problem}</span>
              </div>
            ))}
            <QuoteScheduleTable schedule={data} />
            <p className="schedule-footnote">
              {quote.status === 'CONVERTED'
                ? 'The job created from this quote carries this schedule.'
                : 'Amounts follow the quote total, including the client’s optional-item choices; the last installment takes what is left. Creating the job copies the schedule to it.'}
            </p>
          </>
        ))
      )}
      {modal === 'edit' && (
        <QuoteScheduleDialog
          quote={quote}
          schedule={data?.scheduled ? data : null}
          approved={approved}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            setModal(null);
            notify(message);
          }}
        />
      )}
      {modal === 'remove' && (
        <QuoteScheduleRemoval
          quote={quote}
          approved={approved}
          firstIsDeposit={!!data?.firstIsDeposit}
          onClose={() => setModal(null)}
          onRemoved={() => {
            setModal(null);
            notify('Payment schedule removed.');
          }}
        />
      )}
    </section>
  );
}

function ApprovalAcknowledgement({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="info-note approval-warning">
      <span>
        The client approved this quote. Changing its payment schedule removes their approval: the quote stays approved,
        the accepted version is kept, and you can send it for re-approval.
      </span>
      <label className="inline-checkbox">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />I understand
        that saving changed terms removes the client’s approval
      </label>
    </div>
  );
}

function QuoteScheduleDialog({
  quote,
  schedule,
  approved,
  onClose,
  onSaved,
}: {
  quote: Work;
  schedule: QuoteSchedule | null;
  approved: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [firstIsDeposit, setFirstIsDeposit] = useState(schedule?.firstIsDeposit ?? false);
  const [acknowledge, setAcknowledge] = useState(false);
  const replacesDeposit = !!quote.depositKind && quote.depositKind !== 'NONE' && !schedule?.firstIsDeposit;
  return (
    <ScheduleEditor
      noun="quote"
      totalCents={quote.totalCents || 0}
      initial={quoteDraftRows(schedule)}
      editing={!!schedule}
      note="Installments are billed in order once the quote becomes a job. A percentage is of the total when each invoice is created, and the last installment takes whatever is left, so rounding never leaves a cent behind."
      onClose={onClose}
      onSubmit={async (payload) => {
        await save(
          `quotes/${quote.id}/payment-schedule`,
          {
            kind: payload.kind,
            installments: payload.installments.map(({ description, value }) => ({ description, value })),
            firstIsDeposit,
            ...(approved ? { acknowledgeApprovalChange: acknowledge } : {}),
          },
          'PUT',
        );
        onSaved(schedule ? 'Payment schedule updated.' : 'Payment schedule set up.');
      }}
    >
      <label className="inline-checkbox schedule-deposit">
        <input type="checkbox" checked={firstIsDeposit} onChange={(event) => setFirstIsDeposit(event.target.checked)} />
        The first installment is the required deposit
        {replacesDeposit ? ' (replaces the current deposit requirement)' : ''}
      </label>
      {approved && <ApprovalAcknowledgement checked={acknowledge} onChange={setAcknowledge} />}
    </ScheduleEditor>
  );
}

function QuoteScheduleRemoval({
  quote,
  approved,
  firstIsDeposit,
  onClose,
  onRemoved,
}: {
  quote: Work;
  approved: boolean;
  firstIsDeposit: boolean;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [acknowledge, setAcknowledge] = useState(false);
  return (
    <Modal title="Remove payment schedule" onClose={onClose}>
      <p className="confirm-copy">
        Remove this quote’s payment schedule. The job created from it will be invoiced as a whole unless you set up a
        schedule there.{firstIsDeposit ? ' The required deposit stays as it is; change it in the quote editor.' : ''}
      </p>
      {approved && <ApprovalAcknowledgement checked={acknowledge} onChange={setAcknowledge} />}
      <Form
        submitLabel="Remove schedule"
        onCancel={onClose}
        onSubmit={async () => {
          await save(
            `quotes/${quote.id}/payment-schedule`,
            approved ? { acknowledgeApprovalChange: acknowledge } : {},
            'DELETE',
          );
          onRemoved();
        }}
      >
        <span />
      </Form>
    </Modal>
  );
}

/** A quote's schedule as staff and the client hub show it. */
export function QuoteScheduleTable({ schedule, currency }: { schedule: QuoteSchedule; currency?: string }) {
  return (
    <div className="table-scroll">
      <table className="schedule-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Installment</th>
            <th scope="col" className="numeric">
              Share
            </th>
            <th scope="col" className="numeric">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {schedule.installments.map((row) => (
            <tr key={row.position}>
              <td className="col-n">{row.position}</td>
              <td className="col-name">
                <strong>{row.description}</strong>
                {row.deposit && <small className="cell-note">Required deposit</small>}
                {row.last && <small className="cell-note">Takes what is left of the total</small>}
              </td>
              <td className="numeric col-share">{shareText(row)}</td>
              <td className="numeric col-amount">
                <strong>{money(row.amountCents, currency)}</strong>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
