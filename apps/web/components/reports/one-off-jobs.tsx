'use client';

import { useEffect, useMemo, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money, type Client } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  customProblem,
  oneOffDateFields,
  oneOffDefaultColumns,
  oneOffJobsQuery,
  rangeFor,
  visibleColumns,
  type OneOffDateField,
  type RangePreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, ErrorMessage, Loading, Select } from '../ui';
import { ColumnPicker, JobsTable, PAGE, RangeFields, useChosenColumns, type JobsReport } from './shared';

/**
 * One-off jobs by scheduled visits, scheduled start, creation or closing in the period (or with unscheduled visits),
 * with chosen columns; viewers with Job costing also get cost and profit.
 */
export function OneOffJobsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const [dateField, setDateField] = useState<OneOffDateField>('SCHEDULED_VISITS');
  const [preset, setPreset] = useState<RangePreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [clientId, setClientId] = useState('');
  const [chosen, choose] = useChosenColumns('open-fieldwork.oneOffJobsReport.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const dated = dateField !== 'UNSCHEDULED';
  const problem = dated ? customProblem(preset, custom) : null;
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = oneOffJobsQuery({ dateField, clientId }, range);
  const resource = useResource<
    JobsReport<{ jobs: number; revenueCents: number; costCents?: number; profitCents?: number }>
  >(problem ? null : `reports/one-off-jobs${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, oneOffDefaultColumns) : [];
  const fileName = `one-off-jobs-${!dated ? 'unscheduled' : range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/one-off-jobs/csv${query}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>One-off jobs</h2>
          <p>
            One-off jobs by when their visits are scheduled, when they start, were created or closed, with the columns
            you choose{data?.costing ? ', including cost and profit' : ''}.
          </p>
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
          aria-label="One-off job dates"
          value={dateField}
          onChange={(event) => setDateField(event.target.value as OneOffDateField)}
        >
          {oneOffDateFields.map((field) => (
            <option key={field.value} value={field.value}>
              {field.label}
            </option>
          ))}
        </Select>
        {dated && (
          <RangeFields
            preset={preset}
            setPreset={setPreset}
            custom={custom}
            setCustom={setCustom}
            range={range}
            label="One-off job date range"
          />
        )}
        <Select aria-label="One-off job client" value={clientId} onChange={(event) => setClientId(event.target.value)}>
          <option value="">All clients</option>
          {clients.data?.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </Select>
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
          <div className="report-summary" role="group" aria-label="One-off job totals">
            <div>
              <small>Jobs</small>
              <strong>{data.summary.jobs}</strong>
              <small>Listed below</small>
            </div>
            <div>
              <small>Total revenue</small>
              <strong>{money(data.summary.revenueCents)}</strong>
              <small>Line items, before discounts and tax</small>
            </div>
            {data.costing && (
              <div>
                <small>Total costs</small>
                <strong>{money(data.summary.costCents ?? 0)}</strong>
                <small>Line items, labour and expenses</small>
              </div>
            )}
            {data.costing && (
              <div>
                <small>Profit</small>
                <strong>{money(data.summary.profitCents ?? 0)}</strong>
                <small>After the job discount</small>
              </div>
            )}
          </div>
          <JobsTable data={data} columns={columns} shown={shown} setShown={setShown} />
        </>
      )}
    </section>
  );
}
