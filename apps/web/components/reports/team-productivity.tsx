'use client';

import { useMemo, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  customProblem,
  productivityDefaultColumns,
  productivityPath,
  productivityPresets,
  rangeFor,
  trackedLabel,
  visibleColumns,
  type RangePreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { useChosenColumns } from './shared';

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
