'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3 } from 'lucide-react';
import { ariaSort, nextSort, sortRows, type SortState } from '@/lib/report-sort';
import { companyDateKey, money, type Client, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  communicationHref,
  communicationTitle,
  type Communication,
  type CommunicationReference,
} from '@/lib/client-communications';
import {
  balancePresets,
  balanceQuery,
  CLIENT_MONEY_COLUMNS,
  clientDefaultColumns,
  clientsReportQuery,
  communicationPresets,
  communicationRange,
  communicationsPath,
  conversionLabel,
  COSTING_MONEY_COLUMNS,
  csvPath,
  customProblem,
  DATE_COLUMNS,
  dateFields,
  JOB_DATE_COLUMNS,
  JOB_MONEY_COLUMNS,
  leadSourcePresets,
  MONEY_COLUMNS,
  oneOffDateFields,
  oneOffDefaultColumns,
  oneOffJobsQuery,
  productivityDefaultColumns,
  productivityPath,
  productivityPresets,
  profitPercentLabel,
  QUOTE_DATE_COLUMNS,
  QUOTE_MONEY_COLUMNS,
  quoteDateFields,
  quoteDefaultColumns,
  quotesQuery,
  quoteStatuses,
  rangeFor,
  rangePresets,
  recurringDefaultColumns,
  recurringJobsQuery,
  reportQuery,
  requestDateFields,
  requestDefaultColumns,
  requestsQuery,
  requestStatuses,
  statusGroups,
  trackedLabel,
  visibleColumns,
  VISIT_MONEY_COLUMNS,
  visitDefaultColumns,
  visitsQuery,
  type BalanceShow,
  type ClientLeadSourceFilter,
  type ClientReportStatus,
  type CommunicationPreset,
  type InvoiceDateField,
  type OneOffDateField,
  type QuoteDateField,
  type QuoteStatus,
  type RangePreset,
  type RecurringActive,
  type RecurringBilling,
  type RequestDateField,
  type RequestStatus,
  type StatusGroup,
  type VisitCompleted,
  type VisitDateMode,
} from '@/lib/invoices-report';
type BalancePreset = (typeof balancePresets)[number][0];
type LeadSourcePreset = (typeof leadSourcePresets)[number][0];
import { ChecklistFileDownload } from './checklists/file-download';
import { barHeights } from '@/lib/insights';
import { labelledWeek, weekLabel, weeklyDescription, type InvoiceWeekly } from '@/lib/invoice-weekly';
import { axisMonth, monthLabel, monthlyDescription, rateLabel, type QuoteMonthly } from '@/lib/quote-monthly';
import {
  chartDescription,
  chartLines,
  labelIndexes,
  type ChartView,
  type TimesheetChartData,
} from '@/lib/timesheet-chart';
import {
  transactionDescription,
  transactionLines,
  transactionSeries,
  type TransactionChartData,
} from '@/lib/transaction-chart';
import { Button, Empty, ErrorMessage, Loading, Select } from './ui';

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
const PAGE = 100;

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
 * Two bars a month, with the rate in each month's tooltip and in the description. It follows the date range and the
 * client and salesperson filters, like the figures above it.
 */
