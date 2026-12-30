'use client';

import { useState } from 'react';
import { date, save, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  feedbackDetail,
  feedbackSetup,
  suppressionReasonLabels,
  type EmailDeliverability,
  type Suppression,
} from '@/lib/email-deliverability';
import { Button, Empty, ErrorMessage, Loading, Modal } from './ui';

/**
 * Administrators see the addresses Open Fieldwork no longer emails after a permanent
 * bounce or a spam complaint, allow one again with a reason, and see recent reports from Amazon SES.
 */
export function EmailDeliverabilitySettings({ notify }: { notify: (message: string) => void }) {
  const resource = useResource<EmailDeliverability>('email-deliverability');
  const [lifting, setLifting] = useState<Suppression | null>(null);
  const data = resource.data;
  const active = data?.suppressions.filter((row) => !row.lifted) ?? [],
    lifted = data?.suppressions.filter((row) => row.lifted) ?? [];
  return (
    <section className="card table-card email-deliverability">
      <div className="section-title padded">
        <div>
          <h2>Email delivery problems</h2>
          <p>
            Addresses that bounced permanently or marked an email as spam are no longer emailed, so your sending stays
            in good standing.
          </p>
        </div>
      </div>
      {resource.loading && !data ? (
        <Loading />
      ) : resource.error || !data ? (
        <ErrorMessage message={resource.error || 'Email delivery problems could not load.'} retry={resource.reload} />
      ) : (
        <>
          <p className={`deliverability-note${data.feedback.configured ? ' muted' : ' warning'}`}>
            {feedbackSetup(data.feedback)}
          </p>
          {active.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Address</th>
                    <th scope="col">Why</th>
                    <th scope="col">Reported</th>
                    <th scope="col" className="numeric">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.address}</strong>
                      </td>
                      <td>
                        <span className="badge red">
                          <span />
                          {suppressionReasonLabels[row.reason]}
                        </span>
                        <small className="cell-note">
                          {feedbackDetail(row.reason === 'HARD_BOUNCE' ? 'BOUNCE' : 'COMPLAINT', row.detail)}
                        </small>
                      </td>
                      <td>
                        {date(row.occurredAt)} <span className="muted">{time(row.occurredAt)}</span>
                      </td>
                      <td className="numeric">
                        <Button type="button" variant="secondary" onClick={() => setLifting(row)}>
                          Allow again
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="No blocked addresses"
              text="Every address can be emailed. Addresses appear here after a permanent bounce or a spam complaint."
            />
          )}
          {lifted.length > 0 && (
            <details className="deliverability-more">
              <summary>Allowed again ({lifted.length})</summary>
              <ul>
                {lifted.map((row) => (
                  <li key={row.id}>
                    <strong>{row.address}</strong>{' '}
                    <span className="muted">
                      · {suppressionReasonLabels[row.reason]} {date(row.occurredAt)} · allowed again{' '}
                      {date(row.lifted!.at)}
                      {row.lifted!.by ? ` by ${row.lifted!.by}` : ''}: {row.lifted!.reason}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {data.events.length > 0 && (
            <details className="deliverability-more">
              <summary>Recent reports ({data.events.length})</summary>
              <ul>
                {data.events.map((row) => (
                  <li key={row.id}>
                    {feedbackDetail(row.kind, row.detail)}: {row.recipients.join(', ') || 'no address given'}{' '}
                    <span className="muted">
                      · {date(row.occurredAt)} {time(row.occurredAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {lifting && (
        <LiftDialog
          row={lifting}
          onClose={() => setLifting(null)}
          onLifted={() => {
            setLifting(null);
            notify(`${lifting.address} can be emailed again.`);
            void resource.reload();
          }}
        />
      )}
    </section>
  );
}

function LiftDialog({ row, onClose, onLifted }: { row: Suppression; onClose: () => void; onLifted: () => void }) {
  const [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function lift() {
    const text = reason.trim();
    if (!text) {
      setError('Give a reason, for example "the client fixed their mailbox".');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(`email-deliverability/suppressions/${row.id}/lift`, { reason: text.slice(0, 500) });
      onLifted();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The address could not be allowed again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`Email ${row.address} again?`}
      subtitle={
        row.reason === 'COMPLAINT'
          ? 'This person marked an email as spam. Email them again only if they asked you to.'
          : 'This address bounced permanently. Allow it again only if it has been fixed or confirmed.'
      }
      onClose={onClose}
    >
      <label className="field">
        <span>Reason</span>
        <textarea
          value={reason}
          rows={3}
          maxLength={500}
          onChange={(event) => {
            setReason(event.target.value);
            setError('');
          }}
          placeholder="For example: the client fixed their mailbox"
        />
      </label>
      {error && <ErrorMessage message={error} />}
      <p className="muted email-lift-note">
        Emails that were not sent to it can then be retried from the client’s Communication tab. Another bounce or
        complaint blocks it again.
      </p>
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onClose}>
          Keep blocked
        </Button>
        <Button type="button" busy={busy} onClick={() => void lift()}>
          Allow again
        </Button>
      </div>
    </Modal>
  );
}
