'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { date, save, time } from '@/lib/api';
import { communicationErrorText, communicationFeedbackNote, refusedNote } from '@/lib/email-deliverability';
import {
  communicationDate,
  communicationHref,
  communicationTitle,
  type ClientCommunications,
  type Communication,
} from '@/lib/client-communications';
import { reminderReasonLabel, reminderStateLabel } from '@/lib/reminder-presentation';
import { Empty, ErrorMessage, Loading } from './ui';
import { SentEmailDialog } from './sent-email';
import { mailWhere } from '@/lib/mail-delivery';

type Resource = {
  data: ClientCommunications | null;
  loading: boolean;
  error: string;
  reload: () => void | Promise<void>;
};
const when = (item: Communication) => {
  const value = communicationDate(item);
  return `${date(value)} · ${time(value)}`;
};
const tone = (status: string) =>
  ['DELIVERED_LOCAL', 'DELIVERED'].includes(status)
    ? 'green'
    : ['FAILED', 'NEEDS_CONFIGURATION'].includes(status)
      ? 'red'
      : status === 'CANCELED'
        ? 'gray'
        : 'amber';

/** The most recent email captured for the client; the arrow opens the Communication tab. */
export function LastCommunication({ resource, onOpen }: { resource: Resource; onOpen: () => void }) {
  const last = resource.data?.lastSent,
    queued = resource.data?.items.length ?? 0;
  return (
    <div className="last-communication">
      <small>LAST COMMUNICATION</small>
      {resource.error ? (
        <p className="muted">Could not load communications.</p>
      ) : resource.loading && !resource.data ? (
        <p className="muted">Loading…</p>
      ) : last ? (
        <button type="button" onClick={onOpen} aria-label={`Open communication: ${communicationTitle(last)}`}>
          <span>
            <strong>{communicationTitle(last)}</strong>
            <small>{when(last)}</small>
          </span>
          <ChevronRight size={16} />
        </button>
      ) : (
        <p className="muted">
          No emails sent yet
          {queued ? (
            <>
              {' '}
              ·{' '}
              <button type="button" className="text-button" onClick={onOpen}>
                {queued === 1 ? '1 message' : `${queued} messages`} waiting or failed
              </button>
            </>
          ) : null}
        </p>
      )}
    </div>
  );
}

/** Every email queued for the client, newest first. */
export function ClientCommunicationList({ resource, clientId }: { resource: Resource; clientId: string }) {
  const items = resource.data?.items ?? [];
  // The email opened from the list, as it was sent.
  const [viewing, setViewing] = useState<string | null>(null);
  // A failed or held email can be tried again (for example after an address is allowed again).
  const [retrying, setRetrying] = useState<string | null>(null),
    [retryError, setRetryError] = useState('');
  async function retry(id: string) {
    setRetrying(id);
    setRetryError('');
    try {
      await save(`communications/${id}/retry`, {});
    } catch (failure) {
      setRetryError(failure instanceof Error ? failure.message : 'The email could not be retried.');
    } finally {
      // Also after a refusal: an email of a voided invoice, for example, is now cancelled.
      await resource.reload();
      setRetrying(null);
    }
  }
  return (
    <section className="card table-card client-communications">
      <div className="section-title padded">
        <div>
          <h2>Communication</h2>
          <p>Emails queued for this client and their contacts, newest first. {mailWhere()}</p>
        </div>
      </div>
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : items.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Message</th>
                <th scope="col">To</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const href = communicationHref(item);
                return (
                  <tr key={item.id}>
                    <td className="muted nowrap">{when(item)}</td>
                    <td>
                      <div className="record-link">
                        {href ? (
                          <Link href={href}>{communicationTitle(item)}</Link>
                        ) : (
                          <span>{communicationTitle(item)}</span>
                        )}
                        {item.subject && <small>{item.subject}</small>}
                        {item.hasCopy && (
                          <button
                            type="button"
                            className="text-button communication-view"
                            onClick={() => setViewing(item.id)}
                          >
                            View email
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="communication-recipients">
                      {item.recipients.length ? (
                        item.recipients.join(', ')
                      ) : (
                        <span className="muted">Not recorded</span>
                      )}
                    </td>
                    <td>
                      <span className={`badge ${tone(item.status)}`}>
                        <span />
                        {reminderStateLabel(item.status)}
                      </span>
                      {item.error && <small className="cell-note">{communicationErrorText(item.error)}</small>}
                      {item.cancelReason && (
                        <small className="cell-note">{reminderReasonLabel(item.cancelReason)}</small>
                      )}
                      {refusedNote(item.refused) && <small className="cell-note">{refusedNote(item.refused)}</small>}
                      {communicationFeedbackNote(item.feedback) && (
                        <small className="cell-note communication-feedback">
                          {communicationFeedbackNote(item.feedback)}
                        </small>
                      )}
                      {['FAILED', 'NEEDS_CONFIGURATION'].includes(item.status) && (
                        <button
                          type="button"
                          className="text-button communication-retry"
                          disabled={retrying === item.id}
                          onClick={() => void retry(item.id)}
                        >
                          {retrying === item.id ? 'Retrying…' : 'Retry'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {resource.data?.hasMore && <p className="table-footnote">Showing the latest {items.length} messages.</p>}
        </div>
      ) : (
        <Empty
          title="No emails yet"
          text="Quotes, invoices, receipts, statements, reminders and booking messages sent to this client will appear here."
        />
      )}
      {retryError && (
        <div className="padded-error">
          <ErrorMessage message={retryError} />
        </div>
      )}
      {viewing && <SentEmailDialog clientId={clientId} eventId={viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}
