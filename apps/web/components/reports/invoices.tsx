'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money, type Client } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  csvPath,
  customProblem,
  DATE_COLUMNS,
  dateFields,
  MONEY_COLUMNS,
  rangeFor,
  rangePresets,
  reportQuery,
  statusGroups,
  visibleColumns,
  type InvoiceDateField,
  type RangePreset,
  type StatusGroup,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { barHeights } from '@/lib/insights';
import { labelledWeek, weekLabel, weeklyDescription, type InvoiceWeekly } from '@/lib/invoice-weekly';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE } from './shared';

type ReportRow = {
  id: string;
  number: number;
  statusLabel: string;
  sentTo: string[];
  visitsAssignedTo: string[];
  jobNumbers: number[];
  daysToPaid: number | null;
  taxBps: number;
  custom: Record<string, string | null>;
  totalCents: number;
  balanceCents: number;
  depositCents: number;
  discountCents: number;
  taxCents: number;
} & Record<string, unknown>;

type InvoicesReport = {
  /** Issued and collected by week. */ weekly: InvoiceWeekly;
  from: string | null;
  to: string | null;
  dateField: InvoiceDateField;
  status: StatusGroup | null;
  statusCounts: Record<StatusGroup, { count: number; totalCents: number }>;
  columns: { key: string; label: string }[];
  summary: { count: number; totalCents: number; collectedCents: number; balanceCents: number; taxCents: number };
  rows: ReportRow[];
};

const STORAGE_KEY = 'open-fieldwork.invoicesReport.columns';

/** One cell as the table shows it. */
function cell(row: ReportRow, key: string) {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? '';
  if (MONEY_COLUMNS[key]) return money(row[MONEY_COLUMNS[key]]);
  if (DATE_COLUMNS.includes(key)) return row[key] ? dateLabel(String(row[key]), { year: 'numeric' }) : '';
  switch (key) {
    case 'status':
      return row.statusLabel;
    case 'sentTo':
      return row.sentTo.join(', ');
    case 'visitsAssignedTo':
      return row.visitsAssignedTo.join(', ');
    case 'jobNumbers':
      return row.jobNumbers.map((number) => `#${number}`).join(', ');
    case 'taxPercent':
      return `${(row.taxBps / 100).toFixed(4).replace(/\.?0+$/, '')}%`;
    case 'daysToPaid':
      return row.daysToPaid === null ? '' : String(row.daysToPaid);
    default:
      return row[key] === null || row[key] === undefined ? '' : String(row[key]);
  }
}

/**
 * (the total dollar value of invoices issued and payments collected, by week, with payments matched to their
 * invoice's issued date): two bars a week. It covers the invoices the other filters match, like the type counts above
 * it.
 */
function InvoiceWeeklyChart({ weekly }: { weekly: InvoiceWeekly }) {
  if (!weekly.weeks.length) return null;
  const { weeks } = weekly;
  const scale = barHeights(
    weeks.map((week) => week.issuedCents),
    weeks.map((week) => week.collectedCents),
  );
  const columns = { '--bars': weeks.length } as CSSProperties;
  return (
    <section className="invoice-weekly" aria-label="Issued and collected by week">
      <div className="invoice-weekly-head">
        <h3>Issued and collected by week</h3>
        <div className="insight-legend">
          <span>
            <i />
            Issued
          </span>
          <span>
            <i className="collected" />
            Collected
          </span>
        </div>
      </div>
      <div
        className="insight-chart"
        style={columns}
        role="img"
        aria-label={`Invoices issued and payments collected by week. ${weeklyDescription(weekly, money)}`}
      >
        {weeks.map((week, index) => (
          <div
            key={week.start}
            className="insight-bar"
            title={`Week of ${weekLabel(week.start)}: ${money(week.issuedCents)} issued (${week.count} ${week.count === 1 ? 'invoice' : 'invoices'}), ${money(week.collectedCents)} collected`}
          >
            <span style={{ height: `${scale.bars[index]}%` }} />
            <span className="collected" style={{ height: `${scale.others[index]}%` }} />
          </div>
        ))}
      </div>
      <div className="insight-chart-labels" style={columns} aria-hidden="true">
        {weeks.map((week, index) => (
          <small key={week.start}>{labelledWeek(index, weeks.length) ? weekLabel(week.start) : ''}</small>
        ))}
      </div>
      <p className="invoice-weekly-note">
        Payments count in the week their invoice was issued. Drafts and void invoices are not charted.
        {weekly.omittedWeeks > 0 &&
          ` Showing the latest ${weeks.length} weeks; ${weekly.omittedWeeks} earlier ${weekly.omittedWeeks === 1 ? 'week is' : 'weeks are'} in the totals and the table.`}
      </p>
    </section>
  );
}

