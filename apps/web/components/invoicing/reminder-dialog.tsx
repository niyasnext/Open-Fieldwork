'use client';
import Link from 'next/link';
import { useState } from 'react';
import { CalendarDays, Eye, History, X } from 'lucide-react';
import { date, humanize, save, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import type { InvoicingHistory, InvoicingReminder, InvoicingSettings } from '@/lib/invoicing-types';
import {
  invoicingCoverage,
  invoicingEditPayload,
  invoicingHistoryValue,
  invoicingSource,
} from '@/lib/invoicing-presentation';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, Select, value } from '../ui';
import { InternalInvoicingNotice, InvoicingReasons, InvoicingStatus, ReminderInvoiceLinks } from './shared';
import { InvoicingPreviewDialog } from './invoice-preview';

export function InvoicingReminderDialog({
  id,
  onClose,
  notify,
  onChanged,
}: {
  id: string;
  onClose: () => void;
  notify: (message: string) => void;
  onChanged: () => void;
}) {
  const resource = useResource<InvoicingReminder>(`invoicing-reminders/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'dismiss' | 'invoice' | 'history' | null>(null);
  const reminder = resource.data;
  function changed(message: string) {
    setDialog(null);
    void resource.reload();
    onChanged();
    notify(message);
  }
  return (
    <Modal
      title="Internal invoicing reminder"
      subtitle={reminder ? `Job #${reminder.jobNumber} · ${reminder.client.name}` : undefined}
      onClose={onClose}
      wide
    >
      {resource.loading && !reminder ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        reminder && (
          <>
            <InternalInvoicingNotice />
            <InvoicingStatus reminder={reminder} />
            <InvoicingReasons reasons={reminder.reasons} />
            <dl className="invoicing-facts">
              <div>
                <dt>Job</dt>
                <dd>
                  <Link href={`/jobs/${reminder.jobId}`} onClick={onClose}>
                    {reminder.jobTitle}
                  </Link>
                </dd>
              </div>
              <div>
                <dt>Staff reminder date</dt>
                <dd>
                  {dateLabel(reminder.dueDate, { year: 'numeric' })}
                  <small>{reminder.companyTimeZone}</small>
                </dd>
              </div>
              <div>
                <dt>Service coverage</dt>
                <dd>
                  {invoicingCoverage(reminder)}
                  {reminder.coverageTimeZone && <small>{reminder.coverageTimeZone} · stored when created</small>}
                </dd>
              </div>
              <div>
                <dt>Assigned staff</dt>
                <dd>
                  {reminder.assignee?.name || 'Unassigned'}
                  {reminder.assignee && (!reminder.assignee.active || reminder.assignee.role === 'FIELD') && (
                    <small>Historical assignment; no longer eligible for new reminders</small>
                  )}
                </dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>
                  {invoicingSource(reminder.source)}
                  {reminder.manuallyEdited && <small>Edited by hand; stays when the plan changes</small>}
                </dd>
              </div>
              <div>
                <dt>Staff note</dt>
                <dd>{reminder.note || 'No note'}</dd>
              </div>
            </dl>
            {reminder.resolutionReason && (
              <p className="invoicing-help">
                {invoicingHistoryValue('resolutionReason', reminder.resolutionReason, reminder.state).text}
              </p>
            )}
            <ReminderInvoiceLinks reminder={reminder} onNavigate={onClose} />
            <div className="invoicing-actions">
              {reminder.capabilities.canInvoice && (
                <Button type="button" onClick={() => setDialog('invoice')}>
                  <Eye size={15} />
                  Preview draft invoice
                </Button>
              )}
              {reminder.capabilities.canEdit && (
                <Button type="button" variant="secondary" onClick={() => setDialog('edit')}>
                  <CalendarDays size={15} />
                  Reschedule or edit
                </Button>
              )}
              {reminder.capabilities.canDismiss && (
                <Button type="button" variant="ghost" onClick={() => setDialog('dismiss')}>
                  <X size={14} />
                  Dismiss
                </Button>
              )}
              <Button type="button" variant="ghost" onClick={() => setDialog('history')}>
                <History size={15} />
                History
              </Button>
            </div>
            {dialog === 'edit' && (
              <EditReminder
                reminder={reminder}
                onClose={() => setDialog(null)}
                onSaved={() => changed('Internal reminder updated. Service coverage is unchanged.')}
              />
            )}
            {dialog === 'dismiss' && (
              <Modal
                title="Dismiss this invoicing reminder?"
                subtitle="This records a staff decision. It does not create an invoice or mark the work billed."
                onClose={() => setDialog(null)}
              >
                <Form
                  onCancel={() => setDialog(null)}
                  submitLabel="Dismiss reminder"
                  onSubmit={async (data) => {
                    await save(`invoicing-reminders/${id}/dismiss`, {
                      version: reminder.version,
                      reason: value(data, 'reason'),
                    });
                    changed('Invoicing reminder dismissed.');
                  }}
                >
                  <Field label="Reason" required>
                    <textarea name="reason" required maxLength={1000} rows={3} />
                  </Field>
                </Form>
              </Modal>
            )}
            {dialog === 'invoice' && (
              <InvoicingPreviewDialog reminders={[reminder]} onClose={() => setDialog(null)} notify={notify} />
            )}
            {dialog === 'history' && <HistoryDialog reminder={reminder} onClose={() => setDialog(null)} />}
          </>
        )
      )}
    </Modal>
  );
}

