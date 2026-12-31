'use client';
import { useState } from 'react';
import { companyDateKey, date, save, type Visit } from '@/lib/api';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import type { InvoicingOptions, InvoicingSettings } from '@/lib/invoicing-types';
import { ErrorMessage, Field, Form, Loading, Modal, SearchField, Select, value } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';
import { InternalInvoicingNotice } from './shared';

export function ManualInvoicingDialog({
  initialJobId,
  onClose,
  onSaved,
}: {
  initialJobId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [jobId, setJobId] = useState(initialJobId || ''),
    [search, setSearch] = useState('');
  const [coverageChoice, setCoverage] = useState<'JOB' | 'VISIT' | 'PERIOD'>('JOB');
  const debounced = useDebouncedValue(search),
    keyFor = useRequestKey();
  const options = useResource<InvoicingOptions>(
    `invoicing-options?${new URLSearchParams({ ...(jobId ? { jobId } : {}), ...(debounced ? { search: debounced } : {}) })}`,
  );
  const settings = useResource<InvoicingSettings>('invoicing-settings');
  const job = options.data?.jobs.find((item) => item.id === jobId);
  const coverage =
    job?.recurring && job.billingBasis === 'FIXED_PERIOD' ? 'PERIOD' : !job?.recurring ? 'JOB' : coverageChoice;
  const billing = useResource<{ completedUnbilledVisits: Visit[] }>(
    job?.recurring && job.billingBasis === 'PER_VISIT' ? `jobs/${jobId}/billing` : null,
  );
  return (
    <Modal
      title="Add internal invoicing reminder"
      subtitle="Reminds your team to prepare an invoice for work you choose."
      onClose={onClose}
    >
      <InternalInvoicingNotice />
      {settings.loading ? (
        <Loading />
      ) : settings.error ? (
        <ErrorMessage message={settings.error} retry={settings.reload} />
      ) : (
        <Form
          onCancel={onClose}
          submitLabel="Add reminder"
          onSubmit={async (data) => {
            if (!job || options.loading) throw new Error('Choose a job after the options load.');
            const body = {
              jobId,
              dueDate: value(data, 'dueDate'),
              coverage,
              ...(coverage === 'VISIT'
                ? { visitId: value(data, 'visitId') }
                : coverage === 'PERIOD'
                  ? {
                      coverageStartDate: value(data, 'coverageStartDate'),
                      coverageEndDate: value(data, 'coverageEndDate'),
                    }
                  : {}),
              assigneeId: value(data, 'assigneeId') || null,
              note: value(data, 'note') || undefined,
            };
            await save('invoicing-reminders', { ...body, idempotencyKey: keyFor(body) });
            onSaved();
          }}
        >
          {!initialJobId && (
            <SearchField
              value={search}
              onChange={(value) => {
                setSearch(value);
                setJobId('');
                setCoverage('JOB');
              }}
              placeholder="Find a job by title, number or client…"
            />
          )}
          {options.error && <ErrorMessage message={options.error} retry={options.reload} />}
          <Field label="Job" required>
            <Select
              required
              value={jobId}
              disabled={!!initialJobId || options.loading}
              onChange={(event) => {
                setJobId(event.target.value);
                setCoverage('JOB');
              }}
            >
              <option value="">{options.loading ? 'Loading jobs…' : 'Choose a job'}</option>
              {options.data?.jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  #{job.number} · {job.title} · {job.clientName}
                </option>
              ))}
            </Select>
          </Field>
          {options.data?.hasMore && (
            <p className="invoicing-help">Showing up to 50 matching jobs. Narrow the search to find another job.</p>
          )}
          {job?.recurring && job.billingBasis === 'MANUAL' && (
            <p className="invoicing-notice warning">
              Set up this job’s recurring billing method before adding a reminder with billable coverage.
            </p>
          )}
          <Field
            label="Remind staff on"
            required
            hint="A company-local date. A past date creates overdue work explicitly."
          >
            <input
              name="dueDate"
              type="date"
              required
              min="1900-01-01"
              max="2200-12-31"
              defaultValue={companyDateKey(new Date())}
            />
          </Field>
          <Field label="Service coverage">
            <Select
              value={coverage}
              disabled={!job?.recurring || job.billingBasis === 'FIXED_PERIOD'}
              onChange={(event) => setCoverage(event.target.value as typeof coverageChoice)}
            >
              <option value="JOB">Remaining job work</option>
              {job?.recurring && job.billingBasis === 'PER_VISIT' && (
                <option value="VISIT">One completed, unbilled visit</option>
              )}
              {job?.recurring && <option value="PERIOD">Explicit service period</option>}
            </Select>
          </Field>
          {coverage === 'VISIT' && (
            <>
              {billing.error && <ErrorMessage message={billing.error} retry={billing.reload} />}
              <Field label="Completed visit" required>
                <Select name="visitId" required disabled={billing.loading}>
                  <option value="">Choose a completed visit</option>
                  {billing.data?.completedUnbilledVisits.map((visit) => (
                    <option key={visit.id} value={visit.id}>
                      {date(visit.startAt)} · {visit.id.slice(0, 8)}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}
          {coverage === 'PERIOD' && (
            <div className="form-row">
              <Field label="Service starts (inclusive)" required>
                <input name="coverageStartDate" type="date" required min="1900-01-01" max="2200-12-31" />
              </Field>
              <Field label="Service ends (exclusive)" required>
                <input name="coverageEndDate" type="date" required min="1900-01-01" max="2200-12-31" />
              </Field>
            </div>
          )}
          <Field label="Assigned staff">
            <Select name="assigneeId" defaultValue={settings.data?.defaultAssignee?.id || ''}>
              <option value="">Unassigned</option>
              {settings.data?.staff.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Staff note">
            <textarea name="note" maxLength={2000} rows={3} />
          </Field>
          <p className="invoicing-help">
            The server checks existing invoices, overlapping periods, and available visits. Coverage is fixed after
            creation; later rescheduling changes only the staff reminder date.
          </p>
        </Form>
      )}
    </Modal>
  );
}

export function InvoicingSettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const resource = useResource<InvoicingSettings>('invoicing-settings');
  return (
    <Modal
      title="Default invoicing assignee"
      subtitle="Assign new internal invoicing reminders to an office team member."
      onClose={onClose}
    >
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        resource.data && (
          <Form
            onCancel={onClose}
            submitLabel="Save default assignee"
            onSubmit={async (data) => {
              if (!resource.data?.capabilities.canEdit)
                throw new Error('Only an administrator can change the default assignee.');
              const defaultAssigneeId = value(data, 'assigneeId') || null;
              if (defaultAssigneeId && !resource.data.staff.some((person) => person.id === defaultAssigneeId))
                throw new Error(
                  'Choose an active office team member or Unassigned. The previous default is no longer eligible.',
                );
              await save('invoicing-settings', { version: resource.data.version, defaultAssigneeId }, 'PATCH');
              onSaved();
            }}
          >
            <Field label="Default staff member">
              <Select
                name="assigneeId"
                disabled={!resource.data.capabilities.canEdit}
                defaultValue={resource.data.defaultAssignee?.id || ''}
              >
                <option value="">Unassigned</option>
                {resource.data.defaultAssignee &&
                  !resource.data.staff.some((person) => person.id === resource.data!.defaultAssignee!.id) && (
                    <option value={resource.data.defaultAssignee.id}>
                      {resource.data.defaultAssignee.name} (no longer eligible)
                    </option>
                  )}
                {resource.data.staff.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="invoicing-help">
              Changes apply to new reminders only. If the default staff member later becomes inactive or moves to a
              field role, new reminders are unassigned.
            </p>
          </Form>
        )
      )}
    </Modal>
  );
}
