'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, Mail, Printer } from 'lucide-react';
import { ApiError, date, humanize, money, save } from '@/lib/api';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import type {
  DeliveryInput,
  DeliveryMethod,
  DeliveryOptions,
  DeliveryPreview,
  DeliveryResult,
  LabelFormat,
} from '@/lib/delivery-types';
import {
  deliveryActionLabel,
  deliveryGroupLabels,
  emailResultSummary,
  emailReviewSummary,
  deliveryOutcomeLabel,
  deliveryReason,
  labelFormatLabels,
  plannedDeliveryLabel,
  toggleDeliveryGroup,
} from '@/lib/delivery-presentation';
import { countLabel } from '@/lib/batch-invoicing-presentation';
import { Button, CancelButton, Empty, ErrorMessage, Field, Loading, Modal, SearchField, Select } from '../ui';
import { PdfFileDownload } from '../pdf-download';
import { useRequestKey } from '../time-tracking/timer-state';
import type { ReplyChoice } from '@/lib/email-reply-to';
import { ReplyToPicker } from '../email-reply-to';
import { SendCopyCheckbox } from '../email-copy';
import { EmailRecipientsPicker } from '../email-recipients';
import type { RecipientResult } from '@/lib/email-recipients';
import { EmailAttachmentsPicker, noAttachments, type AttachmentChoice } from '../email-attachments';
import { EmailMessageEditor, emptyMessageState, type MessageState } from '../email-templates';
import { BatchMessageEditor } from './batch-message';
import { changedMessage, messageProblem } from '@/lib/email-templates';
import { mailWhere } from '@/lib/mail-delivery';

/**
 * Batch invoice delivery: choose email or print, select draft / awaiting-payment / past-due invoices, review the
 * server's per-invoice plan, then run it once. Creation, issue, delivery and payment stay separate actions.
 */
