'use client';

import { useEffect, useMemo, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { companyDateKey, type Client } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  customProblem,
  rangeFor,
  recurringDefaultColumns,
  recurringJobsQuery,
  visibleColumns,
  type RangePreset,
  type RecurringActive,
  type RecurringBilling,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, ErrorMessage, Loading, Select } from '../ui';
import { ColumnPicker, JobsTable, PAGE, RangeFields, useChosenColumns, type JobsReport } from './shared';

/** Recurring jobs by billing type, active or closed, and when they started. */
export function RecurringJobsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const [billing, setBilling] = useState<RecurringBilling>('ALL');
  const [active, setActive] = useState<RecurringActive>('ALL');
  const [preset, setPreset] = useState<RangePreset>('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [clientId, setClientId] = useState('');
  const [chosen, choose] = useChosenColumns('open-fieldwork.recurringJobsReport.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = recurringJobsQuery({ billing, active, clientId }, range);
  const resource = useResource<JobsReport<{ jobs: number; active: number; completedVisits: number }>>(
    problem ? null : `reports/recurring-jobs${query}`,
    refresh,
  );
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, recurringDefaultColumns) : [];
  const fileName = `recurring-jobs-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/recurring-jobs/csv${query}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Recurring jobs</h2>
          <p>Recurring jobs by billing type, active or closed, and when they started, with the columns you choose.</p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={csv(columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
          <ChecklistFileDownload
            path={csv(null)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Recurring job client"
          value={clientId}
          onChange={(event) => setClientId(event.target.value)}
        >
          <option value="">All clients</option>
          {clients.data?.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Billing type"
          value={billing}
          onChange={(event) => setBilling(event.target.value as RecurringBilling)}
        >
          <option value="ALL">All billing types</option>
          <option value="PER_VISIT">Per visit</option>
          <option value="FIXED_PERIOD">Fixed price</option>
        </Select>
        <Select
          aria-label="Active"
          value={active}
          onChange={(event) => setActive(event.target.value as RecurringActive)}
        >
          <option value="ALL">Active and closed</option>
          <option value="ACTIVE">Active</option>
          <option value="CLOSED">Closed</option>
        </Select>
        <RangeFields
          preset={preset}
          setPreset={setPreset}
          custom={custom}
          setCustom={setCustom}
          range={range}
          label="Started"
        />
      </div>
      {picking && data && <ColumnPicker data={data} columns={columns} choose={choose} />}
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className="report-summary" role="group" aria-label="Recurring job totals">
            <div>
              <small>Jobs</small>
              <strong>{data.summary.jobs}</strong>
              <small>Listed below</small>
            </div>
            <div>
              <small>Active</small>
              <strong>{data.summary.active}</strong>
              <small>Still running</small>
            </div>
            <div>
              <small>Completed visits</small>
              <strong>{data.summary.completedVisits}</strong>
              <small>Across these jobs</small>
            </div>
          </div>
          <JobsTable data={data} columns={columns} shown={shown} setShown={setShown} />
        </>
      )}
    </section>
  );
}
