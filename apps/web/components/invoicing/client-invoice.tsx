'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ArrowRight, FileText } from 'lucide-react';
import { date, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { ClientInvoiceJob, ClientInvoiceOptions } from '@/lib/batch-invoicing-types';
import {
  clientInvoiceLabels,
  clientInvoiceSelections,
  clientInvoiceWork,
  countLabel,
} from '@/lib/batch-invoicing-presentation';
import { Button, ErrorMessage, Loading, Modal } from '../ui';
import { BatchReviewDialog } from './batch-review';

/**
 * Client-profile "Create an invoice". Lists the client's jobs that require invoicing or need follow-up
 * action, then reuses the combined-draft review. With nothing to choose it opens a blank invoice.
 */
export function ClientInvoiceDialog({
  client,
  onClose,
  onCreated,
}: {
  client: { id: string; name: string };
  onClose: () => void;
  onCreated: () => void;
}) {
  const router = useRouter(),
    blank = `/invoices?new=1&clientId=${encodeURIComponent(client.id)}`;
  const options = useResource<ClientInvoiceOptions>(
    `invoice-batches/client-options?clientId=${encodeURIComponent(client.id)}`,
  );
  const [selected, setSelected] = useState<string[]>([]),
    [error, setError] = useState(''),
    [review, setReview] = useState<ClientInvoiceJob[] | null>(null);
  const data = options.data,
    items = data?.items || [],
    limit = data?.limits.jobs || 25;
  const selectable = items.filter((job) => job.selection);
  useEffect(() => {
    if (data && !options.loading && !options.error && !data.items.length) router.replace(blank);
  }, [data, options.loading, options.error, blank, router]);
  // A reload may drop jobs that were invoiced or changed elsewhere; keep only rows that are still selectable.
  useEffect(() => {
    if (data)
      setSelected((current) => current.filter((id) => data.items.some((job) => job.id === id && job.selection)));
  }, [data]);

  function toggle(job: ClientInvoiceJob, checked: boolean) {
    setError('');
    if (checked && selected.length >= limit) {
      setError(`Select up to ${limit} jobs per invoice review.`);
      return;
    }
    setSelected((current) => (checked ? [...current, job.id] : current.filter((id) => id !== job.id)));
  }
  function toggleAll(checked: boolean) {
    setError('');
    if (!checked) {
      setSelected([]);
      return;
    }
    if (selectable.length > limit) setError(`Selected the first ${limit} jobs; a review supports up to ${limit}.`);
    setSelected(selectable.slice(0, limit).map((job) => job.id));
  }
  function proceed() {
    try {
      clientInvoiceSelections(items, selected, limit);
      setReview(items.filter((job) => selected.includes(job.id)));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Choose jobs to invoice.');
    }
  }

  if (review && data)
    return (
      <BatchReviewDialog
        source={{ mode: 'CLIENT_JOBS', client: data.client, jobs: review }}
        onBack={() => {
          setReview(null);
          void options.reload();
        }}
        onClose={onClose}
        onCreated={onCreated}
      />
    );
  const allChecked = selectable.length > 0 && selectable.slice(0, limit).every((job) => selected.includes(job.id));
  return (
    <Modal
      title="Select jobs to invoice"
      subtitle={`${client.name} · combine jobs into one draft invoice`}
      onClose={onClose}
      wide
    >
      {options.error ? (
        <>
          <ErrorMessage message={options.error} retry={options.reload} />
          <div className="form-footer">
            <Link className="button ghost" href={blank}>
              Create a blank invoice instead
            </Link>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </>
      ) : !data || !items.length ? (
        <Loading />
      ) : (
        <>
          <p className="invoicing-notice">
            <FileText size={18} />
            <span>
              Jobs that require invoicing (a reminder is due) or need action (still active with no upcoming visits and
              no reminder) are listed, and jobs with a late payment-schedule invoice are shown for follow-up. Other
              work, and every payment-schedule installment, is invoiced from its job. Nothing is created until you
              review and confirm.
            </span>
          </p>
          <div className="table-scroll client-invoice-jobs">
            <table>
              <thead>
                <tr>
                  <th scope="col">
                    <input
                      type="checkbox"
                      aria-label="Select all jobs that can be invoiced"
                      disabled={!selectable.length}
                      checked={allChecked}
                      onChange={(event) => toggleAll(event.target.checked)}
                    />
                  </th>
                  <th scope="col">Job</th>
                  <th scope="col">Status</th>
                  <th scope="col">Last visit</th>
                  <th scope="col">Service address</th>
                  <th scope="col">To invoice</th>
                </tr>
              </thead>
              <tbody>
                {items.map((job) => (
                  <tr key={job.id} className={job.selection ? '' : 'unavailable'}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select job ${job.number}`}
                        aria-describedby={job.unavailableReason ? `client-invoice-${job.id}` : undefined}
                        disabled={!job.selection}
                        checked={selected.includes(job.id)}
                        onChange={(event) => toggle(job, event.target.checked)}
                      />
                    </td>
                    <td>
                      <Link href={`/jobs/${job.id}`} target="_blank" rel="noopener noreferrer">
                        <strong>#{job.number}</strong>
                      </Link>
                      <small className="cell-note">{job.title}</small>
                    </td>
                    <td>
                      <div className="client-invoice-labels">
                        {clientInvoiceLabels(job).map((label) => (
                          <span
                            key={label}
                            className={`badge ${label.startsWith('Late') ? 'red' : label === 'Requires invoicing' ? 'amber' : 'gray'}`}
                          >
                            <span />
                            {label}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>{job.lastVisitAt ? date(job.lastVisitAt) : 'No past visits'}</td>
                    <td>
                      {job.serviceAddress ? (
                        <>
                          {job.serviceAddress.name}
                          <small className="cell-note">
                            {job.serviceAddress.address}
                            {job.serviceAddress.city && `, ${job.serviceAddress.city}`}
                          </small>
                        </>
                      ) : (
                        'No service property'
                      )}
                    </td>
                    <td>
                      {job.totalCents !== null && <strong>{money(job.totalCents)}</strong>}
                      <small className="cell-note">{clientInvoiceWork(job)}</small>
                      {job.unavailableReason && (
                        <small id={`client-invoice-${job.id}`} className="cell-note client-invoice-reason">
                          {job.unavailableReason}
                        </small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.truncated && (
            <p className="invoicing-help">
              Only the most recent eligible jobs are listed. Invoice older work from its job page or the invoicing
              queue.
            </p>
          )}
          <p className="invoicing-help">
            Exact amounts, tax groups and recipients are calculated by the server in the next step. Recurring jobs bill
            their unbilled completed visits or due billing periods.
          </p>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Link className="button ghost" href={blank}>
              Create a blank invoice instead
            </Link>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" disabled={!selected.length} onClick={proceed}>
              Continue with {countLabel(selected.length, 'job')}
              <ArrowRight size={15} />
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
