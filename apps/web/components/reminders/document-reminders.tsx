'use client';

import { useState } from 'react';
import { History, Pause, Play, RefreshCw, Send, Settings2, X } from 'lucide-react';
import { humanize, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type {
  DocumentReminders,
  ReminderAttempt,
  ReminderEpisode,
  ReminderKind,
  ReminderOccurrence,
} from '@/lib/reminder-types';
import { currentReminderPlan, reminderDateTime } from '@/lib/reminder-presentation';
import { Button, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, value } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';
import { LocalCaptureNotice, ReminderReasons, ReminderRecipients, ReminderStatus } from './shared';
import { ReminderSettingsDialog } from './settings';
import { mailCapture, mailCaptured, mailFor } from '@/lib/mail-delivery';

type Action =
  | { type: 'pause' | 'retry-original'; episode: ReminderEpisode }
  | { type: 'cancel' | 'send' | 'retry'; occurrence: ReminderOccurrence };

export function DocumentReminderCard({
  kind,
  id,
  refresh,
  notify,
}: {
  kind: ReminderKind;
  id: string;
  refresh: number;
  notify: (message: string) => void;
}) {
  const path = `${kind === 'QUOTE' ? 'quotes' : 'invoices'}/${id}/reminders`;
  const resource = useResource<DocumentReminders>(path, refresh);
  const [action, setAction] = useState<Action | null>(null),
    [rules, setRules] = useState(false),
    [attempt, setAttempt] = useState<ReminderAttempt | null>(null);
  const detail = resource.data;
  const current = currentReminderPlan(detail?.occurrences || [], detail?.episode?.id);
  const earlier = detail?.occurrences.filter((item) => item.episodeId !== detail.episode?.id) || [];
  function saved(message: string) {
    setAction(null);
    void resource.reload();
    notify(message);
  }
  return (
    <section className="card reminder-document">
      <SectionTitle
        title={kind === 'QUOTE' ? 'Quote follow-ups' : 'Payment reminders'}
        description={
          kind === 'QUOTE' ? 'Emails that ask the client about an open quote.' : 'Emails that ask the client to pay.'
        }
        action={
          <div className="reminder-actions">
            <Button type="button" variant="ghost" busy={resource.loading} onClick={resource.reload}>
              <RefreshCw size={14} />
              Refresh
            </Button>
            <Button type="button" variant="secondary" onClick={() => setRules(true)}>
              <Settings2 size={14} />
              Company rules
            </Button>
          </div>
        }
      />
      <LocalCaptureNotice />
      {resource.loading && !detail ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        detail && (
          <>
            {detail.episode && <ReminderReasons reasons={detail.reasons} />}
            {!detail.episode ? (
              <p className="muted">
                {detail.kind === 'INVOICE'
                  ? 'Reminders start once this invoice is emailed.'
                  : detail.legacy
                    ? 'This quote was sent before reminders existed, so it has none.'
                    : 'Reminders start once this quote is sent.'}
              </p>
            ) : (
              <>
                <div className="reminder-episode">
                  <div>
                    <strong>{detail.episode.paused ? 'This send’s reminders are paused' : 'Current send'}</strong>
                    <small>
                      Requested {reminderDateTime(detail.episode.requestedAt, detail.episode.timeZone)} ·{' '}
                      {detail.episode.timeZone}
                    </small>
                  </div>
                  {detail.capabilities.canPause && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={resource.loading}
                      onClick={() => setAction({ type: 'pause', episode: detail.episode! })}
                    >
                      {detail.episode.paused ? <Play size={14} /> : <Pause size={14} />}
                      {detail.episode.paused ? 'Resume reminders' : 'Pause reminders'}
                    </Button>
                  )}
                </div>
                <div className="reminder-original-status">
                  <span>Original message</span>
                  <ReminderStatus state={detail.episode.originalDeliveryStatus} />
                  {detail.capabilities.canRetryOriginal && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={resource.loading}
                      onClick={() => setAction({ type: 'retry-original', episode: detail.episode! })}
                    >
                      <RefreshCw size={14} />
                      Retry original {mailCapture()}
                    </Button>
                  )}
                </div>
                <details className="reminder-recipient-detail">
                  <summary>Who gets the reminders</summary>
                  <div className="reminder-recipient-columns">
                    <section>
                      <h3>Sent to</h3>
                      <ReminderRecipients recipients={detail.episode.originalRecipients} />
                    </section>
                    <section>
                      <h3>Received ({mailCaptured()})</h3>
                      <ReminderRecipients
                        recipients={detail.episode.acceptedRecipients || []}
                        emptyText={
                          detail.episode.acceptedRecipients === null ? 'Not delivered yet.' : 'Nobody received it.'
                        }
                      />
                      {detail.episode.capturedAt && (
                        <p className="reminder-help">
                          Captured {reminderDateTime(detail.episode.capturedAt, detail.episode.timeZone)}
                        </p>
                      )}
                    </section>
                    <section>
                      <h3>Get the next reminder</h3>
                      <ReminderRecipients recipients={detail.eligibleRecipients} emptyText="Nobody at the moment." />
                    </section>
                  </div>
                  <p className="reminder-help">
                    Reminders go only to people who received the first email. Their preferences and addresses are
                    checked again each time. An address added later joins with the next send.
                  </p>
                </details>
              </>
            )}
            {current.length > 0 && (
              <div className="reminder-plan">
                <h3>Planned reminders</h3>
                {current.map((item) => (
                  <OccurrenceRow key={item.id} item={item} disabled={resource.loading} onAction={setAction} />
                ))}
              </div>
            )}
            {detail.episode && !current.length && <p className="muted">No reminders are planned for this send.</p>}
            {!!earlier.length && (
              <details className="reminder-history">
                <summary>Reminders of earlier sends ({earlier.length})</summary>
                {earlier.map((item) => (
                  <OccurrenceRow key={item.id} item={item} disabled={resource.loading} onAction={setAction} />
                ))}
              </details>
            )}
            {detail.attempts.length > 0 && (
              <section className="reminder-attempts">
                <h3>Sent reminders</h3>
                {detail.attempts.map((item) => {
                  const occurrence = detail.occurrences.find((occurrence) => occurrence.id === item.occurrenceId);
                  return (
                    <div className="reminder-attempt" key={item.id}>
                      <div>
                        <strong>{item.subject}</strong>
                        <small>
                          {occurrence ? `Reminder ${occurrence.slot} · ` : ''}
                          {reminderDateTime(
                            item.authorizedAt,
                            occurrence?.timeZone || detail.episode?.timeZone || 'UTC',
                          )}
                        </small>
                        <ReminderStatus state={item.result} />
                      </div>
                      <Button type="button" variant="ghost" onClick={() => setAttempt(item)}>
                        <History size={14} />
                        View message
                      </Button>
                    </div>
                  );
                })}
              </section>
            )}
          </>
        )
      )}
      {rules && (
        <ReminderSettingsDialog
          kind={kind}
          documentId={id}
          onClose={() => setRules(false)}
          onSaved={() => {
            setRules(false);
            saved('Reminder rules saved. Future schedules are being updated.');
          }}
        />
      )}
      {action && <ReminderActionDialog action={action} path={path} onClose={() => setAction(null)} onSaved={saved} />}
      {attempt && (
        <AttemptDialog
          attempt={attempt}
          timeZone={
            detail?.occurrences.find((item) => item.id === attempt.occurrenceId)?.timeZone ||
            detail?.episode?.timeZone ||
            'UTC'
          }
          onClose={() => setAttempt(null)}
        />
      )}
    </section>
  );
}

