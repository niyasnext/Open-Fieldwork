'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { companyDateKey } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  communicationPresets,
  communicationRange,
  communicationsPath,
  customProblem,
  visibleColumns,
  type CommunicationPreset,
} from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import {
  chartDescription,
  chartLines,
  labelIndexes,
  type ChartView,
  type TimesheetChartData,
} from '@/lib/timesheet-chart';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE, useChosenColumns } from './shared';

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
