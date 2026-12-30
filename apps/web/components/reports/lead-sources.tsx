'use client';

import { useMemo, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import { customProblem, leadSourcePresets, rangeFor, visibleColumns } from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { useChosenColumns } from './shared';

type LeadSourcePreset = (typeof leadSourcePresets)[number][0];

type SourceRow = {
  leadSourceId: string | null;
  name: string;
  active: boolean;
  leads: number;
  withRequest: number;
  withQuote: number;
  withJob: number;
  withInvoice: number;
  invoiceValueCents: number;
};

type LeadSourceReport = {
  from: string | null;
  to: string | null;
  columns?: { key: string; label: string }[];
  totals: Omit<SourceRow, 'leadSourceId' | 'name' | 'active'>;
  rows: SourceRow[];
};

const leadSourceDefaultColumns = ['leads', 'withRequest', 'withQuote', 'withJob', 'withInvoice', 'invoiceValueCents'];

/**
 * The leads (clients) created in the period by lead source, how many went on to a
 * request, quote, job or invoice, and the value of each lead's first invoice.
 */
export function LeadSourceCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<LeadSourcePreset>('last_30_days');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = range.from && range.to ? `?from=${range.from}&to=${range.to}` : '';
  const resource = useResource<LeadSourceReport>(problem ? null : `reports/lead-sources${query}`, refresh);
  const data = resource.data;
  // CSV of all or the selected columns; the choice is kept in this browser.
  const [chosen, choose] = useChosenColumns('open-fieldwork.leadSources.columns');
  const [picking, setPicking] = useState(false);
  const columns = data?.columns
    ? visibleColumns(chosen, data.columns, leadSourceDefaultColumns)
    : leadSourceDefaultColumns;
  const fileName = `lead-sources-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/lead-sources/csv${query}${keys ? `${query ? '&' : '?'}columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  const sourceCell = (row: Record<string, unknown>, key: string) =>
    key === 'invoiceValueCents' ? money(row[key] as number) : String(row[key] ?? '');
  const sourceLabel = (key: string) =>
    data?.columns?.find((column) => column.key === key)?.label.replace(/^Leads with /, 'With ') ?? key;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Lead sources</h2>
          <p>
            Leads created in the period by where they came from, how many went on to a request, quote, job or invoice,
            and the value of each lead's first invoice.
          </p>
        </div>
        <div className="action-group">
          <Button
            type="button"
            variant="ghost"
            aria-expanded={picking}
            onClick={() => setPicking((current) => !current)}
          >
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
      {picking && data?.columns && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Lead source always shows</small>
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
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Leads created"
          value={preset}
          onChange={(event) => setPreset(event.target.value as LeadSourcePreset)}
        >
          {leadSourcePresets.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </Select>
        {preset === 'custom' ? (
          <>
            <label>
              <span>From</span>
              <input
                type="date"
                value={custom.from}
                onChange={(event) => setCustom((current) => ({ ...current, from: event.target.value }))}
              />
            </label>
            <label>
              <span>To</span>
              <input
                type="date"
                value={custom.to}
                onChange={(event) => setCustom((current) => ({ ...current, to: event.target.value }))}
              />
            </label>
          </>
        ) : (
          <span className="muted">
            {range.from && range.to
              ? `${dateLabel(range.from, { year: 'numeric' })} – ${dateLabel(range.to, { year: 'numeric' })}`
              : 'All time'}
          </span>
        )}
      </div>
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty title="No leads" text="No clients were created in this period." />
      ) : (
        <div className="table-scroll">
          <table className="invoices-report-table">
            <thead>
              <tr>
                <th scope="col">Lead source</th>
                {columns.map((key) => (
                  <th scope="col" key={key} className="numeric">
                    {sourceLabel(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.leadSourceId ?? 'none'}>
                  <td>
                    {row.name}
                    {!row.active && <small className="muted"> (inactive)</small>}
                  </td>
                  {columns.map((key) => (
                    <td key={key} className="numeric">
                      {sourceCell(row, key)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="taxation-total">
                <td>Total</td>
                {columns.map((key) => (
                  <td key={key} className="numeric">
                    {sourceCell(data.totals, key)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
