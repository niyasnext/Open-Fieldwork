'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money, type Client, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  conversionLabel,
  customProblem,
  QUOTE_DATE_COLUMNS,
  QUOTE_MONEY_COLUMNS,
  quoteDateFields,
  quoteDefaultColumns,
  quotesQuery,
  quoteStatuses,
  rangeFor,
  rangePresets,
  visibleColumns,
  type QuoteDateField,
  type QuoteStatus,
  type RangePreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { barHeights } from '@/lib/insights';
import { axisMonth, monthLabel, monthlyDescription, rateLabel, type QuoteMonthly } from '@/lib/quote-monthly';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE } from './shared';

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
