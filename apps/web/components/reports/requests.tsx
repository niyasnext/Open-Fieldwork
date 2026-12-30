'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey, type Client } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  customProblem,
  rangeFor,
  rangePresets,
  requestDateFields,
  requestDefaultColumns,
  requestsQuery,
  requestStatuses,
  visibleColumns,
  type RangePreset,
  type RequestDateField,
  type RequestStatus,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE } from './shared';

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
