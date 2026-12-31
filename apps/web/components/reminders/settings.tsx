'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Eye, Pencil, RefreshCw } from 'lucide-react';
import { save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type {
  ReminderKind,
  ReminderPreview,
  ReminderRules,
  ReminderSettings,
  QuoteReminderRule,
  InvoiceReminderRule,
} from '@/lib/reminder-types';
import { reminderDateTime, reminderPreviewKey } from '@/lib/reminder-presentation';
import { Button, Empty, ErrorMessage, Field, Loading, Modal, SectionTitle, Select } from '../ui';
import { LocalCaptureNotice, ReminderReasons, ReminderRecipients } from './shared';
import { getMailDelivery } from '@/lib/mail-delivery';

const titleFor = (kind: ReminderKind) => (kind === 'QUOTE' ? 'Quote follow-ups' : 'Invoice payment reminders');

export function ReminderSettingsPanel({ refresh, notify }: { refresh: number; notify: (message: string) => void }) {
  const resource = useResource<ReminderSettings>('reminder-settings', refresh);
  const [editing, setEditing] = useState<ReminderKind | null>(null);
  return (
    <section className="card reminder-settings-panel">
      <SectionTitle
        title="Follow-ups & payment reminders"
        description="Two configurable reminders for each quote send or invoice issue."
        action={
          <Button type="button" variant="ghost" busy={resource.loading} onClick={resource.reload}>
            <RefreshCw size={15} />
            Refresh
          </Button>
        }
      />
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        resource.data && (
          <>
            <LocalCaptureNotice
              disabled={resource.data.adapter === 'DISABLED'}
              relay={resource.data.adapter === 'SMTP_RELAY'}
            />
            {resource.data.reconciliation.pending && (
              <p className="reminder-notice warning" role="status">
                The server is updating future schedules for the latest rules. Refresh to check progress.
              </p>
            )}
            <div className="reminder-settings-grid">
              {(['QUOTE', 'INVOICE'] as const).map((kind) => (
                <section className="reminder-settings-kind" key={kind}>
                  <div className="reminder-heading">
                    <h3>{titleFor(kind)}</h3>
                    <Button type="button" variant="secondary" onClick={() => setEditing(kind)}>
                      {resource.data?.capabilities.canEdit ? <Pencil size={14} /> : <Eye size={14} />}
                      {resource.data?.capabilities.canEdit ? 'Edit rules' : 'View rules'}
                    </Button>
                  </div>
                  <p className="reminder-help">
                    {kind === 'QUOTE'
                      ? 'After the original send date, at its local clock time. Quotes must still be awaiting a response.'
                      : 'After the invoice’s due date, at the configured local time. An outstanding balance is required.'}
                  </p>
                  {(kind === 'QUOTE' ? resource.data!.quoteRules : resource.data!.invoiceRules).map((rule) => (
                    <div className="reminder-rule-summary" key={rule.slot}>
                      <span className="reminder-step">{rule.slot}</span>
                      <div>
                        <strong>
                          {rule.daysAfter === 0
                            ? kind === 'QUOTE'
                              ? 'On the send date'
                              : 'On the due date'
                            : `${rule.daysAfter} days after ${kind === 'QUOTE' ? 'sending' : 'the due date'}`}
                          {'localTime' in rule ? ` at ${rule.localTime}` : ''}
                        </strong>
                        <small>{rule.subject}</small>
                      </div>
                      <span className={`badge ${rule.enabled ? 'green' : 'gray'}`}>
                        {rule.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                  ))}
                </section>
              ))}
            </div>
            <p className="reminder-help">
              Time zone: {resource.data.timeZone}. Changes apply to future unsent reminders. Past times are not caught
              up when enabling or changing a rule.
            </p>
          </>
        )
      )}
      {editing && (
        <ReminderSettingsDialog
          kind={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void resource.reload();
            notify('Reminder rules saved. Future schedules are being updated.');
          }}
        />
      )}
    </section>
  );
}

