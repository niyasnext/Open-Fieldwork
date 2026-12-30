'use client';

import { useState } from 'react';
import { companyDateKey, save, type Client, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { closeJobCopy, deleteJobCopy, deleteJobLimit, visitsAtClose } from '@/lib/job-status';
import { similarQuoteCopy } from '@/lib/quote-states';
import { ErrorMessage, Field, Form, Loading, Modal, Select, value } from './ui';

/** Refused by the server with the reasons when anything is recorded. */
export function DeleteJobDialog({
  job,
  onClose,
  onDeleted,
}: {
  job: Work;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  return (
    <Modal title="Delete job" onClose={onClose}>
      <p className="confirm-copy">{deleteJobCopy(job)}</p>
      <p className="confirm-copy muted">{deleteJobLimit}</p>
      <Form
        submitLabel="Delete job"
        onCancel={onClose}
        onSubmit={async () => {
          await save(`jobs/${job.id}`, {}, 'DELETE');
          onDeleted(`Job #${job.number} deleted.`);
        }}
      >
        {null}
      </Form>
    </Modal>
  );
}

/** Due visits are completed or cancelled as chosen; later and unscheduled visits are removed. */
export function CloseJobDialog({
  job,
  onClose,
  onClosed,
}: {
  job: Work;
  onClose: () => void;
  onClosed: (message: string) => void;
}) {
  const counts = visitsAtClose(job.visits ?? [], companyDateKey(new Date()), (iso) => companyDateKey(iso));
  const [dueChoice, setDueChoice] = useState<'COMPLETE' | 'CANCEL'>('COMPLETE');
  const incompleteChecklist = job.checklistItems?.filter((item) => item.required && !item.completed).length ?? 0;
  return (
    <Modal title="Close job" onClose={onClose}>
      <p className="confirm-copy">
        {closeJobCopy(counts, dueChoice)}
        {incompleteChecklist
          ? ` ${incompleteChecklist} required task checklist item${incompleteChecklist === 1 ? ' is' : 's are'} incomplete; closing records the exception.`
          : ''}
      </p>
      <Form
        submitLabel="Close job"
        onCancel={onClose}
        onSubmit={async () => {
          await save(`jobs/${job.id}/complete`, {
            ...(counts.due ? { dueVisits: dueChoice } : {}),
            ...(counts.later ? { laterVisits: 'CANCEL' } : {}),
          });
          onClosed('Job closed.');
        }}
      >
        {!!counts.due && (
          <fieldset className="schedule-kind close-choice">
            <legend>Open visits from today or earlier</legend>
            <label className={dueChoice === 'COMPLETE' ? 'selected' : undefined}>
              <input
                type="radio"
                name="dueVisits"
                checked={dueChoice === 'COMPLETE'}
                onChange={() => setDueChoice('COMPLETE')}
              />
              <span>
                <strong>Mark completed</strong>
                <small>The work was done but not marked.</small>
              </span>
            </label>
            <label className={dueChoice === 'CANCEL' ? 'selected' : undefined}>
              <input
                type="radio"
                name="dueVisits"
                checked={dueChoice === 'CANCEL'}
                onChange={() => setDueChoice('CANCEL')}
              />
              <span>
                <strong>Cancel them</strong>
                <small>The work did not happen.</small>
              </span>
            </label>
          </fieldset>
        )}
      </Form>
    </Modal>
  );
}

/**
 * A job (title, items, tax, discount, salesperson and forms) or a quote (items, terms and client view into a new
 * draft), for the same or another client.
 */
export function SimilarDialog({
  kind,
  record: job,
  onClose,
  onCreated,
}: {
  kind: 'jobs' | 'quotes';
  record: Work;
  onClose: () => void;
  onCreated: (created: Work) => void;
}) {
  const clients = useResource<Client[]>('clients?limit=500');
  const [clientId, setClientId] = useState(job.clientId);
  const selected = clients.data?.find((client) => client.id === clientId);
  const noun = kind === 'jobs' ? 'job' : 'quote';
  return (
    <Modal
      title={`Create similar ${noun}`}
      subtitle={
        kind === 'jobs'
          ? 'Copies the title, line items, tax, discount, salesperson and attached checklists. Instructions, visits and invoices are not copied.'
          : similarQuoteCopy
      }
      onClose={onClose}
    >
      {clients.loading ? (
        <Loading />
      ) : clients.error ? (
        <ErrorMessage message={clients.error} retry={clients.reload} />
      ) : (
        <Form
          submitLabel={`Create ${noun}`}
          onCancel={onClose}
          onSubmit={async (data) => {
            const created = await save<Work>(`${kind}/${job.id}/similar`, {
              clientId,
              propertyId: value(data, 'propertyId') || null,
            });
            onCreated(created);
          }}
        >
          <Field label="Client" required>
            <Select value={clientId} onChange={(event) => setClientId(event.target.value)}>
              {clients.data?.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Service property">
            <Select
              name="propertyId"
              key={clientId}
              defaultValue={clientId === job.clientId ? job.propertyId || '' : ''}
            >
              <option value="">No property selected</option>
              {selected?.properties?.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name || property.address}
                </option>
              ))}
            </Select>
          </Field>
        </Form>
      )}
    </Modal>
  );
}
