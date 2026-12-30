'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, RefreshCw } from 'lucide-react';
import { date, localInputToIso, money, save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { InvoicingPreview, InvoicingReminder } from '@/lib/invoicing-types';
import { invoicingCreatePath, invoicingRefs } from '@/lib/invoicing-presentation';
import { Button, ErrorMessage, Field, Loading, Modal, Select } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';
import { InternalInvoicingNotice, InvoicingReasons } from './shared';

export function InvoicingPreviewDialog({
  reminders,
  onClose,
  notify,
}: {
  reminders: InvoicingReminder[];
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const refs = invoicingRefs(reminders),
    jobId = reminders[0].jobId;
  const job = useResource<Work>(`jobs/${jobId}`);
  const [mode, setMode] = useState<'default' | 'visits'>('default'),
    [visitIds, setVisitIds] = useState<string[]>([]),
    [dueDate, setDueDate] = useState('');
  const request = JSON.stringify({ reminders: refs, ...(mode === 'visits' ? { visitIds: [...visitIds].sort() } : {}) });
  const [preview, setPreview] = useState<{ key: string; value: InvoicingPreview } | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [revision, setRevision] = useState(0),
    [closeNotice, setCloseNotice] = useState(false);
  const generation = useRef(0),
    keyFor = useRequestKey(),
    router = useRouter();
  const current = preview?.key === request ? preview.value : null;
  const availableVisits = preview?.value.visits || [];
  useEffect(() => {
    const currentGeneration = ++generation.current;
    setLoading(true);
    setError('');
    void save<InvoicingPreview>('invoicing-reminders/preview-invoice', JSON.parse(request))
      .then((value) => {
        if (generation.current === currentGeneration) setPreview({ key: request, value });
      })
      .catch((error) => {
        if (generation.current === currentGeneration)
          setError(error instanceof Error ? error.message : 'Unable to preview the invoice.');
      })
      .finally(() => {
        if (generation.current === currentGeneration) setLoading(false);
      });
    return () => {
      generation.current += 1;
    };
  }, [request, revision]);
  async function create() {
    if (!current?.eligible || !current.createRequest || !current.previewToken) return;
    setSaving(true);
    setError('');
    try {
      const body = {
        ...current.createRequest.body,
        reminders: refs,
        previewToken: current.previewToken,
        ...(dueDate ? { dueAt: localInputToIso(`${dueDate}T12:00:00`) } : {}),
      };
      const invoice = await save<Work>(invoicingCreatePath(current.createRequest.path, jobId), {
        ...body,
        idempotencyKey: keyFor({ jobId, body }),
      });
      onClose();
      notify('Draft invoice created. Covered reminders were updated.');
      router.push(`/invoices/${invoice.id}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to create the draft invoice.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      title="Review draft invoice"
      subtitle={`Job #${reminders[0].jobNumber} · ${reminders.length} selected reminder${reminders.length === 1 ? '' : 's'}`}
      onClose={() => (saving ? setCloseNotice(true) : onClose())}
      wide
    >
      <InternalInvoicingNotice />
      {job.error && <ErrorMessage message={job.error} retry={job.reload} />}
      {job.data?.billingBasis === 'PER_VISIT' && (
        <Field label="Work to include">
          <Select
            disabled={saving || loading}
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as 'default' | 'visits');
              if (event.target.value === 'visits')
                setVisitIds(
                  availableVisits
                    .filter((visit) => visit.status === 'COMPLETED' && !visit.reserved)
                    .map((visit) => visit.id),
                );
            }}
          >
            <option value="default">All eligible work covered by the reminders</option>
            <option value="visits">Choose completed visits for a partial invoice</option>
          </Select>
        </Field>
      )}
      {mode === 'visits' && (
        <fieldset className="invoicing-visit-choices" disabled={saving}>
          <legend>Completed visits to bill</legend>
          {availableVisits.map((visit) => (
            <label key={visit.id}>
              <input
                type="checkbox"
                checked={visitIds.includes(visit.id)}
                disabled={visit.reserved || visit.status !== 'COMPLETED'}
                onChange={(event) =>
                  setVisitIds((current) =>
                    event.target.checked ? [...current, visit.id] : current.filter((id) => id !== visit.id),
                  )
                }
              />
              <span>
                {date(visit.startAt)}
                <small>
                  {visit.reserved
                    ? 'Already reserved by an invoice'
                    : visit.status === 'COMPLETED'
                      ? 'Completed'
                      : 'Not completed'}
                </small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {loading ? (
        <Loading />
      ) : (
        current && (
          <>
            <InvoicingReasons reasons={current.reasons} />
            {current.lineItems.length > 0 && (
              <div className="table-scroll invoicing-preview-table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col" className="numeric">
                        Quantity
                      </th>
                      <th scope="col" className="numeric">
                        Amount
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.lineItems.map((line, index) => (
                      <tr key={index}>
                        <td>
                          {line.name}
                          {line.taxable === false && <small className="cell-note">Tax exempt</small>}
                        </td>
                        <td className="numeric">{Number(line.quantity)}</td>
                        <td className="numeric">{money(line.totalCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {current.totals && (
              <dl className="invoicing-totals">
                <div>
                  <dt>Subtotal</dt>
                  <dd>{money(current.totals.subtotalCents)}</dd>
                </div>
                <div>
                  <dt>Discount</dt>
                  <dd>{money(current.totals.discountCents)}</dd>
                </div>
                <div>
                  <dt>Tax ({current.totals.taxBps / 100}%)</dt>
                  <dd>{money(current.totals.taxCents)}</dd>
                </div>
                <div>
                  <dt>Draft total</dt>
                  <dd>{money(current.totals.totalCents)}</dd>
                </div>
              </dl>
            )}
            <section className="invoicing-resolutions">
              <h3>What happens to the selected reminders</h3>
              {current.resolutions.map((result) => {
                const reminder = reminders.find((item) => item.id === result.id);
                return (
                  <div key={result.id}>
                    <strong>{reminder?.dueDate || 'Selected reminder'}</strong>
                    <span className={`badge ${result.willResolve ? 'green' : 'amber'}`}>
                      {result.willResolve ? 'Resolved by this draft' : 'Stays open'}
                    </span>
                    {result.reason && <InvoicingReasons reasons={[result.reason]} />}
                  </div>
                );
              })}
              <p className="invoicing-help">
                Incomplete or uncovered work stays open. Creating a draft reserves its work; issuing it is a separate
                action.
              </p>
            </section>
          </>
        )
      )}
      {error && <ErrorMessage message={error} />}
      <Field label="Invoice payment due date (optional)">
        <input
          type="date"
          min="1900-01-01"
          max="2200-12-31"
          value={dueDate}
          disabled={saving}
          onChange={(event) => setDueDate(event.target.value)}
        />
      </Field>
      {closeNotice && saving && (
        <p className="invoicing-help" role="status">
          Please wait for draft creation to finish.
        </p>
      )}
      <p className="invoicing-help">
        If work or prices changed, refresh the preview before trying again. If a reminder was edited or resolved, close
        this preview and select it again from the refreshed queue. An existing successful request will not create a
        second invoice.
      </p>
      <div className="form-footer">
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={saving}
          busy={loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCw size={14} />
          Refresh preview
        </Button>
        <Button
          type="button"
          disabled={loading || !current?.eligible || !current.createRequest || !current.previewToken}
          busy={saving}
          onClick={create}
        >
          <Eye size={14} />
          Create draft invoice
        </Button>
      </div>
    </Modal>
  );
}