export function ReminderSettingsDialog({
  kind,
  documentId,
  onClose,
  onSaved,
}: {
  kind: ReminderKind;
  documentId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const resource = useResource<ReminderSettings>('reminder-settings');
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [discard, setDiscard] = useState(false),
    [closeNotice, setCloseNotice] = useState(false);
  function close() {
    if (busy) setCloseNotice(true);
    else if (dirty) setDiscard(true);
    else onClose();
  }
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return (
    <Modal
      title={titleFor(kind)}
      subtitle={`Company rules · plain text messages${getMailDelivery() === 'LOCAL_MAILPIT' ? ' · local capture only' : ''}`}
      onClose={close}
      wide
    >
      {closeNotice && busy && (
        <p className="reminder-notice" role="status">
          Please wait for the save to finish.
        </p>
      )}
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        resource.data && (
          <RulesEditor
            initial={resource.data}
            kind={kind}
            documentId={documentId}
            onDirty={setDirty}
            onBusy={setBusy}
            onClose={close}
            onSaved={onSaved}
          />
        )
      )}
      {discard && (
        <Modal
          title="Discard reminder changes?"
          subtitle="The saved company rules will remain unchanged."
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

function RulesEditor({
  initial,
  kind,
  documentId,
  onDirty,
  onBusy,
  onClose,
  onSaved,
}: {
  initial: ReminderSettings;
  kind: ReminderKind;
  documentId?: string;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rules, setRules] = useState<ReminderRules>({
    quoteRules: initial.quoteRules,
    invoiceRules: initial.invoiceRules,
  });
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const dirty =
    JSON.stringify(rules) !== JSON.stringify({ quoteRules: initial.quoteRules, invoiceRules: initial.invoiceRules });
  const editable = initial.capabilities.canEdit;
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => {
    onBusy(busy);
  }, [busy, onBusy]);
  function update(slot: number, patch: Partial<InvoiceReminderRule>) {
    setRules((current) =>
      kind === 'QUOTE'
        ? {
            ...current,
            quoteRules: current.quoteRules.map((rule) => (rule.slot === slot ? { ...rule, ...patch } : rule)),
          }
        : {
            ...current,
            invoiceRules: current.invoiceRules.map((rule) => (rule.slot === slot ? { ...rule, ...patch } : rule)),
          },
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await save('reminder-settings', { version: initial.version, ...rules }, 'PATCH');
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to save reminder rules.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <LocalCaptureNotice disabled={initial.adapter === 'DISABLED'} relay={initial.adapter === 'SMTP_RELAY'} />
      <p className="reminder-help">
        {editable
          ? 'Changes affect the company’s future unsent reminders. A past time is skipped when rules change; a captured or individually cancelled reminder never repeats.'
          : 'These company rules are read only for your account. An administrator can change them.'}{' '}
        All times use {initial.timeZone}.
      </p>
      {dirty && (
        <p className="reminder-unsaved" role="status">
          Unsaved rule changes
        </p>
      )}
      <form ref={form} onSubmit={submit}>
        <fieldset className="form-fields" disabled={!editable || busy}>
          {(kind === 'QUOTE' ? rules.quoteRules : rules.invoiceRules).map((rule) => (
            <RuleFields key={rule.slot} rule={rule} kind={kind} onChange={(patch) => update(rule.slot, patch)} />
          ))}
        </fieldset>
        <div className="reminder-tokens">
          <strong>Available text variables</strong>
          <p>Copy a variable into the subject or message. Only these variables are supported.</p>
          <div>
            {(initial.tokensByKind?.[kind] ?? initial.tokens).map((token) => (
              <code key={token}>{token.startsWith('{{') ? token : `{{${token}}}`}</code>
            ))}
          </div>
        </div>
        {error && <ErrorMessage message={error} />}
        <div className="form-footer">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {editable ? 'Cancel' : 'Close'}
          </Button>
          {editable && (
            <Button type="submit" busy={busy} disabled={!dirty}>
              Save reminder rules
            </Button>
          )}
        </div>
      </form>
      <RulePreview
        rules={rules}
        kind={kind}
        fixedDocumentId={documentId}
        disabled={busy}
        validate={() => form.current?.reportValidity() ?? false}
      />
    </>
  );
}

function RuleFields({
  rule,
  kind,
  onChange,
}: {
  rule: QuoteReminderRule | InvoiceReminderRule;
  kind: ReminderKind;
  onChange: (patch: Partial<InvoiceReminderRule>) => void;
}) {
  return (
    <fieldset className="reminder-rule-editor">
      <legend>
        {kind === 'QUOTE' ? 'Follow-up' : 'Payment reminder'} {rule.slot}
      </legend>
      <label className="inline-checkbox">
        <input
          type="checkbox"
          checked={rule.enabled}
          onChange={(event) => onChange({ enabled: event.target.checked })}
        />
        Enable {kind === 'QUOTE' ? 'follow-up' : 'reminder'} {rule.slot}
      </label>
      <div className="form-row">
        <Field
          label={`Reminder ${rule.slot}: days after ${kind === 'QUOTE' ? 'sending' : 'due date'}`}
          required
          hint="0–90 days. Enabled reminders must use different days."
        >
          <input
            type="number"
            min={0}
            max={90}
            step={1}
            required
            value={Number.isNaN(rule.daysAfter) ? '' : rule.daysAfter}
            onChange={(event) => onChange({ daysAfter: event.target.valueAsNumber })}
          />
        </Field>
        {'localTime' in rule ? (
          <Field label={`Reminder ${rule.slot}: local time`} required>
            <input
              type="time"
              required
              value={rule.localTime}
              onChange={(event) => onChange({ localTime: event.target.value })}
            />
          </Field>
        ) : (
          <p className="reminder-help reminder-time-note">Uses the original requested send’s local hour and minute.</p>
        )}
      </div>
      <Field label={`Reminder ${rule.slot}: subject`} required>
        <input
          required
          maxLength={200}
          value={rule.subject}
          onChange={(event) => onChange({ subject: event.target.value })}
        />
      </Field>
      <Field label={`Reminder ${rule.slot}: message`} required>
        <textarea
          required
          maxLength={5000}
          rows={5}
          value={rule.body}
          onChange={(event) => onChange({ body: event.target.value })}
        />
      </Field>
    </fieldset>
  );
}

function RulePreview({
  rules,
  kind,
  fixedDocumentId,
  disabled,
  validate,
}: {
  rules: ReminderRules;
  kind: ReminderKind;
  fixedDocumentId?: string;
  disabled: boolean;
  validate: () => boolean;
}) {
  const documents = useResource<Work[]>(fixedDocumentId ? null : kind === 'QUOTE' ? 'quotes' : 'invoices');
  const [documentId, setDocumentId] = useState(fixedDocumentId || '');
  const [result, setResult] = useState<{ key: string; data: ReminderPreview } | null>(null),
    [error, setError] = useState<{ key: string; message: string } | null>(null),
    [busy, setBusy] = useState(false);
  const key = reminderPreviewKey(rules, kind, documentId);
  const preview = result?.key === key ? result.data : null;
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  async function load() {
    if (!validate()) return;
    setError(null);
    if (!documentId) {
      setError({ key, message: 'Choose a document to preview.' });
      return;
    }
    const current = ++generation.current;
    setBusy(true);
    setResult(null);
    try {
      const data = await save<ReminderPreview>('reminder-settings/preview', { ...rules, kind, documentId });
      if (generation.current === current) setResult({ key, data });
    } catch (error) {
      if (generation.current === current)
        setError({ key, message: error instanceof Error ? error.message : 'Unable to preview this reminder.' });
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }
  return (
    <section className="reminder-preview">
      <h3>Preview with a document</h3>
      <p className="reminder-help">
        The server fills variables and checks the current schedule and recipients. Previewing saves no rules and queues
        no message.
      </p>
      {!fixedDocumentId && (
        <>
          {documents.error ? (
            <ErrorMessage message={documents.error} retry={documents.reload} />
          ) : (
            <Field label={kind === 'QUOTE' ? 'Quote to preview' : 'Invoice to preview'}>
              <Select
                disabled={documents.loading || disabled || busy}
                value={documentId}
                onChange={(event) => {
                  setDocumentId(event.target.value);
                  setError(null);
                }}
              >
                <option value="">{documents.loading ? 'Loading documents…' : 'Choose a document'}</option>
                {documents.data?.map((document) => (
                  <option key={document.id} value={document.id}>
                    #{document.number} · {document.client?.name || document.title} · {document.title}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <p className="reminder-help">
            Shows the server’s recent document list. Open an older document and choose “Company rules” to preview it
            directly.
          </p>
        </>
      )}
      <Button type="button" variant="secondary" busy={busy} disabled={disabled || !documentId} onClick={load}>
        <Eye size={15} />
        Preview reminders
      </Button>
      {error?.key === key && <ErrorMessage message={error.message} />}
      {result && !preview && (
        <p className="reminder-help" role="status">
          The rules or document changed. Preview again to see the current candidate.
        </p>
      )}
      {preview && (
        <div className="reminder-preview-result" aria-live="polite">
          {preview.legacy && (
            <p className="reminder-notice warning">
              No original send record exists for this document. A message preview does not establish a reminder
              schedule.
            </p>
          )}
          {preview.subjectPreview.map((item) => (
            <section key={item.slot}>
              <div className="reminder-heading">
                <h4>Reminder {item.slot}</h4>
                <span>
                  {reminderDateTime(item.dueAt, preview.timeZone)} · {preview.timeZone}
                </span>
              </div>
              <ReminderReasons reasons={item.reasons} />
              <strong>{item.subject}</strong>
              <p className="reminder-message">{item.body}</p>
            </section>
          ))}
          <h4>Currently eligible original recipients</h4>
          <ReminderRecipients
            recipients={preview.recipients}
            emptyText="No original recipients currently qualify. This preview will not send a message."
          />
          <p className="reminder-help">Recipients and document eligibility are checked again before every attempt.</p>
        </div>
      )}
      {!documents.loading && !fixedDocumentId && !documents.error && documents.data?.length === 0 && (
        <Empty title="No documents to preview" text="Create a quote or invoice, then preview its reminder here." />
      )}
    </section>
  );
}