function OccurrenceRow({
  item,
  disabled,
  onAction,
}: {
  item: ReminderOccurrence;
  disabled: boolean;
  onAction: (action: Action) => void;
}) {
  // A reminder that will not be sent any more needs one line.
  if (['CANCELED', 'CANCELLED', 'SKIPPED'].includes(item.state) && !item.capabilities.canRetry)
    return (
      <article className="reminder-occurrence finished">
        <div className="reminder-heading">
          <div>
            <strong>Reminder {item.slot}</strong>
            <small>{reminderDateTime(item.dueAt, item.timeZone)}</small>
          </div>
          <ReminderStatus state={item.state} />
        </div>
        <ReminderReasons reasons={item.reason ? [item.reason] : []} />
      </article>
    );
  return (
    <article className="reminder-occurrence">
      <div className="reminder-heading">
        <div>
          <strong>Reminder {item.slot}</strong>
          <small>
            {reminderDateTime(item.dueAt, item.timeZone)} · {item.timeZone}
          </small>
        </div>
        <ReminderStatus state={item.state} />
      </div>
      <p className="reminder-planned-subject">Subject: {item.rule.subject}</p>
      <ReminderReasons reasons={[...(item.reason ? [item.reason] : []), ...item.reasons]} />
      {item.deliveredAt && (
        <p className="reminder-help">
          Captured {reminderDateTime(item.deliveredAt, item.timeZone)} · {item.timeZone}
        </p>
      )}
      <div className="reminder-actions">
        {item.capabilities.canSendNow && (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            onClick={() => onAction({ type: 'send', occurrence: item })}
          >
            <Send size={14} />
            Queue now
          </Button>
        )}
        {item.capabilities.canRetry && item.outboxId && (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            onClick={() => onAction({ type: 'retry', occurrence: item })}
          >
            <RefreshCw size={14} />
            Retry {mailCapture()}
          </Button>
        )}
        {item.capabilities.canCancel && (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => onAction({ type: 'cancel', occurrence: item })}
          >
            <X size={14} />
            Cancel this reminder
          </Button>
        )}
      </div>
    </article>
  );
}