function QuoteMonthlyChart({ monthly }: { monthly: QuoteMonthly }) {
  if (!monthly.months.length) return null;
  const { months } = monthly;
  const scale = barHeights(
    months.map((row) => row.sentCents),
    months.map((row) => row.convertedCents),
  );
  const columns = { '--bars': months.length } as CSSProperties;
  return (
    <section className="invoice-weekly quote-monthly" aria-label="Sent and converted by month">
      <div className="invoice-weekly-head">
        <h3>Sent and converted by month</h3>
        <div className="insight-legend">
          <span>
            <i />
            Sent
          </span>
          <span>
            <i className="collected" />
            Converted
          </span>
        </div>
      </div>
      <div
        className="insight-chart"
        style={columns}
        role="img"
        aria-label={`Quotes sent and converted by month. ${monthlyDescription(monthly, money)}`}
      >
        {months.map((row, index) => (
          <div
            key={row.month}
            className="insight-bar"
            title={`${monthLabel(row.month, true)}: ${row.sentCount} sent (${money(row.sentCents)}), ${row.convertedCount} converted (${money(row.convertedCents)}), ${rateLabel(row)}`}
          >
            <span style={{ height: `${scale.bars[index]}%` }} />
            <span className="collected" style={{ height: `${scale.others[index]}%` }} />
          </div>
        ))}
      </div>
      <div className="insight-chart-labels" style={columns} aria-hidden="true">
        {months.map((row, index) => (
          <small key={row.month}>
            {months.length <= 12 || index % Math.ceil(months.length / 12) === 0 ? axisMonth(row.month, index) : ''}
          </small>
        ))}
      </div>
      <p className="invoice-weekly-note">
        Quotes count in the month of their first send, and conversions in the month the job was created; conversions
        without a send can make a month's rate exceed 100%.
        {monthly.omittedMonths > 0 &&
          ` Showing the latest ${months.length} months; ${monthly.omittedMonths} earlier ${monthly.omittedMonths === 1 ? 'month is' : 'months are'} in the totals.`}
      </p>
    </section>
  );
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
type BalanceRow = {
  clientId: string;
  name: string;
  phone: string | null;
  email: string | null;
  invoicedCents: number;
  initialCents?: number;
  writtenOffCents: number;
  paidCents: number;
  balanceCents: number;
};
type BalanceReport = {
  from: string | null;
  to: string | null;
  overview: { owing: { count: number; totalCents: number }; credit: { count: number; totalCents: number } };
  rows: BalanceRow[];
};

/**
 * Which clients owe and which have credit, from the invoices, write-offs and money of the range. Over all time each
 * balance is the one on the client's billing card.
 */
export function ClientBalanceCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const [preset, setPreset] = useState<BalancePreset>('all');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [show, setShow] = useState<BalanceShow>('ALL');
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, 1, custom);
  const query = balanceQuery(show, range);
  const resource = useResource<BalanceReport>(problem ? null : `reports/client-balances${query}`, refresh);
  const data = resource.data;
  const fileName = `client-balances-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client balances</h2>
          <p>
            Clients who owe and clients with credit, from the invoices sent, bad debt written off and money received in
            the period.
          </p>
        </div>
        <div className="action-group">
          <ChecklistFileDownload
            path={`reports/client-balances/csv${query}`}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select aria-label="Show" value={show} onChange={(event) => setShow(event.target.value as BalanceShow)}>
          <option value="ALL">All clients with activity</option>
          <option value="OWING">Owing</option>
          <option value="CREDIT">With credit</option>
        </Select>
        <Select
          aria-label="Balance period"
          value={preset}
          onChange={(event) => setPreset(event.target.value as BalancePreset)}
        >
          {balancePresets.map(([key, text]) => (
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
      ) : (
        <>
          <div className="report-summary report-summary-two" role="group" aria-label="Overview">
            <div>
              <small>Clients owing</small>
              <strong>{data.overview.owing.count}</strong>
              <small>{money(data.overview.owing.totalCents)} owed</small>
            </div>
            <div>
              <small>Clients with credit</small>
              <strong>{data.overview.credit.count}</strong>
              <small>{money(data.overview.credit.totalCents)} credit</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No balances" text="No client had invoices, write-offs or payments in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Client</th>
                    <th scope="col" className="numeric">
                      Balance
                    </th>
                    <th scope="col" className="numeric">
                      Paid to date
                    </th>
                    <th scope="col" className="numeric">
                      Invoiced
                    </th>
                    <th scope="col" className="numeric">
                      Initial balance
                    </th>
                    <th scope="col" className="numeric">
                      Written off
                    </th>
                    <th scope="col">Phone</th>
                    <th scope="col">Email</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr key={row.clientId}>
                      <td>
                        <Link className="subtitle-link" href={`/clients/${row.clientId}`}>
                          {row.name}
                        </Link>
                      </td>
                      <td className="numeric">
                        {row.balanceCents < 0 ? `${money(-row.balanceCents)} credit` : money(row.balanceCents)}
                      </td>
                      <td className="numeric">{money(row.paidCents)}</td>
                      <td className="numeric">{money(row.invoicedCents)}</td>
                      <td className="numeric">{money(row.initialCents ?? 0)}</td>
                      <td className="numeric">{money(row.writtenOffCents)}</td>
                      <td>{row.phone ?? ''}</td>
                      <td>{row.email ?? ''}</td>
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
type ItemUse = {
  quotedCount: number;
  quotedCents: number;
  jobCount: number;
  jobCents: number;
  invoicedCount: number;
  invoicedCents: number;
};
type ProductsReport = {
  from: string | null;
  to: string | null;
  columns?: { key: string; label: string }[];
  totals: ItemUse;
  rows: ({ key: string; name: string; type: string | null; inCatalog: boolean } & ItemUse)[];
};

/**
 * How often each item was used on sent quotes, scheduled jobs and sent invoices in the period, with the quoted,
 * scheduled and invoiced amounts.
 */
export function ProductsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<RangePreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = range.from && range.to ? `?from=${range.from}&to=${range.to}` : '';
  const resource = useResource<ProductsReport>(problem ? null : `reports/products-services${query}`, refresh);
  const data = resource.data;
  // Chosen columns; the choice is kept in this browser.
  const [chosen, choose] = useChosenColumns('open-fieldwork.productsReport.columns');
  const [picking, setPicking] = useState(false);
  const columns = data?.columns ? visibleColumns(chosen, data.columns, productDefaultColumns) : productDefaultColumns;
  const fileName = `products-and-services-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/products-services/csv${query}${keys ? `${query ? '&' : '?'}columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  const type = (row: ProductsReport['rows'][number]) =>
    row.type === 'PRODUCT' ? 'Product' : row.type === 'SERVICE' ? 'Service' : 'Not in catalog';
  const productCell = (row: Record<string, unknown>, key: string) =>
    key === 'type'
      ? type(row as ProductsReport['rows'][number])
      : key === 'inCatalog'
        ? row.inCatalog
          ? 'Yes'
          : 'No'
        : key.endsWith('Cents')
          ? money(row[key] as number)
          : String(row[key] ?? '');
  const productLabel = (key: string) => data?.columns?.find((column) => column.key === key)?.label ?? key;
  const productNumeric = (key: string) => key !== 'type' && key !== 'inCatalog';
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Products and services</h2>
          <p>
            How often each item was on sent quotes, scheduled jobs and sent invoices, and the amounts. Items are matched
            by name.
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
            Columns <small>Item always shows</small>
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
          aria-label="Products period"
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
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty
          title="No items used"
          text="No sent quote, scheduled job or sent invoice in this period has line items."
        />
      ) : (
        <div className="table-scroll">
          <table className="invoices-report-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                {columns.map((key) => (
                  <th scope="col" key={key} className={productNumeric(key) ? 'numeric' : undefined}>
                    {productLabel(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.key}>
                  <td>{row.name}</td>
                  {columns.map((key) => (
                    <td key={key} className={productNumeric(key) ? 'numeric' : key === 'type' ? 'muted' : undefined}>
                      {productCell(row, key)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="taxation-total">
                <td>Total</td>
                {columns.map((key) => (
                  <td key={key} className={productNumeric(key) ? 'numeric' : undefined}>
                    {productNumeric(key) ? productCell(data.totals, key) : ''}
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
const productDefaultColumns = [
  'type',
  'quotedCount',
  'quotedCents',
  'jobCount',
  'jobCents',
  'invoicedCount',
  'invoicedCents',
];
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
type ReceivableRow = {
  id: string;
  number: number;
  subject: string;
  clientId: string;
  clientName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  issuedDate: string | null;
  dueDate: string | null;
  daysUntilDue: number | null;
  daysLate?: number;
  totalCents: number;
  balanceCents: number;
  bucket: string;
};
type ReceivablesReport = {
  today: string;
  bucket: string | null;
  columns: { key: string; label: string }[];
  categories: { bucket: string; label: string; count: number; balanceCents: number }[];
  rows: ReceivableRow[];
};

/** The columns shown until the viewer chooses: the client's contact details for follow-up, the due date, days and balance. */
const receivableDefaultColumns = ['client', 'clientEmail', 'clientPhone', 'dueDate', 'days', 'balance'];
const receivableNumeric = (key: string) => ['days', 'total', 'balance'].includes(key);

/**
 * Invoices awaiting payment by when they are due, or the late ones by how late. The viewer can add or remove columns
 * and sort by a column header; the choice of columns is kept in this browser, the sort applies to the rows shown (the
 * CSV keeps the report's order).
 */
export function ReceivablesCard({ refresh }: { refresh: number }) {
  const [view, setView] = useState<'PROJECTED' | 'AGED'>('PROJECTED');
  const [bucket, setBucket] = useState('');
  const [chosen, choose] = useChosenColumns('open-fieldwork.receivables.columns');
  const [picking, setPicking] = useState(false),
    [sort, setSort] = useState<SortState>(null);
  const query = bucket ? `?bucket=${bucket}` : '';
  const resource = useResource<ReceivablesReport>(
    `reports/${view === 'AGED' ? 'aged-receivables' : 'projected-income'}${query}`,
    refresh,
  );
  const data = resource.data && (resource.data.bucket ?? '') === bucket ? resource.data : null;
  const choosePeriod = (next: 'PROJECTED' | 'AGED') => {
    setView(next);
    setBucket('');
    setSort(null);
  };
  const columns = data ? visibleColumns(chosen, data.columns, receivableDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const days = (row: ReceivableRow) =>
    view === 'AGED'
      ? `${row.daysLate} ${row.daysLate === 1 ? 'day' : 'days'} late`
      : row.daysUntilDue === null
        ? 'No due date'
        : row.daysUntilDue < 0
          ? `${-row.daysUntilDue} ${row.daysUntilDue === -1 ? 'day' : 'days'} late`
          : row.daysUntilDue === 0
            ? 'Due today'
            : `In ${row.daysUntilDue} ${row.daysUntilDue === 1 ? 'day' : 'days'}`;
  const categoryOrder = (row: ReceivableRow) =>
    data?.categories.findIndex((category) => category.bucket === row.bucket) ?? 0;
  const value = (row: ReceivableRow, key: string): string | number | null => {
    switch (key) {
      case 'number':
        return row.number;
      case 'client':
        return row.clientName;
      case 'days':
        return view === 'AGED' ? (row.daysLate ?? null) : row.daysUntilDue;
      case 'category':
        return categoryOrder(row);
      case 'total':
        return row.totalCents;
      case 'balance':
        return row.balanceCents;
      default: {
        const item = (row as unknown as Record<string, unknown>)[key];
        return typeof item === 'string' || typeof item === 'number' ? item : null;
      }
    }
  };
  const cell = (row: ReceivableRow, key: string) => {
    switch (key) {
      case 'client':
        return row.clientName;
      case 'issuedDate':
        return row.issuedDate ? dateLabel(row.issuedDate, { year: 'numeric' }) : '';
      case 'dueDate':
        return row.dueDate ? dateLabel(row.dueDate, { year: 'numeric' }) : '';
      case 'days':
        return days(row);
      case 'category':
        return data?.categories.find((category) => category.bucket === row.bucket)?.label ?? row.bucket;
      case 'total':
        return money(row.totalCents);
      case 'balance':
        return money(row.balanceCents);
      default: {
        const item = (row as unknown as Record<string, unknown>)[key];
        return item === null || item === undefined || item === '' ? '' : String(item);
      }
    }
  };
  const csv = (keys: string[] | null) =>
    `reports/receivables/csv?view=${view}${bucket ? `&bucket=${bucket}` : ''}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  const fileName = `${view === 'AGED' ? 'aged-receivables' : 'projected-income'}.csv`;
  const header = (key: string, text: string, numeric: boolean) => (
    <th scope="col" key={key} aria-sort={ariaSort(sort, key)} className={numeric ? 'numeric' : undefined}>
      <button type="button" className="sort-header" onClick={() => setSort((current) => nextSort(current, key))}>
        {text}
        {sort?.key === key ? (
          sort.direction === 'asc' ? (
            <ArrowUp size={12} aria-hidden />
          ) : (
            <ArrowDown size={12} aria-hidden />
          )
        ) : (
          <ArrowUpDown size={12} aria-hidden />
        )}
      </button>
    </th>
  );
  const rows = data ? sortRows(data.rows, sort, value) : [];
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>{view === 'AGED' ? 'Aged receivables' : 'Projected income'}</h2>
          <p>
            {view === 'AGED'
              ? 'Late invoices by how late they are, the latest first.'
              : 'Balances of invoices awaiting payment by when they are due, late ones first.'}{' '}
            Choose a column header to sort.
          </p>
        </div>
        <div className="action-group">
          <div className="segmented" role="group" aria-label="Receivables view">
            {(['PROJECTED', 'AGED'] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={view === item ? 'selected' : ''}
                aria-pressed={view === item}
                onClick={() => choosePeriod(item)}
              >
                {item === 'AGED' ? 'Aged receivables' : 'Projected income'}
              </button>
            ))}
          </div>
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
            disabled={!data}
          />
          <ChecklistFileDownload
            path={csv(null)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!data}
          />
        </div>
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
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <div className="report-statuses" role="group" aria-label="Category">
            {data.categories.map((category) => (
              <button
                key={category.bucket}
                type="button"
                aria-pressed={bucket === category.bucket}
                className={bucket === category.bucket ? 'selected' : ''}
                onClick={() => setBucket((current) => (current === category.bucket ? '' : category.bucket))}
              >
                <span>{category.label}</span>
                <strong>{category.count}</strong>
                <small>{money(category.balanceCents)}</small>
              </button>
            ))}
          </div>
          {!rows.length ? (
            <Empty
              title="Nothing awaiting payment"
              text={view === 'AGED' ? 'No invoice is late.' : 'No invoice is awaiting payment.'}
            />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    {header('number', 'Invoice #', false)}
                    {columns.map((key) => header(key, label(key), receivableNumeric(key)))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/invoices/${row.id}`}>
                          #{row.number}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td key={key} className={receivableNumeric(key) ? 'numeric' : undefined}>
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

type QuoteRow = {
  id: string;
  number: number;
  status: QuoteStatus;
  statusLabel: string;
  sentTo: string[];
  jobNumbers: number[];
  custom: Record<string, string | null>;
  subtotalCents: number;
  totalCents: number;
  discountCents: number;
  requiredDepositCents: number;
  collectedDepositCents: number;
} & Record<string, unknown>;
type QuotesReport = {
  from: string | null;
  to: string | null;
  status: QuoteStatus | null;
  columns: { key: string; label: string }[];
  statusCounts: Record<QuoteStatus, { count: number; totalCents: number }>;
  conversion: {
    sentCount: number;
    sentCents: number;
    convertedCount: number;
    convertedCents: number;
    ratePercent: number | null;
    /** By month. */ monthly: QuoteMonthly;
  };
  summary: { count: number; totalCents: number };
  rows: QuoteRow[];
};
const QUOTE_COLUMNS_KEY = 'open-fieldwork.quotesReport.columns';

function quoteCellText(row: QuoteRow, key: string) {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? '';
  if (QUOTE_MONEY_COLUMNS[key]) return money(row[QUOTE_MONEY_COLUMNS[key]]);
  if (QUOTE_DATE_COLUMNS.includes(key)) return row[key] ? dateLabel(String(row[key]), { year: 'numeric' }) : '';
  if (key === 'status') return row.statusLabel;
  if (key === 'sentTo') return row.sentTo.join(', ');
  if (key === 'jobNumbers') return row.jobNumbers.map((number) => `#${number}`).join(', ');
  return row[key] === null || row[key] === undefined ? '' : String(row[key]);
}

/**
 * Every quote with the columns the viewer chooses, filtered by client, salesperson, status
 * and a drafted, approved or converted date, with the status overview and the quotes sent and converted in the range.
 */
export function QuotesReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const team = useResource<User[]>('team');
  const [dateField, setDateField] = useState<QuoteDateField>('DRAFTED');
  const [preset, setPreset] = useState<RangePreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [clientId, setClientId] = useState(''),
    [salespersonId, setSalespersonId] = useState('');
  const [status, setStatus] = useState<QuoteStatus | ''>('');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(QUOTE_COLUMNS_KEY);
      if (saved) setChosen(JSON.parse(saved));
    } catch {
      /* defaults */
    }
  }, []);
  const choose = (keys: string[]) => {
    setChosen(keys);
    try {
      window.localStorage.setItem(QUOTE_COLUMNS_KEY, JSON.stringify(keys));
    } catch {
      /* not kept */
    }
  };
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = quotesQuery({ dateField, clientId, salespersonId, status }, range);
  const resource = useResource<QuotesReport>(problem ? null : `reports/quotes${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, quoteDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `quotes-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/quotes/csv${query}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Quotes</h2>
          <p>
            Every quote with the columns you choose, filtered by client, salesperson, status and a drafted, approved or
            converted date.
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
        <Select aria-label="Quote client" value={clientId} onChange={(event) => setClientId(event.target.value)}>
          <option value="">All clients</option>
          {clients.data?.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Salesperson"
          value={salespersonId}
          onChange={(event) => setSalespersonId(event.target.value)}
        >
          <option value="">All salespeople</option>
          {team.data
            ?.filter((member) => member.role !== 'FIELD')
            .map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
        </Select>
        <Select
          aria-label="Quote date"
          value={dateField}
          onChange={(event) => setDateField(event.target.value as QuoteDateField)}
        >
          {quoteDateFields.map((field) => (
            <option key={field.value} value={field.value}>
              {field.label}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Quote date range"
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
            Columns <small>Quote # always shows</small>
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
          <div className="report-summary" role="group" aria-label="Quotes sent and converted">
            <div>
              <small>Quotes sent</small>
              <strong>{data.conversion.sentCount}</strong>
              <small>{money(data.conversion.sentCents)}</small>
            </div>
            <div>
              <small>Converted</small>
              <strong>{data.conversion.convertedCount}</strong>
              <small>{money(data.conversion.convertedCents)}</small>
            </div>
            <div>
              <small>Conversion rate</small>
              <strong>{conversionLabel(data.conversion.ratePercent)}</strong>
              <small>Converted ÷ sent in the period</small>
            </div>
            <div>
              <small>Quotes listed</small>
              <strong>{data.summary.count}</strong>
              <small>{money(data.summary.totalCents)}</small>
            </div>
          </div>
          <QuoteMonthlyChart monthly={data.conversion.monthly} />
          <div className="report-statuses" role="group" aria-label="Quote status">
            {quoteStatuses.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={status === item.value}
                className={status === item.value ? 'selected' : ''}
                onClick={() => setStatus((current) => (current === item.value ? '' : item.value))}
              >
                <span>{item.label}</span>
                <strong>{data.statusCounts[item.value].count}</strong>
                <small>{money(data.statusCounts[item.value].totalCents)}</small>
              </button>
            ))}
          </div>
          {!data.rows.length ? (
            <Empty title="No quotes" text="No quotes match these filters." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Quote #</th>
                    {columns.map((key) => (
                      <th scope="col" key={key} className={QUOTE_MONEY_COLUMNS[key] ? 'numeric' : undefined}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/quotes/${row.id}`}>
                          #{row.number}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td
                          key={key}
                          className={
                            QUOTE_MONEY_COLUMNS[key] ? 'numeric' : key === 'lineItems' ? 'report-wrap' : undefined
                          }
                        >
                          {quoteCellText(row, key)}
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

type RequestRow = {
  id: string;
  status: RequestStatus;
  statusLabel: string;
  requestedOn: string | null;
  assignedTo: string[];
  quoteNumbers: number[];
  jobNumbers: number[];
  answers: Record<string, string>;
} & Record<string, unknown>;
type RequestsReport = {
  columns: { key: string; label: string }[];
  statusCounts: Record<RequestStatus, number>;
  rows: RequestRow[];
};
const REQUEST_COLUMNS_KEY = 'open-fieldwork.requestsReport.columns';

function requestCellText(row: RequestRow, key: string) {
  if (key.startsWith('question:')) return row.answers[key.slice(9)] ?? '';
  if (key === 'createdDate') return row.createdDate ? dateLabel(String(row.createdDate), { year: 'numeric' }) : '';
  if (key === 'assessment')
    return /^\d{4}-\d{2}-\d{2}$/.test(String(row.assessment))
      ? dateLabel(String(row.assessment), { year: 'numeric' })
      : String(row.assessment);
  if (key === 'status') return row.statusLabel;
  if (key === 'assignedTo') return row.assignedTo.join(', ');
  if (key === 'quoteNumbers') return row.quoteNumbers.map((number) => `#${number}`).join(', ');
  if (key === 'jobNumbers') return row.jobNumbers.map((number) => `#${number}`).join(', ');
  return row[key] === null || row[key] === undefined ? '' : String(row[key]);
}

/**
 * Every request with the columns the viewer chooses (request form answers included),
 * filtered by client, status and a created or assessment date, with a status overview.
 */
export function RequestsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const [dateField, setDateField] = useState<RequestDateField>('CREATED');
  const [preset, setPreset] = useState<RangePreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [clientId, setClientId] = useState('');
  const [status, setStatus] = useState<RequestStatus | ''>('');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(REQUEST_COLUMNS_KEY);
      if (saved) setChosen(JSON.parse(saved));
    } catch {
      /* defaults */
    }
  }, []);
  const choose = (keys: string[]) => {
    setChosen(keys);
    try {
      window.localStorage.setItem(REQUEST_COLUMNS_KEY, JSON.stringify(keys));
    } catch {
      /* not kept */
    }
  };
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = requestsQuery({ dateField, clientId, status }, range);
  const resource = useResource<RequestsReport>(problem ? null : `reports/requests${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, requestDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `requests-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/requests/csv${query}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Requests</h2>
          <p>
            Every request with the columns you choose, including answers to your request form questions, filtered by
            client, status and a created or assessment date.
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
        <Select aria-label="Request client" value={clientId} onChange={(event) => setClientId(event.target.value)}>
          <option value="">All clients</option>
          {clients.data?.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Request date"
          value={dateField}
          onChange={(event) => setDateField(event.target.value as RequestDateField)}
        >
          {requestDateFields.map((field) => (
            <option key={field.value} value={field.value}>
              {field.label}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Request date range"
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
            Columns <small>Requested on always shows</small>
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
          <div className="report-statuses" role="group" aria-label="Request status">
            {requestStatuses.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={status === item.value}
                className={status === item.value ? 'selected' : ''}
                onClick={() => setStatus((current) => (current === item.value ? '' : item.value))}
              >
                <span>{item.label}</span>
                <strong>{data.statusCounts[item.value]}</strong>
              </button>
            ))}
          </div>
          {!data.rows.length ? (
            <Empty title="No requests" text="No requests match these filters." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Requested on</th>
                    {columns.map((key) => (
                      <th scope="col" key={key}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/requests/${row.id}`}>
                          {row.requestedOn ? dateLabel(row.requestedOn, { year: 'numeric' }) : 'Request'}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td key={key}>{requestCellText(row, key)}</td>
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

type VisitReportRow = {
  id: string;
  jobId: string;
  jobNumber: number;
  date: string | null;
  anytime: boolean;
  completed: boolean;
  assignedTo: string[];
  oneOffCents: number | null;
  visitBasedCents: number | null;
  scheduledHours: number | null;
  trackedSeconds: number;
  custom: Record<string, string | null>;
} & Record<string, unknown>;
type VisitsReport = {
  columns: { key: string; label: string }[];
  totals: { oneOffCents: number; recurringCents: number; totalCents: number; visits: number };
  rows: VisitReportRow[];
};
const VISIT_COLUMNS_KEY = 'open-fieldwork.visitsReport.columns';

function visitCellText(row: VisitReportRow, key: string) {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? '';
  if (VISIT_MONEY_COLUMNS[key]) {
    const cents = row[VISIT_MONEY_COLUMNS[key]];
    return cents === null ? '' : money(cents);
  }
  if (key === 'date')
    return row.date ? `${dateLabel(row.date, { year: 'numeric' })}${row.anytime ? ' · Anytime' : ''}` : 'Unscheduled';
  if (key === 'completed') return row.completed ? 'Yes' : 'No';
  if (key === 'assignedTo') return row.assignedTo.join(', ');
  if (key === 'scheduledDuration') return row.scheduledHours === null ? '' : String(row.scheduledHours);
  if (key === 'timeTracked') return trackedLabel(row.trackedSeconds);
  return row[key] === null || row[key] === undefined ? '' : String(row[key]);
}

/**
 * Visits that start in the period, or unscheduled ones, with the columns the viewer chooses,
 * filtered by client, line item, completion and assignee, with one-off, recurring per-visit and overall totals.
 */
export function VisitsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const team = useResource<User[]>('team');
  const products = useResource<{ id: string; name: string; active?: boolean }[]>('products');
  const [dateMode, setDateMode] = useState<VisitDateMode>('START');
  const [preset, setPreset] = useState<RangePreset>('this_week');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [clientId, setClientId] = useState(''),
    [item, setItem] = useState(''),
    [assignedTo, setAssignedTo] = useState('');
  const [completed, setCompleted] = useState<VisitCompleted>('ALL');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(VISIT_COLUMNS_KEY);
      if (saved) setChosen(JSON.parse(saved));
    } catch {
      /* defaults */
    }
  }, []);
  const choose = (keys: string[]) => {
    setChosen(keys);
    try {
      window.localStorage.setItem(VISIT_COLUMNS_KEY, JSON.stringify(keys));
    } catch {
      /* not kept */
    }
  };
  const problem = dateMode === 'START' ? customProblem(preset, custom) : null;
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const query = visitsQuery({ dateMode, clientId, item, completed, assignedTo }, range);
  const resource = useResource<VisitsReport>(problem ? null : `reports/visits${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  const columns = data ? visitVisibleColumns(chosen, data.columns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `visits-${dateMode === 'UNSCHEDULED' ? 'unscheduled' : range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const csv = (keys: string[] | null) =>
    `reports/visits/csv${query}${keys ? `&columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Visits</h2>
          <p>
            Visits that start in the period, or unscheduled ones, with the columns you choose, filtered by client, line
            item, completion and team member.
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
          aria-label="Visit dates"
          value={dateMode}
          onChange={(event) => setDateMode(event.target.value as VisitDateMode)}
        >
          <option value="START">Start within</option>
          <option value="UNSCHEDULED">Unscheduled</option>
        </Select>
        {dateMode === 'START' && (
          <Select
            aria-label="Visit date range"
            value={preset}
            onChange={(event) => setPreset(event.target.value as RangePreset)}
          >
            {rangePresets.map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </Select>
        )}
        {dateMode === 'START' &&
          (preset === 'custom' ? (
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
          ))}
        <Select aria-label="Visit client" value={clientId} onChange={(event) => setClientId(event.target.value)}>
          <option value="">All clients</option>
          {clients.data?.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Line item" value={item} onChange={(event) => setItem(event.target.value)}>
          <option value="">All line items</option>
          {products.data?.map((product) => (
            <option key={product.id} value={product.name}>
              {product.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Completed"
          value={completed}
          onChange={(event) => setCompleted(event.target.value as VisitCompleted)}
        >
          <option value="ALL">All visits</option>
          <option value="YES">Completed</option>
          <option value="NO">Not completed</option>
        </Select>
        <Select aria-label="Assigned to" value={assignedTo} onChange={(event) => setAssignedTo(event.target.value)}>
          <option value="">Anyone</option>
          <option value="UNASSIGNED">Unassigned</option>
          {team.data
            ?.filter((member) => member.active !== false)
            .map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
        </Select>
      </div>
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Job # always shows</small>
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
          <div className="report-summary" role="group" aria-label="Visit totals">
            <div>
              <small>One-off jobs</small>
              <strong>{money(data.totals.oneOffCents)}</strong>
              <small>Whole jobs with a visit here</small>
            </div>
            <div>
              <small>Recurring jobs</small>
              <strong>{money(data.totals.recurringCents)}</strong>
              <small>Per-visit billing</small>
            </div>
            <div>
              <small>Total</small>
              <strong>{money(data.totals.totalCents)}</strong>
              <small>Not changed by the client filter</small>
            </div>
            <div>
              <small>Visits</small>
              <strong>{data.totals.visits}</strong>
              <small>{data.rows.length} listed</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No visits" text="No visits match these filters." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Job #</th>
                    {columns.map((key) => (
                      <th scope="col" key={key} className={VISIT_MONEY_COLUMNS[key] ? 'numeric' : undefined}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/jobs/${row.jobId}`}>
                          #{row.jobNumber}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td
                          key={key}
                          className={
                            VISIT_MONEY_COLUMNS[key] ? 'numeric' : key === 'lineItems' ? 'report-wrap' : undefined
                          }
                        >
                          {visitCellText(row, key)}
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
const visitVisibleColumns = (chosen: string[] | null, available: { key: string }[]) =>
  visibleColumns(chosen, available, visitDefaultColumns);

type JobCosting = {
  expensesCents: number;
  trackedSeconds: number;
  laborCents: number;
  lineItemCostCents: number;
  totalCostCents: number;
  profitCents: number;
  revenueCents: number;
  profitPercent: number | null;
};
type JobReportRow = {
  id: string;
  jobNumber: number;
  visitsAssignedTo: string[];
  invoiceNumbers: number[];
  quoteNumber?: number | null;
  onlineBooking?: boolean;
  costing?: JobCosting;
  custom: Record<string, string | null>;
} & Record<string, unknown>;
type JobsReport<Summary> = {
  costing?: boolean;
  columns: { key: string; label: string }[];
  summary: Summary;
  rows: JobReportRow[];
};

function jobCellText(row: JobReportRow, key: string) {
  if (key.startsWith('custom:')) return row.custom[key.slice(7)] ?? '';
  if (JOB_MONEY_COLUMNS[key]) {
    const cents = row[JOB_MONEY_COLUMNS[key]];
    return typeof cents === 'number' ? money(cents) : '';
  }
  if (COSTING_MONEY_COLUMNS[key]) return row.costing ? money(row.costing[COSTING_MONEY_COLUMNS[key]]) : '';
  if (key === 'profitPercent') return row.costing ? profitPercentLabel(row.costing.profitPercent) : '';
  if (key === 'timeTracked') return row.costing ? trackedLabel(row.costing.trackedSeconds) : '';
  if (JOB_DATE_COLUMNS.includes(key))
    return typeof row[key] === 'string' ? dateLabel(row[key] as string, { year: 'numeric' }) : '';
  if (key === 'visitsAssignedTo') return row.visitsAssignedTo.join(', ');
  if (key === 'invoiceNumbers') return row.invoiceNumbers.map((number) => `#${number}`).join(', ');
  if (key === 'quoteNumber') return row.quoteNumber ? `#${row.quoteNumber}` : '';
  if (key === 'onlineBooking') return row.onlineBooking ? 'Yes' : 'No';
  return row[key] === null || row[key] === undefined ? '' : String(row[key]);
}
const jobNumeric = (key: string) =>
  !!JOB_MONEY_COLUMNS[key] ||
  !!COSTING_MONEY_COLUMNS[key] ||
  ['profitPercent', 'timeTracked', 'completedVisits', 'invoiceCount'].includes(key);

/** Column choice kept per report in this browser. */
function useChosenColumns(storageKey: string) {
  const [chosen, setChosen] = useState<string[] | null>(null);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved) setChosen(JSON.parse(saved));
    } catch {
      /* defaults */
    }
  }, [storageKey]);
  const choose = (keys: string[]) => {
    setChosen(keys);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(keys));
    } catch {
      /* not kept */
    }
  };
  return [chosen, choose] as const;
}

function JobsTable({
  data,
  columns,
  shown,
  setShown,
}: {
  data: JobsReport<unknown>;
  columns: string[];
  shown: number;
  setShown: (update: (count: number) => number) => void;
}) {
  const label = (key: string) => data.columns.find((column) => column.key === key)?.label ?? key;
  if (!data.rows.length) return <Empty title="No jobs" text="No jobs match these filters." />;
  return (
    <>
      <div className="table-scroll">
        <table className="invoices-report-table">
          <thead>
            <tr>
              <th scope="col">Job #</th>
              {columns.map((key) => (
                <th scope="col" key={key} className={jobNumeric(key) ? 'numeric' : undefined}>
                  {label(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.slice(0, shown).map((row) => (
              <tr key={row.id}>
                <td>
                  <Link className="subtitle-link" href={`/jobs/${row.id}`}>
                    #{row.jobNumber}
                  </Link>
                </td>
                {columns.map((key) => (
                  <td
                    key={key}
                    className={jobNumeric(key) ? 'numeric' : key === 'lineItems' ? 'report-wrap' : undefined}
                  >
                    {jobCellText(row, key)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.rows.length > shown && (
        <div className="report-more">
          <Button type="button" variant="secondary" onClick={() => setShown((count) => count + PAGE)}>
            Show more ({data.rows.length - shown} more)
          </Button>
        </div>
      )}
    </>
  );
}

function ColumnPicker({
  data,
  columns,
  choose,
}: {
  data: JobsReport<unknown>;
  columns: string[];
  choose: (keys: string[]) => void;
}) {
  return (
    <fieldset className="report-columns">
      <legend>
        Columns <small>Job # always shows</small>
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
  );
}

function RangeFields({
  preset,
  setPreset,
  custom,
  setCustom,
  range,
  label,
}: {
  preset: RangePreset;
  setPreset: (value: RangePreset) => void;
  custom: { from: string; to: string };
  setCustom: (update: (current: { from: string; to: string }) => { from: string; to: string }) => void;
  range: { from?: string; to?: string };
  label: string;
}) {
  return (
    <>
      <Select aria-label={label} value={preset} onChange={(event) => setPreset(event.target.value as RangePreset)}>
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
    </>
  );
}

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

type ProductivityRow = {
  userId: string;
  name: string;
  active: boolean;
  visits: number;
  jobRevenueCents: number;
  jobSeconds: number;
  generalSeconds: number;
  totalSeconds: number;
  jobProductivityCents: number | null;
  overallProductivityCents: number | null;
};
type ProductivityReport = {
  columns: { key: string; label: string }[];
  summary: {
    visits: number;
    jobRevenueCents: number;
    unattributedCents: number;
    jobSeconds: number;
    generalSeconds: number;
  };
  rows: ProductivityRow[];
};
const perHourLabel = (cents: number | null) => (cents === null ? '—' : `${money(cents)}/h`);
function productivityCellText(row: ProductivityRow, key: string) {
  switch (key) {
    case 'visits':
      return String(row.visits);
    case 'jobRevenue':
      return money(row.jobRevenueCents);
    case 'jobTime':
      return trackedLabel(row.jobSeconds);
    case 'generalTime':
      return trackedLabel(row.generalSeconds);
    case 'totalTime':
      return trackedLabel(row.totalSeconds);
    case 'jobProductivity':
      return perHourLabel(row.jobProductivityCents);
    case 'overallProductivity':
      return perHourLabel(row.overallProductivityCents);
    default:
      return '';
  }
}

/**
 * Each team member's visits, job revenue (split by the time each tracked on a visit) and tracked time for visits in
 * the period, with revenue per hour.
 */
export function TeamProductivityCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<RangePreset>('last_30_days');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [chosen, choose] = useChosenColumns('open-fieldwork.teamProductivity.columns');
  const [picking, setPicking] = useState(false);
  const problem = customProblem(preset, custom);
  const range = rangeFor(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const resource = useResource<ProductivityReport>(
    problem ? null : productivityPath('reports/team-productivity', range),
    refresh,
  );
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, productivityDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `team-productivity-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Team productivity</h2>
          <p>
            Each team member&apos;s visits, job revenue and tracked time for visits in the period. Revenue on a visit is
            split by the time each assignee tracked on it, or equally when nobody did.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={productivityPath('reports/team-productivity/csv', range, columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Visit dates"
          value={preset}
          onChange={(event) => setPreset(event.target.value as RangePreset)}
        >
          {productivityPresets.map(([key, text]) => (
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
            Columns <small>Name always shows</small>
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
          <div className="report-summary" role="group" aria-label="Team productivity totals">
            <div>
              <small>Visits</small>
              <strong>{data.summary.visits}</strong>
              <small>In the period</small>
            </div>
            <div>
              <small>Job revenue</small>
              <strong>{money(data.summary.jobRevenueCents)}</strong>
              <small>Shared among assignees</small>
            </div>
            <div>
              <small>Not attributed</small>
              <strong>{money(data.summary.unattributedCents)}</strong>
              <small>On visits nobody was assigned to</small>
            </div>
            <div>
              <small>Time tracked</small>
              <strong>{trackedLabel(data.summary.jobSeconds + data.summary.generalSeconds)}</strong>
              <small>{trackedLabel(data.summary.jobSeconds)} on jobs</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No team members" text="Nobody has visits or time in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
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
                          {productivityCellText(row, key)}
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

type ReengagementRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  billingAddress: string | null;
  lastJobClosedDate: string;
};
type ReengagementReport = { since: string; columns: { key: string; label: string }[]; rows: ReengagementRow[] };

/** Clients whose last closed job closed more than 12 months ago. */
export function ReengagementCard({ refresh }: { refresh: number }) {
  const resource = useResource<ReengagementReport>('reports/client-reengagement', refresh);
  const [chosen, choose] = useChosenColumns('open-fieldwork.reengagementReport.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const data = resource.data;
  const columns = data
    ? visibleColumns(
        chosen,
        data.columns,
        data.columns.map((column) => column.key),
      )
    : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const cell = (row: ReengagementRow, key: string) =>
    key === 'lastJobClosedDate'
      ? dateLabel(row.lastJobClosedDate, { year: 'numeric' })
      : (row[key as keyof ReengagementRow] ?? '—');
  const csv = (keys: string[] | null) =>
    `reports/client-reengagement/csv${keys ? `?columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client re-engagement</h2>
          <p>
            Clients whose last closed job closed more than 12 months ago
            {data ? ` (before ${dateLabel(data.since, { year: 'numeric' })})` : ''}, most recent first, to win them
            back.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={csv(columns)}
            fileName="client-re-engagement.csv"
            label="Export CSV"
            type="text/csv"
            disabled={!data}
          />
          <ChecklistFileDownload
            path={csv(null)}
            fileName="client-re-engagement.csv"
            label="Export all columns"
            type="text/csv"
            disabled={!data}
          />
        </div>
      </div>
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Name always shows</small>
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
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty
          title="No clients to re-engage"
          text="Every client with a closed job had one closed in the last 12 months."
        />
      ) : (
        <>
          <div className="table-scroll">
            <table className="invoices-report-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  {columns.map((key) => (
                    <th scope="col" key={key}>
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
                        {row.name}
                      </Link>
                    </td>
                    {columns.map((key) => (
                      <td key={key} className={key === 'billingAddress' ? 'report-wrap' : undefined}>
                        {cell(row, key)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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

type DeleteLogRow = {
  id: string;
  type: string;
  title: string | null;
  client: string | null;
  deletedBy: string | null;
  deletedAt: string;
  deletedOn: string;
};
type DeleteLog = { total: number; truncated: boolean; rows: DeleteLogRow[] };

/** What was deleted, from which client, by whom and when, newest first. */
export function DeleteLogCard({ refresh }: { refresh: number }) {
  const team = useResource<User[]>('team');
  const [userId, setUserId] = useState('');
  const [shown, setShown] = useState(PAGE);
  const query = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const resource = useResource<DeleteLog>(`reports/delete-log${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Delete log</h2>
          <p>
            Clients, properties, jobs, visits and other records deleted from Open Fieldwork, newest first. Quotes,
            invoices and requests are archived or voided instead, so they never appear here.
          </p>
        </div>
        <div className="action-group">
          <ChecklistFileDownload
            path={`reports/delete-log/csv${query}`}
            fileName="delete-log.csv"
            label="Export CSV"
            type="text/csv"
            disabled={!data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select aria-label="Deleted by" value={userId} onChange={(event) => setUserId(event.target.value)}>
          <option value="">Everyone</option>
          {team.data?.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
              {member.active === false ? ' (deactivated)' : ''}
            </option>
          ))}
        </Select>
        {data && (
          <span className="muted">
            {data.truncated
              ? `Latest ${data.rows.length.toLocaleString()} of ${data.total.toLocaleString()} deletions`
              : `${data.total.toLocaleString()} ${data.total === 1 ? 'deletion' : 'deletions'}`}
          </span>
        )}
      </div>
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty title="No deletions recorded" text="Records deleted from Open Fieldwork will appear here." />
      ) : (
        <>
          <div className="table-scroll">
            <table className="invoices-report-table">
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Title</th>
                  <th scope="col">Client</th>
                  <th scope="col">Deleted by</th>
                  <th scope="col">Deleted on</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.slice(0, shown).map((row) => (
                  <tr key={row.id}>
                    <td>{row.type}</td>
                    <td className="report-wrap">{row.title ?? '—'}</td>
                    <td>{row.client ?? '—'}</td>
                    <td>{row.deletedBy ?? '—'}</td>
                    <td>{dateLabel(row.deletedOn, { year: 'numeric' })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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

type ContactRow = {
  id: string;
  name: string;
  lead: string;
  phone: string | null;
  email: string | null;
  billingAddress: string | null;
  createdDate: string;
  leadSource: string | null;
};
type PropertyRow = {
  id: string;
  clientId: string;
  clientName: string;
  propertyName: string;
  street: string;
  city: string | null;
  postalCode: string | null;
  taxName: string | null;
  taxRate: string | null;
};
type ContactInfoReport<Row> = {
  asOf?: string;
  columns: { key: string; label: string }[];
  summary: Record<string, number>;
  rows: Row[];
};

/**
 * Every active client with its contact details and lead state, or every property with its address and tax, with the
 * columns the viewer chooses.
 */
export function ContactInfoCard({ refresh }: { refresh: number }) {
  const [view, setView] = useState<'contacts' | 'properties'>('contacts');
  const contacts = useResource<ContactInfoReport<ContactRow>>(
    view === 'contacts' ? 'reports/client-contacts' : null,
    refresh,
  );
  const properties = useResource<ContactInfoReport<PropertyRow>>(
    view === 'properties' ? 'reports/properties' : null,
    refresh,
  );
  const [chosenContacts, chooseContacts] = useChosenColumns('open-fieldwork.clientContacts.columns');
  const [chosenProperties, chooseProperties] = useChosenColumns('open-fieldwork.propertyList.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [view]);
  const resource = view === 'contacts' ? contacts : properties;
  const data = resource.data as ContactInfoReport<Record<string, unknown> & { id: string }> | undefined;
  const chosen = view === 'contacts' ? chosenContacts : chosenProperties,
    choose = view === 'contacts' ? chooseContacts : chooseProperties;
  // The billing address stays hidden until it is chosen.
  const defaults = data ? data.columns.map((column) => column.key).filter((key) => key !== 'billingAddress') : [];
  const columns = data ? visibleColumns(chosen, data.columns, defaults) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const path = view === 'contacts' ? 'reports/client-contacts' : 'reports/properties';
  const fileName = view === 'contacts' ? 'client-contact-info.csv' : 'property-list.csv';
  const csv = (keys: string[] | null) => `${path}/csv${keys ? `?columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  const cell = (row: Record<string, unknown>, key: string) =>
    key === 'createdDate'
      ? dateLabel(String(row.createdDate), { year: 'numeric' })
      : key === 'taxRate' && row.taxRate !== null
        ? `${row.taxRate}%`
        : row[key] === null || row[key] === undefined
          ? '—'
          : String(row[key]);
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client contact info</h2>
          <p>
            Every active client with its contact details and whether it is still a lead, or every property with its
            address and tax.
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
            disabled={!data}
          />
          <ChecklistFileDownload
            path={csv(null)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Show"
          value={view}
          onChange={(event) => setView(event.target.value as 'contacts' | 'properties')}
        >
          <option value="contacts">Contact info</option>
          <option value="properties">Properties</option>
        </Select>
        {data && (
          <span className="muted">
            {view === 'contacts'
              ? `${data.summary.clients} clients, ${data.summary.leads} ${data.summary.leads === 1 ? 'lead' : 'leads'}`
              : `${data.summary.properties} properties`}
          </span>
        )}
      </div>
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>{view === 'contacts' ? 'Contact' : 'Client name'} always shows</small>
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
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty
          title={view === 'contacts' ? 'No clients' : 'No properties'}
          text={
            view === 'contacts' ? 'Active clients will appear here.' : 'Properties of active clients will appear here.'
          }
        />
      ) : (
        <>
          <div className="table-scroll">
            <table className="invoices-report-table">
              <thead>
                <tr>
                  <th scope="col">{view === 'contacts' ? 'Contact' : 'Client name'}</th>
                  {columns.map((key) => (
                    <th scope="col" key={key} className={key === 'taxRate' ? 'numeric' : undefined}>
                      {view === 'contacts' && key === 'lead' && data.asOf
                        ? `Lead (as of ${new Date(data.asOf).toLocaleString()})`
                        : label(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.slice(0, shown).map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link
                        className="subtitle-link"
                        href={`/clients/${view === 'contacts' ? row.id : String(row.clientId)}`}
                      >
                        {String(view === 'contacts' ? row.name : row.clientName)}
                      </Link>
                    </td>
                    {columns.map((key) => (
                      <td
                        key={key}
                        className={key === 'taxRate' ? 'numeric' : key === 'billingAddress' ? 'report-wrap' : undefined}
                      >
                        {cell(row, key)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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

type CommunicationReportRow = {
  id: string;
  clientId: string;
  clientName: string;
  via: string;
  outboxType: string;
  type: string;
  status: string;
  requestedAt: string;
  sentAt: string | null;
  sentDate: string | null;
  to: string[];
  subject: string | null;
  reference: CommunicationReference;
};
type CommunicationsReport = {
  truncated: boolean;
  columns: { key: string; label: string }[];
  summary: { messages: number; sent: number; notSent: number; failed: number };
  rows: CommunicationReportRow[];
};
const communicationDefaultColumns = ['sentDate', 'to', 'subject', 'status', 'type'];

/**
 * Every email Open Fieldwork queued for a client in the period, with its recipients, subject, status and type. Open
 * Fieldwork sends email only and does not track opens.
 */
export function ClientCommunicationsCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<CommunicationPreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [chosen, choose] = useChosenColumns('open-fieldwork.clientCommunications.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const problem = preset === 'custom' ? customProblem('custom', custom) : null;
  const range = communicationRange(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const path = communicationsPath('reports/client-communications', range);
  const resource = useResource<CommunicationsReport>(problem ? null : path, refresh);
  useEffect(() => setShown(PAGE), [path]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, communicationDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `client-communications-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const cell = (row: CommunicationReportRow, key: string) => {
    if (key === 'sentDate') return row.sentDate ? dateLabel(row.sentDate, { year: 'numeric' }) : '—';
    if (key === 'requestedAt') return new Date(row.requestedAt).toLocaleString();
    if (key === 'to') return row.to.join(', ') || '—';
    if (key === 'subject') {
      const item = { type: row.outboxType, reference: row.reference } as unknown as Communication;
      const href = communicationHref(item);
      const text = row.subject ?? communicationTitle(item);
      return href ? (
        <Link className="subtitle-link" href={href}>
          {text}
        </Link>
      ) : (
        text
      );
    }
    return String((row as unknown as Record<string, unknown>)[key] ?? '—');
  };
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client communications</h2>
          <p>
            Every email queued for a client in the period, with its recipients, subject and status. Opens are not
            tracked.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={communicationsPath('reports/client-communications/csv', range, columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
          <ChecklistFileDownload
            path={communicationsPath('reports/client-communications/csv', range)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Sent within"
          value={preset}
          onChange={(event) => setPreset(event.target.value as CommunicationPreset)}
        >
          {communicationPresets.map(([key, text]) => (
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
            Columns <small>Client name always shows</small>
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
          <div className="report-summary" role="group" aria-label="Communication totals">
            <div>
              <small>Emails</small>
              <strong>{data.summary.messages}</strong>
              <small>{data.truncated ? 'Latest 5,000 shown' : 'In the period'}</small>
            </div>
            <div>
              <small>Sent</small>
              <strong>{data.summary.sent}</strong>
              <small>Handed to the mail server</small>
            </div>
            <div>
              <small>Not sent</small>
              <strong>{data.summary.notSent}</strong>
              <small>Waiting, or email not set up</small>
            </div>
            <div>
              <small>Failed</small>
              <strong>{data.summary.failed}</strong>
              <small>Gave up after retrying</small>
            </div>
          </div>
          {!data.rows.length ? (
            <Empty title="No emails" text="No client emails were queued in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Client name</th>
                    {columns.map((key) => (
                      <th scope="col" key={key}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/clients/${row.clientId}`}>
                          {row.clientName}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td key={key} className={key === 'to' || key === 'subject' ? 'report-wrap' : undefined}>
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

type TimesheetRow = {
  id: string;
  userId: string;
  name: string;
  date: string;
  startTime: string;
  endTime: string;
  hours: number;
  payable: boolean;
  workingOn: string;
  note: string | null;
  jobId: string | null;
  requestId: string | null;
  clientId: string | null;
  clientName: string | null;
};
type TimesheetsReport = {
  columns: { key: string; label: string }[];
  summary: { entries: number; hours: number; people: { userId: string; name: string; hours: number }[] };
  rows: TimesheetRow[];
  /** The Growth and Cumulative views. */ chart?: TimesheetChartData;
};

/**
 * Two lines of hours, Created and Approved, by day or week; Cumulative is their running total. Drawn as a small SVG
 * chart with the axis top and spaced date labels.
 */
function TimesheetChart({ chart, view }: { chart: TimesheetChartData; view: Exclude<ChartView, 'list'> }) {
  if (!chart.points.length) return <Empty title="No time" text="No finished time entries started in this period." />;
  const width = 640,
    height = 180;
  const lines = chartLines(chart.points, view, width, height);
  const label = (start: string) => dateLabel(start, { month: 'short', day: 'numeric' });
  return (
    <section className="timesheet-chart" aria-label={view === 'growth' ? 'Hours by period' : 'Running total of hours'}>
      <div className="invoice-weekly-head">
        <h3>{view === 'growth' ? `Hours by ${chart.groupBy}` : 'Running total of hours'}</h3>
        <div className="insight-legend">
          <span>
            <i />
            Created
          </span>
          <span>
            <i className="collected" />
            Approved
          </span>
        </div>
      </div>
      <div className="timesheet-chart-frame">
        <div className="timesheet-chart-axis" aria-hidden="true">
          <small>{lines.top} h</small>
          <small>0</small>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={chartDescription(chart, view)}
        >
          <line x1="0" y1={height} x2={width} y2={height} className="timesheet-chart-base" />
          <polyline points={lines.created} className="timesheet-line created" />
          <polyline points={lines.approved} className="timesheet-line approved" />
          {chart.points.map((point, index) => (
            <circle
              key={point.start}
              cx={chart.points.length <= 1 ? width / 2 : (index * width) / (chart.points.length - 1)}
              cy={height - (lines.createdValues[index] / lines.top) * height}
              r="3"
              className="timesheet-dot"
            >
              <title>{`${label(point.start)}${chart.groupBy === 'week' ? ' (week)' : ''}: ${lines.createdValues[index].toFixed(2)} h created, ${lines.approvedValues[index].toFixed(2)} h approved`}</title>
            </circle>
          ))}
        </svg>
      </div>
      <div className="timesheet-chart-labels" aria-hidden="true">
        {labelIndexes(chart.points.length).map((index) => (
          <small
            key={index}
            style={{
              left: `${chart.points.length <= 1 ? 50 : (index * 100) / (chart.points.length - 1)}%`,
              ...(chart.points.length > 1 && index === 0
                ? { transform: 'none' }
                : chart.points.length > 1 && index === chart.points.length - 1
                  ? { transform: 'translateX(-100%)' }
                  : {}),
            }}
          >
            {label(chart.points[index].start)}
          </small>
        ))}
      </div>
      <p className="invoice-weekly-note">
        Created counts every finished entry&apos;s hours on the day it started; Approved, the approved or paid ones.
        {chart.groupBy === 'week' ? ' Weeks start on your week start and are shown by their first day.' : ''}
        {chart.regrouped ? ' The period is long, so it is shown by week.' : ''}
        {chart.omitted > 0
          ? ` Showing the latest ${chart.points.length} weeks; ${chart.omitted} earlier are in the running totals.`
          : ''}
      </p>
    </section>
  );
}

/** Every finished time entry started in the period, with each person's hours. */
export function TimesheetsReportCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<CommunicationPreset>('this_week');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [chosen, choose] = useChosenColumns('open-fieldwork.timesheetsReport.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  // List, Growth or Cumulative, by day or week.
  const [view, setView] = useState<ChartView>('list'),
    [groupBy, setGroupBy] = useState<'day' | 'week'>('day');
  const problem = preset === 'custom' ? customProblem('custom', custom) : null;
  const range = communicationRange(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const listPath = communicationsPath('reports/timesheets', range);
  const path = groupBy === 'week' ? `${listPath}${listPath.includes('?') ? '&' : '?'}groupBy=week` : listPath;
  const resource = useResource<TimesheetsReport>(problem ? null : path, refresh);
  useEffect(() => setShown(PAGE), [listPath]);
  const data = resource.data;
  // The client name stays hidden until it is chosen.
  const columns = data
    ? visibleColumns(
        chosen,
        data.columns,
        data.columns.map((column) => column.key).filter((key) => key !== 'clientName'),
      )
    : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const fileName = `timesheets-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const cell = (row: TimesheetRow, key: string) => {
    if (key === 'date') return dateLabel(row.date, { year: 'numeric' });
    if (key === 'hours') return row.hours.toFixed(2);
    if (key === 'workingOn') {
      const href = row.jobId ? `/jobs/${row.jobId}` : row.requestId ? `/requests/${row.requestId}` : null;
      return href ? (
        <Link className="subtitle-link" href={href}>
          {row.workingOn}
        </Link>
      ) : (
        row.workingOn
      );
    }
    if (key === 'clientName')
      return row.clientId ? (
        <Link className="subtitle-link" href={`/clients/${row.clientId}`}>
          {row.clientName}
        </Link>
      ) : (
        '—'
      );
    const value = (row as unknown as Record<string, unknown>)[key];
    return value === null || value === undefined || value === '' ? '—' : String(value);
  };
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Timesheets</h2>
          <p>
            Every finished time entry started in the period, with each person&apos;s total hours. A running timer
            appears once it is stopped.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={communicationsPath('reports/timesheets/csv', range, columns)}
            fileName={fileName}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem || !data}
          />
          <ChecklistFileDownload
            path={communicationsPath('reports/timesheets/csv', range)}
            fileName={fileName}
            label="Export all columns"
            type="text/csv"
            disabled={!!problem || !data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select
          aria-label="Time started within"
          value={preset}
          onChange={(event) => setPreset(event.target.value as CommunicationPreset)}
        >
          {communicationPresets.map(([key, text]) => (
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
            Columns <small>Name always shows</small>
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
          <div className="report-summary" role="group" aria-label="Hours by person">
            {data.summary.people.slice(0, 7).map((person) => (
              <div key={person.userId}>
                <small>{person.name}</small>
                <strong>{person.hours.toFixed(1)} hours</strong>
              </div>
            ))}
            <div>
              <small>Total hours</small>
              <strong>{data.summary.hours.toFixed(1)} hours</strong>
              <small>
                {data.summary.entries} {data.summary.entries === 1 ? 'entry' : 'entries'}
              </small>
            </div>
          </div>
          <div className="report-views">
            <div className="segmented" role="group" aria-label="Timesheets view">
              {(['list', 'growth', 'cumulative'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={view === item}
                  className={view === item ? 'selected' : ''}
                  onClick={() => setView(item)}
                >
                  {item === 'list' ? 'List' : item === 'growth' ? 'Growth' : 'Cumulative'}
                </button>
              ))}
            </div>
            {view !== 'list' && (
              <div className="segmented" role="group" aria-label="Group hours by">
                {(['day', 'week'] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={groupBy === item}
                    className={groupBy === item ? 'selected' : ''}
                    onClick={() => setGroupBy(item)}
                  >
                    {item === 'day' ? 'Day' : 'Week'}
                  </button>
                ))}
              </div>
            )}
          </div>
          {view !== 'list' ? (
            data.chart && <TimesheetChart chart={data.chart} view={view} />
          ) : !data.rows.length ? (
            <Empty title="No time" text="No finished time entries started in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    {columns.map((key) => (
                      <th scope="col" key={key} className={key === 'hours' ? 'numeric' : undefined}>
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      {columns.map((key) => (
                        <td
                          key={key}
                          className={
                            key === 'hours'
                              ? 'numeric'
                              : key === 'note' || key === 'workingOn'
                                ? 'report-wrap'
                                : undefined
                          }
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
          {view === 'list' && data.rows.length > shown && (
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

type TransactionType = 'ALL' | 'PAID' | 'REFUNDED' | 'INVOICED';
type TransactionRow = {
  id: string;
  kind: string;
  type: string;
  clientId: string;
  clientName: string;
  date: string;
  totalCents: number;
  note: string | null;
  reference: string | null;
  method: string | null;
  invoiceNumbers: number[];
  jobNumbers: number[];
  postalCode: string | null;
  paidLessTaxCents: number | null;
  refundedOn: string | null;
};
type TransactionsReport = {
  chart?: TransactionChartData;
  columns: { key: string; label: string }[];
  overview: {
    paid: { count: number; cents: number };
    refunded: { count: number; cents: number };
    invoiced: { count: number; cents: number };
    balanceCents: number;
  };
  rows: TransactionRow[];
};
const transactionDefaultColumns = [
  'date',
  'type',
  'total',
  'reference',
  'method',
  'jobNumbers',
  'postalCode',
  'paidLessTax',
];
const methodLabels: Record<string, string> = {
  CASH: 'Cash',
  CHECK: 'Check',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  OTHER: 'Other',
};

/** The overview's three figures by day or week. */
function TransactionChart({ chart, view }: { chart: TransactionChartData; view: Exclude<ChartView, 'list'> }) {
  if (!chart.points.length)
    return <Empty title="No transactions" text="Nothing was invoiced, paid or refunded in this period." />;
  const width = 640,
    height = 180;
  const drawn = transactionLines(chart.points, view, width, height);
  const label = (start: string) => dateLabel(start, { month: 'short', day: 'numeric' });
  const x = (index: number) => (chart.points.length <= 1 ? width / 2 : (index * width) / (chart.points.length - 1));
  return (
    <section
      className="timesheet-chart"
      aria-label={view === 'growth' ? 'Transactions by period' : 'Running totals of transactions'}
    >
      <div className="invoice-weekly-head">
        <h3>{view === 'growth' ? `Totals by ${chart.groupBy}` : 'Running totals'}</h3>
        <div className="insight-legend">
          {transactionSeries.map(([series, name]) => (
            <span key={series}>
              <i className={`transaction-key ${series}`} />
              {name}
            </span>
          ))}
        </div>
      </div>
      <div className="timesheet-chart-frame">
        <div className="timesheet-chart-axis" aria-hidden="true">
          <small>{money(drawn.top)}</small>
          <small>0</small>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={transactionDescription(chart, view, money)}
        >
          <line x1="0" y1={height} x2={width} y2={height} className="timesheet-chart-base" />
          {transactionSeries.map(([series]) => (
            <polyline key={series} points={drawn.lines[series]} className={`transaction-line ${series}`} />
          ))}
          {chart.points.map((point, index) => (
            <circle
              key={point.start}
              cx={x(index)}
              cy={height - (drawn.values.paid[index] / drawn.top) * height}
              r="3"
              className="transaction-dot"
            >
              <title>{`${label(point.start)}${chart.groupBy === 'week' ? ' week' : ''}: ${transactionSeries.map(([series, name]) => `${name} ${money(drawn.values[series][index])}`).join(', ')}`}</title>
            </circle>
          ))}
        </svg>
      </div>
      <div className="timesheet-chart-labels" aria-hidden="true">
        {labelIndexes(chart.points.length).map((index) => (
          <small
            key={index}
            style={{
              left: `${chart.points.length <= 1 ? 50 : (index * 100) / (chart.points.length - 1)}%`,
              ...(chart.points.length > 1 && index === 0
                ? { transform: 'none' }
                : chart.points.length > 1 && index === chart.points.length - 1
                  ? { transform: 'translateX(-100%)' }
                  : {}),
            }}
          >
            {label(chart.points[index].start)}
          </small>
        ))}
      </div>
      <p className="invoice-weekly-note">
        Each figure counts every entry in the period on its entry date, whatever type the list shows.
        {chart.groupBy === 'week' ? ' Weeks start on your week start and are shown by their first day.' : ''}
        {chart.regrouped ? ' The period is long, so it is shown by week.' : ''}
        {chart.omitted
          ? ` Only the latest ${chart.points.length} weeks are drawn; the running totals include the earlier ${chart.omitted}.`
          : ''}
      </p>
    </section>
  );
}

/**
 * Invoices issued and money received or refunded in the period, by entry date, with an
 * overview whose figures filter the list. It also has Growth and Cumulative views.
 */
export function TransactionsCard({ refresh }: { refresh: number }) {
  const today = useMemo(() => companyDateKey(new Date()), []);
  const timeSettings = useResource<{ weekStartsOn: number }>('time-settings');
  const [preset, setPreset] = useState<CommunicationPreset>('this_month');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [type, setType] = useState<TransactionType>('ALL');
  const [view, setView] = useState<ChartView>('list'),
    [groupBy, setGroupBy] = useState<'day' | 'week'>('day');
  const [chosen, choose] = useChosenColumns('open-fieldwork.transactions.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const problem = preset === 'custom' ? customProblem('custom', custom) : null;
  const range = communicationRange(preset, today, timeSettings.data?.weekStartsOn ?? 1, custom);
  const base = communicationsPath('reports/transactions', range);
  const path = `${base}${base.includes('?') ? '&' : '?'}type=${type}${groupBy === 'week' ? '&groupBy=week' : ''}`;
  const resource = useResource<TransactionsReport>(problem ? null : path, refresh);
  useEffect(() => setShown(PAGE), [path]);
  const data = resource.data;
  const columns = data ? visibleColumns(chosen, data.columns, transactionDefaultColumns) : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const csv = (keys: string[] | null) => {
    const file = communicationsPath('reports/transactions/csv', range, keys);
    return `${file}${file.includes('?') ? '&' : '?'}type=${type}`;
  };
  const fileName = `transactions-${range.from && range.to ? `${range.from}-to-${range.to}` : 'all-time'}.csv`;
  const cell = (row: TransactionRow, key: string) => {
    switch (key) {
      case 'date':
        return dateLabel(row.date, { year: 'numeric' });
      case 'total':
        return money(row.totalCents);
      case 'paidLessTax':
        return row.paidLessTaxCents === null ? '—' : money(row.paidLessTaxCents);
      case 'method':
        return row.method ? (methodLabels[row.method] ?? row.method) : '—';
      case 'invoiceNumbers':
        return row.invoiceNumbers.map((number) => `#${number}`).join(', ') || '—';
      case 'jobNumbers':
        return row.jobNumbers.map((number) => `#${number}`).join(', ') || '—';
      case 'refundedOn':
        return row.refundedOn ? dateLabel(row.refundedOn, { year: 'numeric' }) : '—';
      default: {
        const value = (row as unknown as Record<string, unknown>)[key];
        return value === null || value === undefined || value === '' ? '—' : String(value);
      }
    }
  };
  const tile = (value: TransactionType, title: string, figure: { count: number; cents: number }) => (
    <button
      key={value}
      type="button"
      aria-pressed={type === value}
      className={type === value ? 'selected' : ''}
      onClick={() => setType((current) => (current === value ? 'ALL' : value))}
    >
      <span>{title}</span>
      <strong>{figure.count}</strong>
      <small>{money(figure.cents)}</small>
    </button>
  );
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Transaction list</h2>
          <p>
            Invoices issued and payments, deposits and refunds recorded in the period, by entry date. Choose a figure to
            list only those.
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
          aria-label="Entry date within"
          value={preset}
          onChange={(event) => setPreset(event.target.value as CommunicationPreset)}
        >
          {communicationPresets.map(([key, text]) => (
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
        {type !== 'ALL' && (
          <Button type="button" variant="ghost" onClick={() => setType('ALL')}>
            Show all types
          </Button>
        )}
      </div>
      {picking && data && (
        <fieldset className="report-columns">
          <legend>
            Columns <small>Client name always shows</small>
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
          <div className="report-statuses" role="group" aria-label="Transaction type">
            {tile('PAID', 'Paid or deposited', data.overview.paid)}
            {tile('REFUNDED', 'Refunded', data.overview.refunded)}
            {tile('INVOICED', 'Invoiced', data.overview.invoiced)}
          </div>
          <div className="report-summary" role="group" aria-label="Balance">
            <div>
              <small>Balance</small>
              <strong>{money(data.overview.balanceCents)}</strong>
              <small>Invoiced less paid, plus refunded</small>
            </div>
          </div>
          <div className="report-views">
            <div className="segmented" role="group" aria-label="Transaction list view">
              {(['list', 'growth', 'cumulative'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={view === item}
                  className={view === item ? 'selected' : ''}
                  onClick={() => setView(item)}
                >
                  {item === 'list' ? 'List' : item === 'growth' ? 'Growth' : 'Cumulative'}
                </button>
              ))}
            </div>
            {view !== 'list' && (
              <div className="segmented" role="group" aria-label="Group totals by">
                {(['day', 'week'] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={groupBy === item}
                    className={groupBy === item ? 'selected' : ''}
                    onClick={() => setGroupBy(item)}
                  >
                    {item === 'day' ? 'Day' : 'Week'}
                  </button>
                ))}
              </div>
            )}
          </div>
          {view !== 'list' ? (
            data.chart && <TransactionChart chart={data.chart} view={view} />
          ) : !data.rows.length ? (
            <Empty title="No transactions" text="Nothing was invoiced, paid or refunded in this period." />
          ) : (
            <div className="table-scroll">
              <table className="invoices-report-table">
                <thead>
                  <tr>
                    <th scope="col">Client name</th>
                    {columns.map((key) => (
                      <th
                        scope="col"
                        key={key}
                        className={key === 'total' || key === 'paidLessTax' ? 'numeric' : undefined}
                      >
                        {label(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, shown).map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link className="subtitle-link" href={`/clients/${row.clientId}`}>
                          {row.clientName}
                        </Link>
                      </td>
                      {columns.map((key) => (
                        <td
                          key={key}
                          className={
                            key === 'total' || key === 'paidLessTax'
                              ? 'numeric'
                              : key === 'note'
                                ? 'report-wrap'
                                : undefined
                          }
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
          {view === 'list' && data.rows.length > shown && (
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
