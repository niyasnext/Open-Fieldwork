'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money, type Client, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  customProblem,
  rangeFor,
  rangePresets,
  trackedLabel,
  visibleColumns,
  VISIT_MONEY_COLUMNS,
  visitDefaultColumns,
  visitsQuery,
  type RangePreset,
  type VisitCompleted,
  type VisitDateMode,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE } from './shared';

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
