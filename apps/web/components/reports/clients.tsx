'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  CLIENT_MONEY_COLUMNS,
  clientDefaultColumns,
  clientsReportQuery,
  conversionLabel,
  customProblem,
  rangeFor,
  visibleColumns,
  type ClientLeadSourceFilter,
  type ClientReportStatus,
  type RangePreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE, RangeFields, useChosenColumns } from './shared';

type ClientReportRow = { id: string; clientName: string; conversionRate: number | null; createdDate: string } & Record<
  string,
  unknown
>;

type ClientsReport = {
  columns: { key: string; label: string }[];
  summary: { clients: number; leads: number; sentQuotesCents: number; jobsCents: number; sentInvoicesCents: number };
  rows: ClientReportRow[];
};

const clientNumeric = (key: string) =>
  !!CLIENT_MONEY_COLUMNS[key] || ['sentQuotes', 'jobs', 'sentInvoices', 'conversionRate'].includes(key);

function clientCellText(row: ClientReportRow, key: string) {
  if (CLIENT_MONEY_COLUMNS[key]) return money(row[CLIENT_MONEY_COLUMNS[key]] as number);
  if (key === 'conversionRate') return conversionLabel(row.conversionRate);
  if (key === 'createdDate') return dateLabel(row.createdDate, { year: 'numeric' });
  return row[key] === null || row[key] === undefined ? '—' : String(row[key]);
}

/**
 * Leads and active clients with their sent quotes, jobs and sent invoices and how many
 * sent quotes became jobs, filtered by status, lead source and when they were added.
 */
export function ClientsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [status, setStatus] = useState<ClientReportStatus>('ALL');
  const [leadSource, setLeadSource] = useState<ClientLeadSourceFilter>('ALL');
  const [preset, setPreset] = useState<RangePreset>('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [chosen, choose] = useChosenColumns('open-fieldwork.clientsReport.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = clientsReportQuery({ status, leadSource }, range);
  const resource = useResource<ClientsReport>(problem ? null : `reports/clients${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, clientDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `clients-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/clients/csv${query}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Clients</h2>
          <p>
            Leads and active clients with their sent quotes, jobs and sent invoices, and how many sent quotes became
            jobs.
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
          aria-label="Client status"
          value={status}
          onChange={(event) => setStatus(event.target.value as ClientReportStatus)}
        >
          <option value="ALL">Leads and active</option>
          <option value="ACTIVE">Active</option>
          <option value="LEAD">Leads</option>
        </Select>
        <Select
          aria-label="Lead source"
          value={leadSource}
          onChange={(event) => setLeadSource(event.target.value as ClientLeadSourceFilter)}
        >
          <option value="ALL">With or without lead source</option>
          <option value="WITH">With lead source</option>
          <option value="WITHOUT">Without lead source</option>
        </Select>
        <RangeFields
          preset={preset}
          setPreset={setPreset}
          custom={custom}
          setCustom={setCustom}
          range={range}
          label="Client created"
        />
      </div>
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Client always shows</small>
          </legend>
          {data.columns.map((column) => (
            <label key={column.key} className="inline-checkbox">
              <input
                type="checkbox"
                checked={columns.includes(column.key)}
                onChange={(event) =>
                  choose(event.target.checked ? [...columns, column.key] : columns.filter((key) => key !== column.key))
                }
              />
              {column.label}
            </label>
          ))}
        </fieldset>
      )}
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className="report-summary" role="group" aria-label="Client totals">
            <div>
              <small>Clients</small>
              <strong>{data.summary.clients}</strong>
              <small>
                {data.summary.leads} {data.summary.leads === 1 ? 'lead' : 'leads'}
              </small>
            </div>
            <div>
              <small>Sent quotes</small>
              <strong>{money(data.summary.sentQuotesCents)}</strong>
              <small>Quotes sent to them</small>
            </div>
            <div>
              <small>Jobs</small>
              <strong>{money(data.summary.jobsCents)}</strong>
              <small>Booked for them</small>
            </div>
            <div>
              <small>Sent invoices</small>
              <strong>{money(data.summary.sentInvoicesCents)}</strong>
              <small>Drafts and voided left out</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No clients" text="No clients match these filters." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    {columns.map((key) => (
                      <th scope="col" key={key} className={clientNumeric(key) ? 'numeric' : undefined}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/clients/${row.id}`}>
                          {row.clientName}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td key={key} className={clientNumeric(key) ? 'numeric' : undefined}>
                          {clientCellText(row, key)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.rows.length > shown && (
            <div className="report-more">
              <Button type="button" variant="secondary" onClick={() => setShown((count) => count + PAGE)}>
                Show more ({data.rows.length - shown} more)
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