function EditReminder({
  reminder,
  onClose,
  onSaved,
}: {
  reminder: InvoicingReminder;
  onClose: () => void;
  onSaved: () => void;
}) {
  const settings = useResource<InvoicingSettings>('invoicing-settings');
  return (
    <Modal
      title="Edit internal reminder"
      subtitle="The service coverage and source remain unchanged."
      onClose={onClose}
    >
      {settings.loading ? (
        <Loading />
      ) : settings.error ? (
        <ErrorMessage message={settings.error} retry={settings.reload} />
      ) : (
        <Form
          onCancel={onClose}
          submitLabel="Save reminder"
          onSubmit={async (data) => {
            await save(
              `invoicing-reminders/${reminder.id}`,
              invoicingEditPayload(reminder, {
                dueDate: value(data, 'dueDate'),
                assigneeId: value(data, 'assigneeId') || null,
                note: value(data, 'note') || null,
              }),
              'PATCH',
            );
            onSaved();
          }}
        >
          <Field label="Staff reminder date" required>
            <input
              type="date"
              name="dueDate"
              required
              min="1900-01-01"
              max="2200-12-31"
              defaultValue={reminder.dueDate}
            />
          </Field>
          <Field label="Assigned staff">
            <Select name="assigneeId" defaultValue={reminder.assignee?.id || ''}>
              <option value="">Unassigned</option>
              {reminder.assignee && !settings.data?.staff.some((person) => person.id === reminder.assignee?.id) && (
                <option value={reminder.assignee.id}>{reminder.assignee.name} (historical assignment)</option>
              )}
              {settings.data?.staff.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Staff note">
            <textarea name="note" maxLength={2000} rows={3} defaultValue={reminder.note || ''} />
          </Field>
          <p className="invoicing-help">
            Changing the date does not change which visits or service period this reminder covers. This edited exception
            stays when the job plan changes.
          </p>
        </Form>
      )}
    </Modal>
  );
}

function HistoryDialog({ reminder, onClose }: { reminder: InvoicingReminder; onClose: () => void }) {
  const resource = useResource<InvoicingHistory>(`invoicing-reminders/${reminder.id}/history`);
  const settings = useResource<InvoicingSettings>('invoicing-settings');
  const staff = [...(settings.data?.staff || []), ...(reminder.assignee ? [reminder.assignee] : [])];
  function display(key: string, snapshot: Record<string, unknown>) {
    const value = invoicingHistoryValue(key, snapshot[key], snapshot.state, staff);
    return value.href ? <Link href={value.href}>{value.text}</Link> : value.text;
  }
  const fields: Record<string, string> = {
    dueDate: 'Staff reminder date',
    state: 'State',
    note: 'Note',
    resolutionReason: 'Resolution',
    coverageStartDate: 'Service starts',
    coverageEndDate: 'Service ends',
    assigneeId: 'Assignee',
    invoiceId: 'Invoice',
  };
  return (
    <Modal title="Invoicing reminder history" onClose={onClose} wide>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : resource.data?.items.length ? (
        <div className="invoicing-history">
          {resource.data.items.map((item) => {
            const before =
                item.before && typeof item.before === 'object' ? (item.before as Record<string, unknown>) : {},
              after = item.after && typeof item.after === 'object' ? (item.after as Record<string, unknown>) : {};
            return (
              <section key={item.id}>
                <strong>{humanize(item.action.replaceAll('.', ' '))}</strong>
                <small>
                  {item.actor?.name || 'System'} · {date(item.createdAt)} at {time(item.createdAt)}
                </small>
                {item.reason && <p>{invoicingHistoryValue('resolutionReason', item.reason, after.state).text}</p>}
                <dl>
                  {Object.entries(fields)
                    .filter(
                      ([key]) => before[key] !== after[key] && (before[key] !== undefined || after[key] !== undefined),
                    )
                    .map(([key, label]) => (
                      <div key={key}>
                        <dt>{label}</dt>
                        <dd>
                          <span>{display(key, before)}</span>
                          <span>→</span>
                          <strong>{display(key, after)}</strong>
                        </dd>
                      </div>
                    ))}
                </dl>
              </section>
            );
          })}
        </div>
      ) : (
        <Empty title="No history recorded" />
      )}
    </Modal>
  );
}