function ReminderActionDialog({
  action,
  path,
  onClose,
  onSaved,
}: {
  action: Action;
  path: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [closeNotice, setCloseNotice] = useState(false);
  const keyFor = useRequestKey();
  const resume = action.type === 'pause' && action.episode.paused;
  const title =
    action.type === 'pause'
      ? resume
        ? 'Resume reminders?'
        : 'Pause reminders?'
      : action.type === 'cancel'
        ? `Cancel reminder ${action.occurrence.slot}?`
        : action.type === 'send'
          ? `Queue reminder ${action.occurrence.slot} now?`
          : action.type === 'retry-original'
            ? `Retry original ${mailCapture()}?`
            : `Retry ${mailCapture()}?`;
  const label =
    action.type === 'pause'
      ? resume
        ? 'Resume reminders'
        : 'Pause reminders'
      : action.type === 'cancel'
        ? 'Cancel reminder'
        : action.type === 'send'
          ? `Queue for ${mailCapture()}`
          : `Retry ${mailCapture()}`;
  function close() {
    if (busy) setCloseNotice(true);
    else onClose();
  }
  return (
    <Modal title={title} onClose={close}>
      <p className="reminder-notice">
        {action.type === 'pause'
          ? resume
            ? 'Resume future eligible reminders for this send. Past times, individually cancelled reminders, and previously captured reminders will not be replayed.'
            : `Pause unsent reminders for this send. An attempt already authorized for ${mailCapture()} may still finish.`
          : action.type === 'cancel'
            ? 'Cancel this reminder permanently for this send. Changing company rules or resuming reminders will not restore it. An authorized attempt cannot be recalled.'
            : action.type === 'send'
              ? `Queue this existing reminder now ${mailFor()}. This consumes the same scheduled reminder, so it will not also queue at its planned time. Current recipients and eligibility will be checked again.`
              : action.type === 'retry-original'
                ? `Retry the original message ${mailFor()}. The server rechecks its original recipient identities and current billing and property authorization. Replacement addresses will not be added. An interrupted attempt may already have been captured.`
                : `Ask the server to retry this message ${mailFor()}. Current document status, preferences, and recipient eligibility still apply. An interrupted attempt may already have been captured.`}
      </p>
      {closeNotice && busy && (
        <p className="reminder-help" role="status">
          Please wait for this request to finish.
        </p>
      )}
      <Form
        onCancel={close}
        submitLabel={label}
        onSubmit={async (data) => {
          setBusy(true);
          try {
            if (action.type === 'pause') {
              await save(path, { version: action.episode.version, paused: !action.episode.paused }, 'PATCH');
              onSaved(resume ? 'Future eligible reminders resumed.' : 'Unsent reminders paused.');
            } else if (action.type === 'retry-original') {
              await save(`communications/${action.episode.originalOutboxId}/retry`, {});
              onSaved(`Original message retry queued for ${mailCapture()}.`);
            } else if (action.type === 'cancel') {
              await save(`reminders/${action.occurrence.id}/cancel`, {
                version: action.occurrence.version,
                reason: value(data, 'reason'),
              });
              onSaved('This reminder was cancelled.');
            } else if (action.type === 'send') {
              await save(`reminders/${action.occurrence.id}/send`, {
                version: action.occurrence.version,
                idempotencyKey: keyFor({ id: action.occurrence.id, version: action.occurrence.version }),
              });
              onSaved(`Reminder queued for ${mailCapture()}.`);
            } else if (action.type === 'retry') {
              await save(`communications/${action.occurrence.outboxId}/retry`, {});
              onSaved(`${mailCapture()[0].toUpperCase()}${mailCapture().slice(1)} retry queued.`);
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        {action.type === 'cancel' && (
          <Field label="Reason for cancellation" required>
            <textarea name="reason" rows={3} required maxLength={1000} />
          </Field>
        )}
      </Form>
    </Modal>
  );
}

function AttemptDialog({
  attempt,
  timeZone,
  onClose,
}: {
  attempt: ReminderAttempt;
  timeZone: string;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Reminder message"
      subtitle="The text and the people as they were when it was sent."
      onClose={onClose}
      wide
    >
      <LocalCaptureNotice />
      <ReminderStatus state={attempt.result} />
      <dl className="reminder-attempt-facts">
        <div>
          <dt>Started</dt>
          <dd>
            {reminderDateTime(attempt.authorizedAt, timeZone)} · {timeZone}
          </dd>
        </div>
        <div>
          <dt>Finished</dt>
          <dd>{attempt.finishedAt ? reminderDateTime(attempt.finishedAt, timeZone) : 'Not recorded'}</dd>
        </div>
        <div>
          <dt>Document status then</dt>
          <dd>{humanize(attempt.documentStatus)}</dd>
        </div>
      </dl>
      {attempt.error && <ErrorMessage message={attempt.error} />}
      <h3 className="reminder-subheading">Sent to</h3>
      <ReminderRecipients recipients={attempt.recipients} />
      <div className="reminder-message-snapshot">
        {attempt.body === null ? (
          <p className="muted">The message states amounts, so reading it needs the Show pricing permission.</p>
        ) : (
          <>
            <h3>{attempt.subject}</h3>
            <p className="reminder-message">{attempt.body}</p>
          </>
        )}
      </div>
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}