/**
 * Every invoice with the columns the viewer chooses, filtered by client and by a
 * created, issued, due or paid date range, with totals and a CSV of the chosen or all columns.
 */
export function InvoicesReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const [dateField, setDateField] = useState<InvoiceDateField>('CREATED');
  const [preset, setPreset] = useState<RangePreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [clientId, setClientId] = useState('');
  // "Invoice and Payment Reports": a type chosen in the overview filters the report (Bad debt is the Bad debt report).
  const [status, setStatus] = useState<StatusGroup | ''>('');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  // The chosen columns are a per-browser convenience; without storage the defaults show.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) setChosen(JSON.parse(saved));
    } catch {
      /* defaults */
    }
  }, []);
  const choose = (keys: string[]) => {
    setChosen(keys);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
    } catch {
      /* not kept */
    }
  };
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = reportQuery({ dateField, clientId, status }, range);
  const resource = useResource<InvoicesReport>(problem ? null : `reports/invoices${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `invoices-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;

  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Invoices</h2>
          <p>
            Every invoice with the columns you choose, filtered by client and by a created, issued, due or paid date.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={csvPath(query, columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
          <ChecklistFileDownload
            path={csvPath(query, null)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select aria-label="Client" value={clientId} onChange={(event) => setClientId(event.target.value)}>
          <option value="">All clients</option>
          {clients.data?.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Date"
          value={dateField}
          onChange={(event) => setDateField(event.target.value as InvoiceDateField)}
        >
          {dateFields.map((field) => (
            <option key={field.value} value={field.value}>
              {field.label}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Date range"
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
            Columns <small>Invoice # always shows</small>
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
          <div className="report-statuses" role="group" aria-label="Invoice type">
            {statusGroups.map((group) => (
              <button
                key={group.value}
                type="button"
                aria-pressed={status === group.value}
                className={status === group.value ? 'selected' : ''}
                onClick={() => setStatus((current) => (current === group.value ? '' : group.value))}
              >
                <span>{group.label}</span>
                <strong>{data.statusCounts[group.value].count}</strong>
                <small>{money(data.statusCounts[group.value].totalCents)}</small>
              </button>
            ))}
          </div>
          <div className="report-summary" role="group" aria-label="Totals">
            <div>
              <small>Invoices</small>
              <strong>{data.summary.count}</strong>
            </div>
            <div>
              <small>Total</small>
              <strong>{money(data.summary.totalCents)}</strong>
            </div>
            <div>
              <small>Payments collected</small>
              <strong>{money(data.summary.collectedCents)}</strong>
            </div>
            <div>
              <small>Balance</small>
              <strong>{money(data.summary.balanceCents)}</strong>
            </div>
          </div>
          <InvoiceWeeklyChart weekly={data.weekly} />
          {!data.rows.length ? (
            <Empty title="No invoices" text="No invoices match these filters." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Invoice #</th>
                    {columns.map((key) => (
                      <th scope="col" key={key} className={MONEY_COLUMNS[key] ? 'numeric' : undefined}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/invoices/${row.id}`}>
                          #{row.number}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td
                          key={key}
                          className={MONEY_COLUMNS[key] ? 'numeric' : key === 'lineItems' ? 'report-wrap' : undefined}
                        >
                          {cell(row, key)}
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
