'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Plus, Settings2 } from 'lucide-react';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import { can } from '@/lib/permissions';
import { dateLabel } from '@/lib/time-presentation';
import { invoicingCoverage } from '@/lib/invoicing-presentation';
import type { InvoicingPage, InvoicingReminder, InvoicingSettings } from '@/lib/invoicing-types';
import { Button, DateRange, Empty, ErrorMessage, Loading, MoreActions, MoreFilters, SearchField, Select } from '../ui';
import type { PageProps } from '../workspace';
import { InvoicingStatus, ReminderInvoiceLinks } from './shared';
import { InvoicingReminderDialog } from './reminder-dialog';
import { InvoicingPreviewDialog } from './invoice-preview';
import { BatchReviewDialog } from './batch-review';
import { countLabel } from '@/lib/batch-invoicing-presentation';
import { InvoicingSettingsDialog, ManualInvoicingDialog } from './manual-reminder';

export function InvoicingWorkspace(props: PageProps) {
  return props.user.role === 'FIELD' ? (
    <Empty title="Office access required" text="Invoicing reminders are managed by office staff." />
  ) : (
    <InvoicingQueue {...props} />
  );
}

function InvoicingQueue({ refresh, notify, user }: PageProps) {
  const [search, setSearch] = useState(''),
    [state, setState] = useState('OPEN'),
    [due, setDue] = useState('READY'),
    [assigneeId, setAssigneeId] = useState(''),
    [jobId, setJobId] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [offset, setOffset] = useState(0),
    [selected, setSelected] = useState<InvoicingReminder[]>([]),
    [selectionError, setSelectionError] = useState('');
  const [dialog, setDialog] = useState<'new' | 'settings' | 'invoice' | 'batch' | null>(null),
    [reminderId, setReminderId] = useState<string | null>(null);
  // An unchanged review keeps the selection and skips reloading, so focus returns to Review batch.
  const batchOutcome = useRef<'created' | 'conflict' | null>(null);
  const debounced = useDebouncedValue(search),
    settings = useResource<InvoicingSettings>('invoicing-settings', refresh);
  useEffect(() => {
    const job = new URLSearchParams(window.location.search).get('jobId');
    if (job) {
      setJobId(job);
      setDue('');
      setState('');
    }
  }, []);
  const query = new URLSearchParams({
    limit: '25',
    offset: String(offset),
    ...(debounced ? { search: debounced } : {}),
    ...(state ? { state } : {}),
    ...(due ? { due } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    ...(jobId ? { jobId } : {}),
    ...(range.from && range.to ? range : {}),
  });
  const resource = useResource<InvoicingPage>(`invoicing-reminders?${query}`, refresh),
    page = resource.data;
  useEffect(() => {
    if (!resource.loading && !resource.error && page?.offset === offset && offset > 0 && offset >= page.total)
      setOffset(Math.max(0, Math.floor((page.total - 1) / 25) * 25));
  }, [resource.loading, resource.error, page, offset]);
  function filter(setter: (value: string) => void, value: string) {
    setter(value);
    setOffset(0);
    setSelected([]);
    setSelectionError('');
  }
  function select(reminder: InvoicingReminder, checked: boolean) {
    if (
      checked &&
      (selected.length >= 100 || new Set([...selected.map((item) => item.jobId), reminder.jobId]).size > 25)
    ) {
      setSelectionError('Select up to 100 reminders across 25 jobs per batch.');
      return;
    }
    setSelectionError('');
    setSelected((current) => (checked ? [...current, reminder] : current.filter((item) => item.id !== reminder.id)));
  }
  return (
    <div className="invoicing-workspace">
      {page && !resource.error && (
        <div className={`invoicing-metrics ${resource.loading ? 'updating' : ''}`} aria-busy={resource.loading}>
          {[
            { label: 'Open reminders', count: page.totals.open },
            { label: 'Due today', count: page.totals.due },
            { label: 'Overdue', count: page.totals.overdue },
            { label: 'Linked to invoices', count: page.totals.invoiced },
          ].map((metric) => (
            <div className="metric-card" key={metric.label}>
              <div className="metric-top">{metric.label}</div>
              <strong>{metric.count}</strong>
            </div>
          ))}
        </div>
      )}
      <section className="card table-card invoicing-queue">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <SearchField
              value={search}
              onChange={(value) => filter(setSearch, value)}
              placeholder="Search job title or client…"
            />
          </div>
          <div className="action-group">
            {jobId && (
              <Button type="button" variant="ghost" onClick={() => filter(setJobId, '')}>
                Clear job filter
              </Button>
            )}
            <MoreActions>
              {user.role === 'ADMIN' && (
                <Button type="button" variant="ghost" onClick={() => setDialog('settings')}>
                  <Settings2 size={15} />
                  Default assignee
                </Button>
              )}
            </MoreActions>
            {can(user, { area: 'jobs', level: 'EDIT' }) && (
              <Button type="button" onClick={() => setDialog('new')}>
                <Plus size={15} />
                Add reminder
              </Button>
            )}
          </div>
        </div>
        <div className="filter-row">
          <DateRange
            range={range}
            onChange={(next) => {
              setRange(next);
              setOffset(0);
              setSelected([]);
            }}
          />
          <MoreFilters active={[state !== 'OPEN', due, assigneeId].filter(Boolean).length}>
            <Select
              aria-label="Reminder state"
              value={state}
              onChange={(event) => {
                filter(setState, event.target.value);
                if (event.target.value !== 'OPEN') setDue('');
              }}
            >
              <option value="">All states / history</option>
              <option value="OPEN">Open</option>
              <option value="INVOICED">Invoice created</option>
              <option value="DISMISSED">Dismissed</option>
              <option value="CANCELED">Cancelled</option>
            </Select>
            <Select
              aria-label="Reminder due status"
              value={due}
              onChange={(event) => {
                filter(setDue, event.target.value);
                if (event.target.value) setState('OPEN');
              }}
            >
              <option value="">Any date</option>
              <option value="READY">Due today or overdue</option>
              <option value="DUE">Due today</option>
              <option value="OVERDUE">Overdue</option>
              <option value="FUTURE">Upcoming</option>
            </Select>
            <Select
              aria-label="Assigned invoicing staff"
              value={assigneeId}
              onChange={(event) => filter(setAssigneeId, event.target.value)}
            >
              <option value="">All assignees</option>
              {settings.data?.staff.map((person) => (
                <option value={person.id} key={person.id}>
                  {person.name}
                </option>
              ))}
            </Select>
          </MoreFilters>
        </div>
        {settings.error && <ErrorMessage message={`Assignee choices: ${settings.error}`} retry={settings.reload} />}
        {selectionError && <ErrorMessage message={selectionError} />}
        {selected.length > 0 && (
          <div className="invoicing-selection">
            <span>
              {countLabel(selected.length, 'reminder')} ·{' '}
              {countLabel(new Set(selected.map((row) => row.jobId)).size, 'job')} ·{' '}
              {countLabel(new Set(selected.map((row) => row.client.id)).size, 'client')} selected
            </span>
            <div>
              <Button type="button" variant="ghost" onClick={() => setSelected([])}>
                Clear
              </Button>
              {new Set(selected.map((row) => row.jobId)).size === 1 && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={resource.loading}
                  onClick={() => setDialog('invoice')}
                >
                  <Eye size={15} />
                  Preview single job
                </Button>
              )}
              <Button
                type="button"
                disabled={resource.loading || selected.some((row) => !['DUE', 'OVERDUE'].includes(row.dueClass || ''))}
                onClick={() => setDialog('batch')}
              >
                <Eye size={15} />
                Review batch
              </Button>
            </div>
            {selected.some((row) => !['DUE', 'OVERDUE'].includes(row.dueClass || '')) && (
              <p className="invoicing-help">
                Remove future reminders to review a batch, or preview one job individually.
              </p>
            )}
          </div>
        )}
        {resource.loading ? (
          <Loading />
        ) : resource.error ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : page?.items.length ? (
          <div className="table-scroll">
            <table className="stack">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">Select</span>
                  </th>
                  <th scope="col">Due / status</th>
                  <th scope="col">Job / client</th>
                  <th scope="col">Coverage</th>
                  <th scope="col">Assigned staff</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((reminder) => (
                  <tr key={reminder.id}>
                    <td className="select-cell">
                      <input
                        aria-label={`Select reminder for job ${reminder.jobNumber} due ${reminder.dueDate}`}
                        type="checkbox"
                        disabled={!reminder.capabilities.canInvoice}
                        checked={selected.some((item) => item.id === reminder.id)}
                        onChange={(event) => select(reminder, event.target.checked)}
                      />
                    </td>
                    <td className="cell-later">
                      <strong>{dateLabel(reminder.dueDate, { year: 'numeric' })}</strong>
                      <div>
                        <InvoicingStatus reminder={reminder} />
                      </div>
                      <ReminderInvoiceLinks reminder={reminder} compact />
                    </td>
                    <td className="cell-main">
                      <Link href={`/jobs/${reminder.jobId}`} className="record-link">
                        <strong>
                          #{reminder.jobNumber} · {reminder.jobTitle}
                        </strong>
                        <small>{reminder.client.name}</small>
                      </Link>
                    </td>
                    <td>
                      {invoicingCoverage(reminder)}
                      {reminder.manuallyEdited && <small className="cell-note">Individually edited</small>}
                    </td>
                    <td>{reminder.assignee?.name || 'Unassigned'}</td>
                    <td className="cell-end">
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Open invoicing reminder for job ${reminder.jobNumber} due ${reminder.dueDate}`}
                        onClick={() => setReminderId(reminder.id)}
                      >
                        Open
                        <ChevronRight size={14} />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title="No reminders match these filters"
            text="Reminders to prepare a draft invoice appear here. They are for your team only: nothing is sent or billed by itself."
          />
        )}
        <div className="table-footer invoicing-pagination">
          <span>
            {page?.total ? `${offset + 1}–${offset + page.items.length} of ${page.total} reminders` : '0 reminders'}
          </span>
          <div>
            <Button
              type="button"
              variant="ghost"
              disabled={offset === 0 || resource.loading}
              onClick={() => setOffset((current) => Math.max(0, current - 25))}
            >
              <ChevronLeft size={14} />
              Previous
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={!page?.hasMore || resource.loading}
              onClick={() => setOffset((current) => current + 25)}
            >
              Next
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      </section>
      {dialog === 'new' && (
        <ManualInvoicingDialog
          initialJobId={jobId || undefined}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void resource.reload();
            notify('Internal invoicing reminder added.');
          }}
        />
      )}
      {dialog === 'settings' && (
        <InvoicingSettingsDialog
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void settings.reload();
            notify('Default invoicing assignee updated.');
          }}
        />
      )}
      {dialog === 'batch' && selected.length > 0 && (
        <BatchReviewDialog
          source={{ mode: 'DUE_REMINDERS', reminders: selected }}
          onClose={() => {
            const outcome = batchOutcome.current;
            batchOutcome.current = null;
            setDialog(null);
            if (outcome === 'created') setSelected([]);
            if (outcome) void resource.reload();
          }}
          onCreated={() => {
            batchOutcome.current = 'created';
            void resource.reload();
            notify('Batch draft invoices created.');
          }}
          onConflict={() => {
            batchOutcome.current ??= 'conflict';
          }}
        />
      )}
      {dialog === 'invoice' && selected.length > 0 && (
        <InvoicingPreviewDialog reminders={selected} onClose={() => setDialog(null)} notify={notify} />
      )}
      {reminderId && (
        <InvoicingReminderDialog
          id={reminderId}
          onClose={() => setReminderId(null)}
          notify={notify}
          onChanged={() => {
            setSelected([]);
            void resource.reload();
          }}
        />
      )}
    </div>
  );
}
