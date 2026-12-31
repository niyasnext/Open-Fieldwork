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
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, value } from '../ui';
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
        description={`Schedule, recipient preferences, and ${mailCapture()} history.`}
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
            <ReminderReasons reasons={detail.reasons} />
            {!detail.episode ? (
              <div className="reminder-notice warning">
                There is no recorded original send for this document.{' '}
                {detail.kind === 'INVOICE'
                  ? 'Payment reminders start once this invoice is emailed, on its own or in a delivery run; recipients and schedules are never invented.'
                  : detail.legacy
                    ? 'Existing records are not assigned invented recipients or a reminder schedule.'
                    : 'Sending the quote creates the original send record.'}
              </div>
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
                  <summary>Requested, captured, and currently eligible recipients</summary>
                  <div className="reminder-recipient-columns">
                    <section>
                      <h3>Requested original recipients</h3>
                      <ReminderRecipients recipients={detail.episode.originalRecipients} />
                    </section>
                    <section>
                      <h3>Original recipients {mailCaptured()}</h3>
                      <ReminderRecipients
                        recipients={detail.episode.acceptedRecipients || []}
                        emptyText={
                          detail.episode.acceptedRecipients === null
                            ? 'No locally accepted recipient record yet.'
                            : 'No recipients were captured.'
                        }
                      />
                      {detail.episode.capturedAt && (
                        <p className="reminder-help">
                          Captured {reminderDateTime(detail.episode.capturedAt, detail.episode.timeZone)}
                        </p>
                      )}
                    </section>
                    <section>
                      <h3>Currently eligible captured recipients</h3>
                      <ReminderRecipients
                        recipients={detail.eligibleRecipients}
                        emptyText="No captured original recipients currently qualify."
                      />
                    </section>
                  </div>
                  <p className="reminder-help">
                    Only recipients accepted during the original {mailCapture()} can receive its follow-ups.
                    Preferences, address changes, billing contact status, and property membership are checked again
                    before each attempt. Adding an address does not add it to an existing send.
                  </p>
                </details>
              </>
            )}
            <div className="reminder-plan">
              <h3>Current reminder plan</h3>
              {current.length ? (
                current.map((item) => (
                  <OccurrenceRow key={item.id} item={item} disabled={resource.loading} onAction={setAction} />
                ))
              ) : (
                <Empty
                  title="No reminders scheduled"
                  text="Check the company rules and the original send status above. No message has been inferred or queued by this view."
                />
              )}
            </div>
            {!!earlier.length && (
              <details className="reminder-history">
                <summary>Earlier send schedules ({earlier.length})</summary>
                {earlier.map((item) => (
                  <OccurrenceRow key={item.id} item={item} disabled={resource.loading} onAction={setAction} />
                ))}
              </details>
            )}
            <section className="reminder-attempts">
              <h3>Authorized message attempts</h3>
              <p className="reminder-help">
                A planned reminder is not a sent message. This history contains the text and recipients recorded when
                each attempt was authorized.
              </p>
              {detail.attempts.length ? (
                detail.attempts.map((item) => {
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
                        View attempt
                      </Button>
                    </div>
                  );
                })
              ) : (
                <p className="reminder-help">No reminder attempt has been authorized.</p>
              )}
            </section>
            <p className="reminder-help">
              Refresh to check progress. An already authorized message cannot be recalled.{' '}
              {`${mailCapture()[0].toUpperCase()}${mailCapture().slice(1)}`} can repeat after an interrupted delivery;
              delivery is not guaranteed to be exactly once.
            </p>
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
      <p className="reminder-planned-subject">Planned subject: {item.rule.subject}</p>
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
      title="Reminder attempt"
      subtitle="Immutable text and recipients recorded at authorization."
      onClose={onClose}
      wide
    >
      <LocalCaptureNotice />
      <ReminderStatus state={attempt.result} />
      <dl className="reminder-attempt-facts">
        <div>
          <dt>Authorized</dt>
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
      <h3 className="reminder-subheading">Recipients at authorization</h3>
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