export function InvoiceDeliveryDialog({ onClose, onDelivered }: { onClose: () => void; onDelivered: () => void }) {
  const [method, setMethod] = useState<DeliveryMethod>('EMAIL'),
    [attachPdf, setAttachPdf] = useState(false),
    [labelFormat, setLabelFormat] = useState<LabelFormat>('AVERY_5160');
  const [search, setSearch] = useState(''),
    debounced = useDebouncedValue(search);
  const [selected, setSelected] = useState<string[]>([]),
    [notice, setNotice] = useState(''),
    [step, setStep] = useState<'select' | 'review'>('select');
  const [result, setResult] = useState<DeliveryResult | null>(null);
  // The invoice template changed for this run (null: the saved one), and whether it can be sent.
  const [template, setTemplate] = useState<{ subject: string; body: string } | null>(null),
    [templateIssue, setTemplateIssue] = useState<string | null>(null);
  const options = useResource<DeliveryOptions>(
    `invoice-deliveries/options?${new URLSearchParams({ method, ...(debounced ? { search: debounced } : {}) })}`,
  );
  const limit = options.data?.limits.invoices || 100;
  const input: DeliveryInput =
    method === 'EMAIL'
      ? { method, attachPdf, ...(template ? { template } : {}), invoiceIds: selected }
      : { method, labelFormat, invoiceIds: selected };
  function chooseMethod(next: DeliveryMethod) {
    if (next === method) return;
    setMethod(next);
    setSelected([]);
    setNotice('');
  }
  function toggle(id: string, checked: boolean) {
    setNotice('');
    if (checked && selected.length >= limit) {
      setNotice(`Select up to ${limit} invoices per delivery.`);
      return;
    }
    setSelected((current) => (checked ? [...current, id] : current.filter((value) => value !== id)));
  }
  function toggleGroup(ids: string[], checked: boolean) {
    const next = toggleDeliveryGroup(selected, ids, checked, limit);
    setSelected(next.selected);
    setNotice(next.capped ? `Selected up to the ${limit}-invoice limit; deliver the rest in another run.` : '');
  }

  if (result) return <DeliveryResultDialog result={result} onClose={onClose} />;
  if (step === 'review')
    return (
      <DeliveryReview
        input={input}
        onBack={() => {
          setStep('select');
          void options.reload();
        }}
        onClose={onClose}
        onDone={(value) => {
          setResult(value);
          onDelivered();
        }}
      />
    );
  const groups = options.data?.groups || [];
  return (
    <Modal
      title="Deliver invoices"
      subtitle="Send or print several invoices in one reviewed run."
      onClose={onClose}
      wide
    >
      <fieldset className="delivery-methods">
        <legend>Delivery method</legend>
        <label className={method === 'EMAIL' ? 'selected' : ''}>
          <input
            type="radio"
            name="delivery-method"
            aria-label="Email"
            aria-describedby="delivery-email-help"
            checked={method === 'EMAIL'}
            onChange={() => chooseMethod('EMAIL')}
          />
          <Mail size={18} aria-hidden="true" />
          <span>
            <strong>Email</strong>
            <small id="delivery-email-help">
              Drafts are issued, then every selected invoice is emailed to its billing recipients. {mailWhere()}
            </small>
          </span>
        </label>
        <label className={method === 'PRINT' ? 'selected' : ''}>
          <input
            type="radio"
            name="delivery-method"
            aria-label="Print and mail"
            aria-describedby="delivery-print-help"
            checked={method === 'PRINT'}
            onChange={() => chooseMethod('PRINT')}
          />
          <Printer size={18} aria-hidden="true" />
          <span>
            <strong>Print and mail</strong>
            <small id="delivery-print-help">
              Creates one printable PDF and mailing labels for issued invoices. Statuses do not change.
            </small>
          </span>
        </label>
      </fieldset>
      <div className="delivery-settings">
        {method === 'EMAIL' ? (
          <label className="inline-checkbox">
            <input
              type="checkbox"
              aria-label="Attach each invoice PDF to its email"
              checked={attachPdf}
              onChange={(event) => setAttachPdf(event.target.checked)}
            />
            Attach each invoice PDF to its email
          </label>
        ) : (
          <Field label="Label format">
            <Select value={labelFormat} onChange={(event) => setLabelFormat(event.target.value as LabelFormat)}>
              {Object.entries(labelFormatLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <SearchField value={search} onChange={setSearch} placeholder="Search invoice number, title or client…" />
      </div>
      {method === 'EMAIL' && (
        <BatchMessageEditor invoiceId={selected[0]} onChange={setTemplate} onProblem={setTemplateIssue} />
      )}
      {options.loading && !options.data ? (
        <Loading />
      ) : options.error ? (
        <ErrorMessage message={options.error} retry={options.reload} />
      ) : !groups.some((group) => group.total) ? (
        <Empty
          title="Nothing to deliver"
          text={
            method === 'PRINT'
              ? 'Issued invoices with a balance appear here. Drafts are not printed.'
              : 'Draft, awaiting-payment and past-due invoices appear here.'
          }
        />
      ) : (
        <div className="delivery-groups">
          {groups
            .filter((group) => group.total)
            .map((group) => {
              const ids = group.items.map((row) => row.id),
                all = ids.length > 0 && ids.every((id) => selected.includes(id));
              return (
                <section key={group.group} className="delivery-group" aria-labelledby={`delivery-${group.group}`}>
                  <header>
                    <label className="inline-checkbox">
                      <input
                        type="checkbox"
                        aria-label={`Select all ${group.items.length} listed ${deliveryGroupLabels[group.group].toLowerCase()} invoices`}
                        checked={all}
                        onChange={(event) => toggleGroup(ids, event.target.checked)}
                      />
                      <strong id={`delivery-${group.group}`}>{deliveryGroupLabels[group.group]}</strong>
                      <span className="count">{group.total}</span>
                    </label>
                    {group.total > group.items.length && (
                      <small>Showing the newest {group.items.length}. Search to narrow the list.</small>
                    )}
                  </header>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">
                            <span className="sr-only">Select</span>
                          </th>
                          <th scope="col">Invoice</th>
                          <th scope="col">Client</th>
                          <th scope="col" className="numeric">
                            Balance
                          </th>
                          <th scope="col">Due</th>
                          <th scope="col">Last delivered</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((row) => (
                          <tr key={row.id}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select invoice ${row.number}`}
                                checked={selected.includes(row.id)}
                                onChange={(event) => toggle(row.id, event.target.checked)}
                              />
                            </td>
                            <td>
                              <Link href={`/invoices/${row.id}`} target="_blank" rel="noopener noreferrer">
                                <strong>#{row.number}</strong>
                              </Link>
                              <small className="cell-note">{row.title}</small>
                            </td>
                            <td>{row.client.name}</td>
                            <td className="numeric">{money(row.balanceCents)}</td>
                            <td>{row.dueAt ? date(row.dueAt) : 'No due date'}</td>
                            <td>
                              {row.lastDelivery ? (
                                <>
                                  {row.lastDelivery.method === 'EMAIL' ? 'Emailed' : 'Printed'}
                                  <small className="cell-note">{date(row.lastDelivery.createdAt)}</small>
                                </>
                              ) : (
                                'Not yet'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              );
            })}
        </div>
      )}
      {options.data?.truncated && (
        <p className="invoicing-help">
          Only the newest 1000 deliverable invoices were considered. Search to find older invoices.
        </p>
      )}
      {notice && (
        <p role="status" className="invoicing-notice warning">
          {notice}
        </p>
      )}
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={!selected.length || (method === 'EMAIL' && !!templateIssue)}
          onClick={() => setStep('review')}
        >
          Review {countLabel(selected.length, 'invoice')}
          <ArrowRight size={15} />
        </Button>
      </div>
    </Modal>
  );
}

/** `attachments` replaces the PDF checkbox; `blocked` holds the send while it is over the limit. */
function DeliveryReview({
  input,
  title,
  onBack,
  onAttachPdfChange,
  attachments,
  blocked = false,
  changed,
  onClose,
  onDone,
}: {
  input: DeliveryInput;
  title?: string;
  onBack?: () => void;
  onAttachPdfChange?: (value: boolean) => void;
  attachments?: ReactNode;
  blocked?: boolean;
  changed?: boolean;
  onClose: () => void;
  onDone: (result: DeliveryResult) => void;
}) {
  const [preview, setPreview] = useState<DeliveryPreview | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [stale, setStale] = useState(false),
    [revision, setRevision] = useState(0);
  const keyFor = useRequestKey(),
    request = JSON.stringify(input);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setStale(false);
    void save<DeliveryPreview>('invoice-deliveries/preview', JSON.parse(request))
      .then((value) => {
        if (active) setPreview(value);
      })
      .catch((problem) => {
        if (active) setError(problem instanceof Error ? problem.message : 'Unable to review this delivery.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request, revision]);
  async function run() {
    if (saving || loading || stale || blocked || !preview?.eligible || !preview.previewToken) return;
    setSaving(true);
    setError('');
    try {
      const body = { ...(JSON.parse(request) as DeliveryInput), previewToken: preview.previewToken };
      onDone(await save<DeliveryResult>('invoice-deliveries', { ...body, idempotencyKey: keyFor(body) }));
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'Unable to deliver. Retry the unchanged request to recover a completed result.',
      );
      if (problem instanceof ApiError && problem.status === 409) setStale(true);
    } finally {
      setSaving(false);
    }
  }
  const deliverable = preview ? preview.items.filter((item) => item.outcome !== 'SKIP').length : 0;
  return (
    <Modal
      title={title || (input.method === 'EMAIL' ? 'Review email delivery' : 'Review print delivery')}
      subtitle="Every outcome below is calculated by the server for this exact selection."
      onClose={() => {
        if (!saving) onClose();
      }}
      changed={changed}
      wide
    >
      {loading && !preview ? (
        <Loading />
      ) : (
        preview && (
          <>
            <p className="invoicing-notice">
              <Check size={18} />
              <span>
                {input.method === 'EMAIL'
                  ? emailReviewSummary(preview.summary, preview.attachPdf, preview.attachments?.length ?? 0)
                  : `${countLabel(preview.summary.print, 'invoice')} will be included in one printable PDF with ${countLabel(preview.summary.labels, 'mailing label')} (${labelFormatLabels[preview.labelFormat!]}). Statuses do not change.${preview.summary.labelsMissing ? ` ${countLabel(preview.summary.labelsMissing, 'client')} without a billing address will get no label.` : ''}`}
                {input.method === 'PRINT' && preview.summary.skip
                  ? ` ${countLabel(preview.summary.skip, 'invoice')} will be skipped.`
                  : ''}
              </span>
            </p>
            {!!preview.reasons.length && (
              <div className="batch-reasons" role="alert">
                <ul>
                  {preview.reasons.map((reason) => (
                    <li key={reason.code}>{reason.message}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="table-scroll delivery-review">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Invoice</th>
                    <th scope="col">Client</th>
                    <th scope="col" className="numeric">
                      Balance
                    </th>
                    <th scope="col">Outcome</th>
                    <th scope="col">{input.method === 'EMAIL' ? 'Recipients' : 'Label'}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.items.map((item) => (
                    <tr key={item.invoiceId} className={item.outcome === 'SKIP' ? 'unavailable' : ''}>
                      <td>
                        <strong>#{item.number}</strong>
                        {item.group && <small className="cell-note">{deliveryGroupLabels[item.group]}</small>}
                      </td>
                      <td>{item.client.name}</td>
                      <td className="numeric">{money(item.balanceCents)}</td>
                      <td>
                        <span
                          className={`badge ${item.outcome === 'SKIP' ? 'gray' : item.outcome === 'ISSUE_AND_EMAIL' ? 'amber' : 'green'}`}
                        >
                          <span />
                          {plannedDeliveryLabel(item.outcome)}
                        </span>
                        {item.reason && (
                          <small className="cell-note client-invoice-reason">{deliveryReason(item.reason)}</small>
                        )}
                      </td>
                      <td>
                        {item.outcome === 'EMAIL' && item.startsReminders && (
                          <small className="cell-note">First email: starts payment reminders</small>
                        )}
                        {input.method === 'EMAIL' ? (
                          item.recipients.length || item.otherAddresses?.length ? (
                            <ul className="delivery-recipients">
                              {item.recipients.map((recipient) => (
                                <li key={`${recipient.source}:${recipient.email}`}>
                                  {recipient.name}
                                  <small>{recipient.email}</small>
                                </li>
                              ))}
                              {item.otherAddresses?.map((email) => (
                                <li key={`OTHER:${email}`}>
                                  {email}
                                  <small>Added for this email</small>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            '—'
                          )
                        ) : item.labelAddress ? (
                          <address className="delivery-label">
                            {item.labelAddress.map((line, index) => (
                              <span key={index}>{line}</span>
                            ))}
                          </address>
                        ) : item.outcome === 'PRINT' ? (
                          <small className="cell-note client-invoice-reason">No billing address; no label</small>
                        ) : (
                          '—'
                        )}
                        {!!item.excludedRecipients.length && (
                          <small className="cell-note">
                            {countLabel(item.excludedRecipients.length, 'contact')} not authorized for every service
                            property
                          </small>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="invoicing-help">
              The run is recorded once and can be retried safely. It never changes amounts or records payments.
            </p>
          </>
        )
      )}
      {error && <ErrorMessage message={error} />}
      {stale && (
        <p className="invoicing-notice warning">
          Invoices or recipients changed since this review. Refresh it, or go back and adjust the selection.
        </p>
      )}
      {attachments}
      {!attachments && onAttachPdfChange && input.method === 'EMAIL' && (
        <label className="inline-checkbox">
          <input
            type="checkbox"
            aria-label="Attach the invoice PDF to this email"
            checked={input.attachPdf}
            disabled={saving}
            onChange={(event) => onAttachPdfChange(event.target.checked)}
          />
          Attach the invoice PDF to this email
        </label>
      )}
      <div className="form-footer">
        {onBack && (
          <Button type="button" variant="ghost" disabled={saving} onClick={onBack}>
            <ArrowLeft size={15} />
            Back to selection
          </Button>
        )}
        <CancelButton disabled={saving} onCancel={onClose} />
        <Button
          type="button"
          variant="secondary"
          busy={loading}
          disabled={saving}
          onClick={() => setRevision((value) => value + 1)}
        >
          Refresh review
        </Button>
        <Button type="button" busy={saving} disabled={loading || stale || blocked || !preview?.eligible} onClick={run}>
          {deliveryActionLabel(input.method, deliverable)}
        </Button>
      </div>
    </Modal>
  );
}

/** Email one issued invoice through the same reviewed, idempotent delivery path as a batch run. */
export function InvoiceEmailDialog({
  invoiceId,
  number,
  onClose,
  onSent,
}: {
  invoiceId: string;
  number?: number | string;
  onClose: () => void;
  onSent: () => void;
}) {
  // The PDF and files from the invoice's notes, within 10 MB together.
  const [choice, setChoice] = useState<AttachmentChoice>(noAttachments),
    [ready, setReady] = useState(false),
    [result, setResult] = useState<DeliveryResult | null>(null);
  // The message, filled from the template and editable for this email; the review follows it after a pause.
  const [message, setMessage] = useState<MessageState>(emptyMessageState);
  // Where replies to this email go, when changed from the default.
  const [replyTo, setReplyTo] = useState<ReplyChoice | null>(null);
  // A blind copy to the person sending it.
  const [copy, setCopy] = useState(false);
  // People left out of this email and other addresses added; the review follows them.
  const [recipients, setRecipients] = useState<RecipientResult>({ choice: null, problem: null });
  const changed = changedMessage(message.filled, message.edited),
    typed = changed ? JSON.stringify(changed) : '',
    settled = useDebouncedValue(typed, 400);
  const messageReady = !!message.filled && !messageProblem(message.edited) && settled === typed;
  if (result) return <DeliveryResultDialog result={result} onClose={onClose} />;
  return (
    <DeliveryReview
      title={number ? `Email invoice #${number}` : 'Email invoice'}
      input={{
        method: 'EMAIL',
        attachPdf: choice.attachPdf,
        ...(choice.attachmentIds.length ? { attachmentIds: choice.attachmentIds } : {}),
        ...(settled && !messageProblem(message.edited) ? { message: JSON.parse(settled) } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(copy ? { copyToSender: true } : {}),
        ...(recipients.choice && !recipients.problem ? { recipients: recipients.choice } : {}),
        invoiceIds: [invoiceId],
      }}
      attachments={
        <>
          <EmailRecipientsPicker kind="INVOICE" id={invoiceId} onChange={setRecipients} />
          <EmailMessageEditor kind="INVOICE" documentId={invoiceId} value={message} onChange={setMessage} />
          <EmailAttachmentsPicker
            kind="INVOICE"
            id={invoiceId}
            value={choice}
            onChange={setChoice}
            onReady={setReady}
          />
          <ReplyToPicker itemType="INVOICES" value={replyTo} onChange={setReplyTo} />
          <SendCopyCheckbox checked={copy} onChange={setCopy} />
        </>
      }
      blocked={!ready || !messageReady || !!recipients.problem}
      changed={!!changed}
      onClose={onClose}
      onDone={(value) => {
        setResult(value);
        onSent();
      }}
    />
  );
}

/** The files by email, too. */
function EmailPrintFiles({ deliveryId }: { deliveryId: string }) {
  const [state, setState] = useState<{ busy: boolean; sentTo: string; error: string }>({
    busy: false,
    sentTo: '',
    error: '',
  });
  async function send() {
    setState({ busy: true, sentTo: '', error: '' });
    try {
      const result = await save<{ to: string }>(`invoice-deliveries/${deliveryId}/print/email`, {});
      setState({ busy: false, sentTo: result.to, error: '' });
    } catch (failure) {
      setState({
        busy: false,
        sentTo: '',
        error: failure instanceof Error ? failure.message : 'The files could not be emailed.',
      });
    }
  }
  return (
    <div className="delivery-email-files">
      <Button type="button" variant="secondary" busy={state.busy} disabled={!!state.sentTo} onClick={() => void send()}>
        <Mail size={15} />
        {state.sentTo ? 'Emailed to you' : 'Email both files to me'}
      </Button>
      {state.sentTo && (
        <p className="invoicing-help" role="status">
          Queued to {state.sentTo}. {mailWhere()} Runs over 10 MB cannot be emailed; download them instead.
        </p>
      )}
      {state.error && <ErrorMessage message={state.error} />}
    </div>
  );
}

function DeliveryResultDialog({ result, onClose }: { result: DeliveryResult; onClose: () => void }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    summary.current?.focus({ preventScroll: true });
  }, []);
  const suffix = result.deliveryId.slice(-8);
  return (
    <Modal
      title={
        result.method === 'EMAIL'
          ? result.items.length === 1
            ? 'Invoice queued for email'
            : 'Invoices queued for email'
          : 'Print files ready'
      }
      subtitle={`Delivery recorded ${date(result.createdAt)}`}
      onClose={onClose}
      wide
    >
      <div ref={summary} tabIndex={-1} className="success-box" role="status">
        <Check size={18} />
        {result.method === 'EMAIL'
          ? emailResultSummary(result.summary)
          : `${countLabel(result.summary.printed, 'invoice')} recorded as printed.${result.summary.skipped ? ` ${result.summary.skipped} skipped.` : ''}`}
      </div>
      {result.method === 'EMAIL' ? (
        <p className="invoicing-help">Queued emails are delivered by the outbox worker. {mailWhere()}</p>
      ) : (
        <div className="delivery-downloads">
          <EmailPrintFiles deliveryId={result.deliveryId} />
          <PdfFileDownload
            path={result.downloads!.invoices}
            filename={`invoice-delivery-${suffix}-invoices.pdf`}
            label="Download invoices PDF"
          />
          {result.downloads!.labels ? (
            <PdfFileDownload
              path={result.downloads!.labels}
              filename={`invoice-delivery-${suffix}-labels.pdf`}
              label="Download mailing labels"
            />
          ) : (
            <p className="invoicing-help">No client in this run has a billing address, so there are no labels.</p>
          )}
          <p className="invoicing-help">
            Invoice PDFs show each invoice as it is when downloaded; labels use the addresses reviewed for this run.
          </p>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Invoice</th>
              <th scope="col">Client</th>
              <th scope="col">Outcome</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((item) => (
              <tr key={item.invoiceId}>
                <td>
                  <Link href={`/invoices/${item.invoiceId}`}>
                    <strong>#{item.number}</strong>
                  </Link>
                </td>
                <td>{item.clientName}</td>
                <td>
                  {deliveryOutcomeLabel(item.outcome)}
                  {item.reason && <small className="cell-note">{deliveryReason(item.reason)}</small>}
                </td>
                <td>
                  {item.statusBefore === item.statusAfter
                    ? humanize(item.statusAfter)
                    : `${humanize(item.statusBefore)} → ${humanize(item.statusAfter)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}
