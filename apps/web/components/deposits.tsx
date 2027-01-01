'use client';
import { useState } from 'react';
import { FileText, Pencil, Plus, ReceiptText, Undo2, Wallet } from 'lucide-react';
import { StatementDialog } from './client-statement';
import { ClientPaymentList, RecordClientPaymentDialog } from './client-payment';
import { amountField, companyDateKey, date, localInputToIso, money, save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { refundBody, refundDate } from '@/lib/refunds';
import {
  applicationLabel,
  availableDeposits,
  balanceLabel,
  canEditDeposit,
  canRefundDeposit,
  canVoidDeposit,
  defaultApplication,
  depositEditBody,
  depositMethodLabel,
  paidMethodLabel,
  depositMethods,
  depositState,
  remainingRequired,
  voidReasonLabel,
  requirementSummary,
  type ClientBilling,
  type Deposit,
  type DepositKind,
  type InitialBalance,
  type InvoiceDepositApplication,
} from '@/lib/deposit-presentation';
import {
  Button,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loading,
  Modal,
  SectionTitle,
  Select,
  cents,
  optional,
  value,
} from './ui';

// Deposits and client credit. Every amount comes from the API; recording a deposit is
// bookkeeping for money already received and never charges a card.
const today = () => companyDateKey(new Date());
// Badge styling with the deposit's own state label (the shared Badge humanizes document statuses).
const DepositBadge = ({ state }: { state: string }) => (
  <span
    className={`badge ${state === 'Voided' || state === 'Refunded' ? 'gray' : state === 'Fully applied' ? 'green' : 'amber'}`}
  >
    <span />
    {state}
  </span>
);

/** Quote form fields for a required deposit: none, a percentage of the total or a fixed amount. */
export function DepositRequirementFields({
  kind,
  amount,
  onChange,
  fromSchedule = false,
}: {
  kind: DepositKind;
  amount: string;
  onChange: (kind: DepositKind, amount: string) => void;
  /** The deposit is the payment schedule's first installment. */ fromSchedule?: boolean;
}) {
  return (
    <div className="form-row deposit-requirement">
      <Field
        label="Required deposit"
        hint={
          fromSchedule
            ? 'The first installment of the payment schedule; change it there.'
            : "Collected offline after approval; a percentage follows the total, including the client's optional-item choices."
        }
      >
        <Select
          aria-label="Required deposit"
          value={kind}
          disabled={fromSchedule}
          onChange={(event) => onChange(event.target.value as DepositKind, event.target.value === 'NONE' ? '' : amount)}
        >
          <option value="NONE">No deposit</option>
          <option value="PERCENT">Percentage of the total</option>
          <option value="FIXED">Fixed amount</option>
        </Select>
      </Field>
      {kind !== 'NONE' && (
        <Field label={kind === 'PERCENT' ? 'Deposit percentage' : 'Deposit amount'} required>
          <input
            aria-label={kind === 'PERCENT' ? 'Deposit percentage' : 'Deposit amount'}
            type="number"
            min="0.01"
            max={kind === 'PERCENT' ? 100 : undefined}
            step="0.01"
            required
            value={amount}
            disabled={fromSchedule}
            onChange={(event) => onChange(kind, event.target.value)}
          />
        </Field>
      )}
    </div>
  );
}

function RecordDepositDialog({
  path,
  title,
  subtitle,
  defaultCents,
  onClose,
  onRecorded,
}: {
  path: string;
  title: string;
  subtitle: string;
  defaultCents?: number;
  onClose: () => void;
  onRecorded: () => void;
}) {
  const [key] = useState(() => crypto.randomUUID());
  return (
    <Modal title={title} subtitle={subtitle} onClose={onClose}>
      <Form
        submitLabel="Record deposit"
        onCancel={onClose}
        onSubmit={async (data) => {
          await save(path, {
            amountCents: cents(data, 'amount'),
            method: value(data, 'method'),
            reference: optional(data, 'reference'),
            receivedAt: localInputToIso(`${value(data, 'receivedAt')}T12:00:00`),
            idempotencyKey: key,
          });
          onRecorded();
        }}
      >
        <p className="confirm-copy">
          Record money the client has already paid you. Nothing is charged: Open Fieldwork keeps the record and applies
          it to invoices as client credit.
        </p>
        <Field label="Amount received" required>
          <input
            name="amount"
            type="number"
            min="0.01"
            step="0.01"
            required
            defaultValue={defaultCents ? amountField(defaultCents) : undefined}
          />
        </Field>
        <div className="form-row">
          <Field label="Method" required>
            <Select name="method">
              {depositMethods.map(([method, label]) => (
                <option key={method} value={method}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date received" required>
            <input name="receivedAt" type="date" required defaultValue={today()} max={today()} />
          </Field>
        </div>
        <Field label="Details">
          <input name="reference" maxLength={300} placeholder="Check number or transfer reference" />
        </Field>
      </Form>
    </Modal>
  );
}

/** An amount owed from before Open Fieldwork, entered once with optional details. */
function InitialBalanceDialog({
  clientId,
  onClose,
  onSaved,
}: {
  clientId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [key] = useState(() => crypto.randomUUID());
  return (
    <Modal
      title="Set initial balance"
      subtitle="What this client already owed before you started using Open Fieldwork."
      onClose={onClose}
    >
      <Form
        submitLabel="Save initial balance"
        onCancel={onClose}
        onSubmit={async (data) => {
          await save(`clients/${encodeURIComponent(clientId)}/initial-balances`, {
            amountCents: cents(data, 'amount'),
            details: optional(data, 'details'),
            idempotencyKey: key,
          });
          onSaved();
        }}
      >
        <p className="confirm-copy">
          It shows as outstanding on the client's account and statements until it is deleted. Deposits on account count
          against it. Nothing is charged.
        </p>
        <Field label="Amount owed" required>
          <input name="amount" type="number" min="0.01" step="0.01" required />
        </Field>
        <Field label="Details">
          <input
            name="details"
            maxLength={500}
            placeholder="For example: balance carried over from the previous system"
          />
        </Field>
      </Form>
    </Modal>
  );
}

function InitialBalanceList({
  balances,
  onRemove,
}: {
  balances: InitialBalance[];
  onRemove?: (balance: InitialBalance) => void;
}) {
  return (
    <div className="deposit-list initial-balances">
      {balances.map((balance) => (
        <div key={balance.id} className="deposit-row">
          <div className="deposit-row-main">
            <div>
              <strong>{money(balance.amountCents)}</strong>
              <small>
                Initial balance · set {date(balance.createdAt)}
                {balance.createdBy && ` by ${balance.createdBy}`}
                {balance.details && ` · ${balance.details}`}
              </small>
            </div>
            <div className="deposit-row-side">
              <span className="badge amber">
                <span />
                Outstanding
              </span>
              {onRemove && (
                <Button variant="ghost" onClick={() => onRemove(balance)}>
                  Delete
                </Button>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Correct how a deposit was paid, its details and the day it was received. */
function EditDepositDialog({
  deposit,
  onClose,
  onSaved,
}: {
  deposit: Deposit;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const receivedDay = companyDateKey(deposit.receivedAt);
  return (
    <Modal
      title="Edit deposit"
      subtitle={`${money(deposit.amountCents)} received ${date(deposit.receivedAt)}`}
      onClose={onClose}
    >
      <Form
        submitLabel="Save deposit"
        onCancel={onClose}
        onSubmit={async (data) => {
          const body = depositEditBody(
            { ...deposit, receivedDay },
            {
              method: value(data, 'method'),
              reference: String(data.get('reference') ?? ''),
              receivedDay: value(data, 'receivedAt'),
            },
            (day) => localInputToIso(`${day}T12:00:00`),
          );
          if (!body) {
            onClose();
            return;
          }
          await save(`deposits/${encodeURIComponent(deposit.id)}`, body, 'PATCH');
          onSaved('Deposit updated.');
        }}
      >
        <p className="confirm-copy">
          Correct how the money was paid, its details or the day it was received. The amount cannot change: to correct
          it, void the deposit and record it again. A receipt already sent is not sent again.
        </p>
        <div className="form-row">
          <Field label="Method" required>
            <Select name="method" defaultValue={deposit.method}>
              {depositMethods.map(([method, label]) => (
                <option key={method} value={method}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date received" required>
            <input name="receivedAt" type="date" required defaultValue={receivedDay} max={today()} />
          </Field>
        </div>
        <Field label="Details">
          <input
            name="reference"
            maxLength={300}
            defaultValue={deposit.reference ?? ''}
            placeholder="Check number or transfer reference"
          />
        </Field>
      </Form>
    </Modal>
  );
}

/** Offline path: record money already returned to the client from a deposit's unapplied credit. */
function RefundDepositDialog({
  deposit,
  onClose,
  onSaved,
}: {
  deposit: Deposit;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [key] = useState(() => crypto.randomUUID());
  return (
    <Modal
      title="Refund deposit credit"
      subtitle={`${money(deposit.amountCents)} received ${date(deposit.receivedAt)} · ${money(deposit.availableCents)} unapplied`}
      onClose={onClose}
    >
      <Form
        submitLabel="Record refund"
        onCancel={onClose}
        onSubmit={async (data) => {
          const body = refundBody(
            {
              amount: Number(value(data, 'amount')),
              method: value(data, 'method'),
              reference: value(data, 'reference'),
              note: value(data, 'note'),
              date: refundDate(value(data, 'date'), today(), (day) => localInputToIso(`${day}T12:00:00`)),
              key,
            },
            deposit.availableCents,
            'from this deposit',
          );
          await save(`deposits/${encodeURIComponent(deposit.id)}/refunds`, body);
          onSaved(`Refund of ${money(body.amountCents)} recorded.`);
        }}
      >
        <p className="confirm-copy">
          Record money you have already returned to the client outside Open Fieldwork. Only credit not applied to an
          invoice can be refunded; remove the deposit from an invoice first to refund that part. The deposit stays in
          the history as received, its credit left goes down, and a refund cannot be undone.
        </p>
        <div className="form-row">
          <Field
            label="Amount refunded"
            required
            hint={`Up to ${money(deposit.availableCents)}${deposit.refundedCents ? ` (${money(deposit.refundedCents)} already refunded)` : ''}.`}
          >
            <input
              name="amount"
              type="number"
              required
              min="0.01"
              step="0.01"
              max={deposit.availableCents / 100}
              defaultValue={amountField(deposit.availableCents)}
            />
          </Field>
          <Field label="Returned by" required>
            <Select name="method" defaultValue={deposit.method}>
              {depositMethods.map(([method, label]) => (
                <option key={method} value={method}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="form-row">
          <Field label="Date returned" hint="Defaults to today.">
            <input name="date" type="date" max={today()} />
          </Field>
          <Field label="Reference">
            <input name="reference" maxLength={300} placeholder="Check number or transfer reference" />
          </Field>
        </div>
        <Field label="Internal note">
          <textarea name="note" maxLength={1000} rows={2} placeholder="Why the money was returned" />
        </Field>
      </Form>
    </Modal>
  );
}

function DepositList({
  deposits,
  onVoid,
  onEdit,
  onRefund,
}: {
  deposits: Deposit[];
  onVoid?: (deposit: Deposit) => void;
  onEdit?: (deposit: Deposit) => void;
  onRefund?: (deposit: Deposit) => void;
}) {
  return (
    <div className="deposit-list">
      {deposits.map((deposit) => {
        const state = depositState(deposit);
        return (
          <div key={deposit.id} className={deposit.voidedAt ? 'deposit-row voided' : 'deposit-row'}>
            <div className="deposit-row-main">
              <div>
                <strong>{money(deposit.amountCents)}</strong>
                <small>
                  {date(deposit.receivedAt)} ·{' '}
                  {paidMethodLabel(deposit.method, { online: deposit.paidOnline, test: deposit.testPayment })}
                  {deposit.reference && ` · ${deposit.reference}`}
                  {deposit.quote && ` · Quote #${deposit.quote.number}`}
                </small>
              </div>
              <div className="deposit-row-side">
                <DepositBadge state={state} />
                {!deposit.voidedAt && <small>{money(deposit.availableCents)} credit left</small>}
                {onEdit && canEditDeposit(deposit) && (
                  <button
                    className="icon-button"
                    aria-label={`Edit the ${money(deposit.amountCents)} deposit received ${date(deposit.receivedAt)}`}
                    onClick={() => onEdit(deposit)}
                  >
                    <Pencil size={14} />
                  </button>
                )}
                {onRefund && canRefundDeposit(deposit) && (
                  <Button variant="ghost" onClick={() => onRefund(deposit)}>
                    Refund
                  </Button>
                )}
                {onVoid && canVoidDeposit(deposit) && (
                  <Button variant="ghost" onClick={() => onVoid(deposit)}>
                    Void
                  </Button>
                )}
              </div>
            </div>
            {!!deposit.applications.length && (
              <ul className="deposit-applications">
                {deposit.applications.map((application) => (
                  <li key={application.id}>
                    <span>
                      {money(application.amountCents)} · invoice #{application.invoice?.number ?? '—'}
                    </span>
                    <small>
                      {applicationLabel(application)} · {date(application.releasedAt || application.appliedAt)}
                    </small>
                  </li>
                ))}
              </ul>
            )}
            {!!deposit.refunds?.length && (
              <ul className="deposit-applications deposit-refunds">
                {deposit.refunds.map((refund) => (
                  <li key={refund.id}>
                    <span>
                      {money(refund.amountCents)} refunded · {depositMethodLabel(refund.method)}
                      {refund.reference && ` · ${refund.reference}`}
                    </span>
                    <small>
                      {date(refund.refundedAt)}
                      {refund.note && ` · ${refund.note}`}
                    </small>
                  </li>
                ))}
              </ul>
            )}
            {deposit.voidedAt && (
              <small className="cell-note">
                Voided {date(deposit.voidedAt)} · {voidReasonLabel(deposit.voidReason)}
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Quote detail: the required deposit and deposits recorded for the quote. */
// `allowed` is the signed-in user's Payments permission; without it deposits are read-only.
export function QuoteDeposits({
  quote,
  onChanged,
  allowed = true,
}: {
  quote: Work;
  onChanged: (message: string) => void;
  allowed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const deposits = quote.deposits ?? [];
  const canRecord = allowed && ['APPROVED', 'CONVERTED'].includes(quote.status);
  if (!quote.depositCents && !deposits.length && !canRecord) return null;
  const recorded = deposits.filter((row) => !row.voidedAt).reduce((sum, row) => sum + row.amountCents, 0),
    remaining = remainingRequired(quote.depositCents, deposits);
  return (
    <section className="card">
      <SectionTitle
        title="Deposit"
        description={requirementSummary(quote.depositKind, quote.depositValue)}
        action={
          canRecord && (
            <Button variant="secondary" onClick={() => setOpen(true)}>
              <Plus size={15} />
              Record deposit
            </Button>
          )
        }
      />
      <div className="deposit-summary">
        <div>
          <small>Required</small>
          <strong>{money(quote.depositCents)}</strong>
        </div>
        <div>
          <small>Recorded</small>
          <strong>{money(recorded)}</strong>
        </div>
        <div>
          <small>Still to collect</small>
          <strong>{money(remaining)}</strong>
        </div>
      </div>
      {deposits.length ? (
        <DepositList deposits={deposits} />
      ) : (
        <p className="muted deposit-empty">
          {canRecord
            ? 'No deposit recorded yet. Invoices created for this work apply recorded deposits automatically.'
            : 'Deposits are recorded once the client approves the quote.'}
        </p>
      )}
      {open && (
        <RecordDepositDialog
          path={`quotes/${quote.id}/deposits`}
          title="Record quote deposit"
          subtitle={`Quote #${quote.number} · ${money(remaining)} still to collect`}
          defaultCents={remaining || undefined}
          onClose={() => setOpen(false)}
          onRecorded={() => {
            setOpen(false);
            onChanged('Deposit recorded.');
          }}
        />
      )}
    </section>
  );
}

function ApplyDepositDialog({
  invoice,
  onClose,
  onApplied,
}: {
  invoice: Work;
  onClose: () => void;
  onApplied: () => void;
}) {
  const billing = useResource<ClientBilling>(`clients/${invoice.clientId}/billing`);
  const balance = (invoice.totalCents || 0) - (invoice.paidCents || 0);
  const [choice, setChoice] = useState<string>('');
  const [keys] = useState(() => ({ deposit: crypto.randomUUID(), apply: crypto.randomUUID() }));
  const credit = availableDeposits(billing.data?.deposits);
  const selected = credit.find((row) => row.id === choice) ?? (choice === 'new' ? null : credit[0]);
  const mode = choice === 'new' || (!credit.length && !billing.loading) ? 'new' : 'credit';
  return (
    <Modal
      title="Apply a deposit"
      subtitle={`Invoice #${invoice.number} · ${money(balance)} balance`}
      onClose={onClose}
    >
      {billing.loading ? (
        <Loading />
      ) : billing.error ? (
        <ErrorMessage message={billing.error} retry={billing.reload} />
      ) : (
        <Form
          submitLabel="Apply deposit"
          onCancel={onClose}
          onSubmit={async (data) => {
            let depositId = selected?.id;
            if (mode === 'new')
              depositId = (
                await save<Deposit>(`clients/${invoice.clientId}/deposits`, {
                  amountCents: cents(data, 'newAmount'),
                  method: value(data, 'method'),
                  reference: optional(data, 'reference'),
                  receivedAt: localInputToIso(`${value(data, 'receivedAt')}T12:00:00`),
                  idempotencyKey: keys.deposit,
                })
              ).id;
            await save(`invoices/${invoice.id}/deposits`, {
              depositId,
              amountCents: cents(data, 'amount'),
              idempotencyKey: keys.apply,
            });
            onApplied();
          }}
        >
          <fieldset className="deposit-choices">
            <legend>Deposit to apply</legend>
            {credit.map((deposit, index) => (
              <label key={deposit.id}>
                <input
                  type="radio"
                  name="deposit"
                  checked={mode === 'credit' && (selected?.id ?? credit[0]?.id) === deposit.id}
                  onChange={() => setChoice(deposit.id)}
                />
                <span>
                  <strong>{money(deposit.availableCents)} credit</strong>
                  <small>
                    {date(deposit.receivedAt)} ·{' '}
                    {paidMethodLabel(deposit.method, { online: deposit.paidOnline, test: deposit.testPayment })}
                    {deposit.quote && ` · Quote #${deposit.quote.number}`}
                    {index === 0 && ' · largest'}
                  </small>
                </span>
              </label>
            ))}
            <label>
              <input type="radio" name="deposit" checked={mode === 'new'} onChange={() => setChoice('new')} />
              <span>
                <strong>Record a new deposit</strong>
                <small>Money received now that is not on the client account yet</small>
              </span>
            </label>
          </fieldset>
          {mode === 'new' ? (
            <>
              <div className="form-row">
                <Field label="Amount received" required>
                  <input name="newAmount" type="number" min="0.01" step="0.01" required defaultValue={balance / 100} />
                </Field>
                <Field label="Method" required>
                  <Select name="method">
                    {depositMethods.map(([method, label]) => (
                      <option key={method} value={method}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="form-row">
                <Field label="Date received" required>
                  <input name="receivedAt" type="date" required defaultValue={today()} max={today()} />
                </Field>
                <Field label="Details">
                  <input name="reference" maxLength={300} />
                </Field>
              </div>
            </>
          ) : null}
          <Field
            label="Amount to apply"
            required
            hint="At most the deposit's remaining credit and the invoice balance; the rest stays as client credit."
          >
            <input
              key={mode + (selected?.id ?? '')}
              name="amount"
              type="number"
              min="0.01"
              step="0.01"
              required
              max={(mode === 'new' ? balance : defaultApplication(selected?.availableCents ?? 0, balance)) / 100}
              defaultValue={
                (mode === 'new' ? balance : defaultApplication(selected?.availableCents ?? 0, balance)) / 100
              }
            />
          </Field>
        </Form>
      )}
    </Modal>
  );
}

/** Invoice detail: deposits applied to this invoice, with apply and remove. */
export function InvoiceDeposits({
  invoice,
  onChanged,
  allowed = true,
}: {
  invoice: Work;
  onChanged: (message: string) => void;
  allowed?: boolean;
}) {
  const [applying, setApplying] = useState(false);
  const [removing, setRemoving] = useState<InvoiceDepositApplication | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const applications = invoice.depositApplications ?? [];
  const canApply = allowed && !!invoice.capabilities?.canApplyDeposit;
  const canRemove = allowed && ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status);
  if (!applications.length && !canApply) return null;
  async function remove() {
    if (!removing) return;
    setBusy(true);
    setError('');
    try {
      await save(`invoices/${invoice.id}/deposits/${removing.id}/remove`);
      setRemoving(null);
      onChanged('Deposit removed and returned to client credit.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to remove this deposit.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <SectionTitle
        title="Deposits"
        description="Client credit applied to this invoice counts as paid."
        action={
          canApply && (
            <Button variant="secondary" onClick={() => setApplying(true)}>
              <Wallet size={15} />
              Apply deposit
            </Button>
          )
        }
      />
      {applications.length ? (
        <div className="payment-list">
          {applications.map((application) => (
            <div key={application.id} className={application.releasedAt ? 'released' : undefined}>
              <span className="square-icon">
                <Wallet size={18} />
              </span>
              <div>
                <strong>{applicationLabel(application)}</strong>
                <small>
                  Deposit received {date(application.deposit.receivedAt)} ·{' '}
                  {depositMethodLabel(application.deposit.method)}
                  {application.deposit.reference && ` · ${application.deposit.reference}`}
                  {application.deposit.quote && ` · Quote #${application.deposit.quote.number}`}
                </small>
              </div>
              <strong>{money(application.amountCents)}</strong>
              {!application.releasedAt && canRemove && (
                <Button
                  variant="ghost"
                  aria-label={`Remove ${money(application.amountCents)} deposit`}
                  onClick={() => {
                    setError('');
                    setRemoving(application);
                  }}
                >
                  <Undo2 size={15} />
                  Remove
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Empty
          title="No deposit applied"
          text="Apply a deposit from the client's account credit, or record one received now."
        />
      )}
      {applying && (
        <ApplyDepositDialog
          invoice={invoice}
          onClose={() => setApplying(false)}
          onApplied={() => {
            setApplying(false);
            onChanged('Deposit applied.');
          }}
        />
      )}
      {removing && (
        <Modal title="Remove deposit" onClose={() => setRemoving(null)}>
          <p className="confirm-copy">
            Return {money(removing.amountCents)} to the client&apos;s account credit so it can be applied elsewhere.
            This invoice&apos;s balance increases by the same amount. Payment reminders that already stopped are not
            restored.
          </p>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button variant="secondary" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button busy={busy} onClick={remove}>
              Remove deposit
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** Client profile: account balance and every deposit with its applications. */
export function ClientBillingCard({
  clientId,
  clientName = 'Client',
  refresh,
  notify,
  allowed = true,
  canEmailStatement = true,
}: {
  clientId: string;
  clientName?: string;
  refresh: number;
  notify: (message: string) => void;
  allowed?: boolean;
  canEmailStatement?: boolean;
}) {
  const billing = useResource<ClientBilling>(`clients/${clientId}/billing`, refresh);
  const [recording, setRecording] = useState(false);
  const [voiding, setVoiding] = useState<Deposit | null>(null);
  const [editing, setEditing] = useState<Deposit | null>(null);
  const [refunding, setRefunding] = useState<Deposit | null>(null);
  const [paying, setPaying] = useState(false);
  const [statement, setStatement] = useState(false);
  const [settingInitial, setSettingInitial] = useState(false);
  const [removingInitial, setRemovingInitial] = useState<InitialBalance | null>(null);
  const data = billing.data;
  return (
    <section className="card">
      <SectionTitle
        title="Billing and credit"
        description="Open invoice balances, any initial balance, payments and deposits held as client credit."
        action={
          <div className="action-group">
            <Button variant="ghost" onClick={() => setStatement(true)}>
              <FileText size={15} />
              Statement
            </Button>
            {allowed && (
              <>
                {!!data?.openInvoices.length && (
                  <Button variant="secondary" onClick={() => setPaying(true)}>
                    <ReceiptText size={15} />
                    Record payment
                  </Button>
                )}
                <Button variant="secondary" onClick={() => setRecording(true)}>
                  <Plus size={15} />
                  Record deposit
                </Button>
                {data && !data.initialBalances?.length && (
                  <Button variant="ghost" onClick={() => setSettingInitial(true)}>
                    <Plus size={15} />
                    Set initial balance
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />
      {billing.loading && !data ? (
        <Loading />
      ) : billing.error ? (
        <ErrorMessage message={billing.error} retry={billing.reload} />
      ) : (
        data && (
          <>
            <div className="deposit-summary">
              <div>
                <small>Outstanding</small>
                <strong>{money(data.outstandingCents)}</strong>
              </div>
              <div>
                <small>Credit on account</small>
                <strong>{money(data.creditCents)}</strong>
              </div>
              <div>
                <small>{balanceLabel(data.balanceCents)}</small>
                <strong>{money(Math.abs(data.balanceCents))}</strong>
              </div>
            </div>
            {!!data.initialBalances?.length && (
              <InitialBalanceList balances={data.initialBalances} onRemove={allowed ? setRemovingInitial : undefined} />
            )}
            {data.deposits.length ? (
              <DepositList
                deposits={data.deposits}
                onVoid={allowed ? setVoiding : undefined}
                onEdit={allowed ? setEditing : undefined}
                onRefund={allowed ? setRefunding : undefined}
              />
            ) : (
              <p className="muted deposit-empty">No deposits recorded for this client.</p>
            )}
            <ClientPaymentList payments={data.payments ?? []} />
          </>
        )
      )}
      {statement && (
        <StatementDialog
          clientId={clientId}
          clientName={clientName}
          canEmail={canEmailStatement}
          onClose={() => setStatement(false)}
          notify={notify}
        />
      )}
      {paying && data && (
        <RecordClientPaymentDialog
          clientId={clientId}
          invoices={data.openInvoices}
          onClose={() => setPaying(false)}
          onRecorded={(message) => {
            setPaying(false);
            notify(message);
          }}
        />
      )}
      {recording && (
        <RecordDepositDialog
          path={`clients/${clientId}/deposits`}
          title="Record a deposit"
          subtitle="Held as client credit until applied to an invoice."
          onClose={() => setRecording(false)}
          onRecorded={() => {
            setRecording(false);
            notify('Deposit recorded.');
          }}
        />
      )}
      {settingInitial && (
        <InitialBalanceDialog
          clientId={clientId}
          onClose={() => setSettingInitial(false)}
          onSaved={() => {
            setSettingInitial(false);
            notify('Initial balance saved.');
          }}
        />
      )}
      {removingInitial && (
        <Modal title="Delete initial balance" onClose={() => setRemovingInitial(null)}>
          <Form
            submitLabel="Delete initial balance"
            onCancel={() => setRemovingInitial(null)}
            onSubmit={async () => {
              await save(
                `clients/${encodeURIComponent(clientId)}/initial-balances/${encodeURIComponent(removingInitial.id)}`,
                {},
                'DELETE',
              );
              setRemovingInitial(null);
              notify('Initial balance deleted.');
            }}
          >
            <p className="confirm-copy">
              Take the {money(removingInitial.amountCents)} initial balance off this client's account and statements.
              The record stays in the history.
            </p>
          </Form>
        </Modal>
      )}
      {refunding && (
        <RefundDepositDialog
          deposit={refunding}
          onClose={() => setRefunding(null)}
          onSaved={(message) => {
            setRefunding(null);
            notify(message);
          }}
        />
      )}
      {editing && (
        <EditDepositDialog
          deposit={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
          }}
        />
      )}
      {voiding && (
        <Modal title="Void deposit" onClose={() => setVoiding(null)}>
          <Form
            submitLabel="Void deposit"
            onCancel={() => setVoiding(null)}
            onSubmit={async (form) => {
              await save(`deposits/${voiding.id}/void`, { reason: value(form, 'reason') });
              setVoiding(null);
              notify('Deposit voided.');
            }}
          >
            <p className="confirm-copy">
              Void the {money(voiding.amountCents)} deposit received {date(voiding.receivedAt)} because it was recorded
              by mistake or the money was returned to the client outside Open Fieldwork. It stays in the history (a
              refunded deposit shows as Refunded) but no longer counts as money received or client credit. This cannot
              be undone.
            </p>
            <Field label="Reason" required>
              <Select name="reason">
                <option value="RECORDED_IN_ERROR">Recorded in error</option>
                <option value="DUPLICATE">Duplicate</option>
                <option value="REFUNDED">Refunded to the client</option>
              </Select>
            </Field>
          </Form>
        </Modal>
      )}
    </section>
  );
}
