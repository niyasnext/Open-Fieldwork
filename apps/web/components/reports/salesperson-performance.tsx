'use client';

import { useMemo, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  conversionLabel,
  customProblem,
  productivityPath,
  rangeFor,
  rangePresets,
  visibleColumns,
  type RangePreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { useChosenColumns } from './shared';

type SalespersonRow = {
  userId: string;
  name: string;
  active: boolean;
  sent: number;
  sentCents: number;
  converted: number;
  convertedCents: number;
  conversionRate: number | null;
  drafted: number;
  draftedCents: number;
  archived: number;
  archivedCents: number;
  issued: number;
  issuedCents: number;
};

type SalespersonReport = {
  columns: { key: string; label: string }[];
  summary: {
    salespeople: number;
    sentCents: number;
    convertedCents: number;
    draftedCents: number;
    issuedCents: number;
    conversionRate: number | null;
  };
  rows: SalespersonRow[];
};

const SALES_MONEY: Record<string, keyof SalespersonRow> = {
  sentQuotesValue: 'sentCents',
  convertedQuotesValue: 'convertedCents',
  draftedQuotesValue: 'draftedCents',
  archivedQuotesValue: 'archivedCents',
  issuedInvoicesValue: 'issuedCents',
};

const SALES_COUNT: Record<string, keyof SalespersonRow> = {
  sentQuotes: 'sent',
  convertedQuotes: 'converted',
  draftedQuotes: 'drafted',
  archivedQuotes: 'archived',
  issuedInvoices: 'issued',
};

/** Each salesperson's quotes drafted in the period and the invoices issued for them. */
export function SalespersonPerformanceCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<RangePreset>('last_30_days');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [chosen, choose] = useChosenColumns('open-fieldwork.salespersonPerformance.columns');
  const [picking, setPicking] = useState(false);
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const resource = useResource<SalespersonReport>(
    problem ? null : productivityPath('reports/salesperson-performance', range),
    refresh,
  );
  const data = resource.data;
  const columns = data
    ? visibleColumns(
        chosen,
        data.columns,
        data.columns.map((column) => column.key),
      )
    : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const cell = (row: SalespersonRow, key: string) =>
    SALES_MONEY[key]
      ? money(row[SALES_MONEY[key]] as number)
      : SALES_COUNT[key]
        ? String(row[SALES_COUNT[key]])
        : key === 'conversionRate'
          ? conversionLabel(row.conversionRate)
          : '';
  const fileName = `salesperson-performance-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Salesperson performance</h2>
          <p>
            Each salesperson&apos;s quotes drafted in the period — sent, converted, drafted and archived — the
            conversion rate, and the invoices issued for them in the period.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={productivityPath('reports/salesperson-performance/csv', range, columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Drafted within"
          value={preset}
          onChange={(event) => setPreset(event.target.value as RangePreset)}
        >
          {rangePresets.map(([key, text]) => (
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
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Salesperson always shows</small>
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
          <div className="report-summary" role="group" aria-label="Salesperson totals">
            <div>
              <small>Sent quotes</small>
              <strong>{money(data.summary.sentCents)}</strong>
              <small>
                {data.summary.salespeople} {data.summary.salespeople === 1 ? 'salesperson' : 'salespeople'}
              </small>
            </div>
            <div>
              <small>Converted quotes</small>
              <strong>{money(data.summary.convertedCents)}</strong>
              <small>Became jobs</small>
            </div>
            <div>
              <small>Conversion rate</small>
              <strong>{conversionLabel(data.summary.conversionRate)}</strong>
              <small>Converted of sent</small>
            </div>
            <div>
              <small>Issued invoices</small>
              <strong>{money(data.summary.issuedCents)}</strong>
              <small>Issued in the period</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No salespeople" text="No quote drafted in this period names a salesperson." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Salesperson</th>
                    {columns.map((key) => (
                      <th scope="col" key={key} className="numeric">
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr key={row.userId}>
                      <td>
                        {row.name}
                        {row.active ? '' : ' (deactivated)'}
                      </td>
                      {columns.map((key) => (
                        <td key={key} className="numeric">
                          {cell(row, key)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
