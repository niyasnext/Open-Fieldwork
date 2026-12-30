'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { money } from '@/lib/api';
import { dateLabel } from '@/lib/time-presentation';
import {
  COSTING_MONEY_COLUMNS,
  JOB_DATE_COLUMNS,
  JOB_MONEY_COLUMNS,
  profitPercentLabel,
  rangePresets,
  trackedLabel,
  type RangePreset,
} from '@/lib/invoices-report';
import { Button, Empty, Select } from '../ui';

export const PAGE = 100;

export type JobCosting = {
  expensesCents: number;
  trackedSeconds: number;
  laborCents: number;
  lineItemCostCents: number;
  totalCostCents: number;
  profitCents: number;
  revenueCents: number;
  profitPercent: number | null;
};

export type JobReportRow = {
  id: string;
  jobNumber: number;
  visitsAssignedTo: string[];
  invoiceNumbers: number[];
  quoteNumber?: number | null;
  onlineBooking?: boolean;
  costing?: JobCosting;
  custom: Record<string, string | null>;
} & Record<string, unknown>;

export type JobsReport<Summary> = {
  costing?: boolean;
  columns: { key: string; label: string }[];
  summary: Summary;
  rows: JobReportRow[];
};

export function jobCellText(row: JobReportRow, key: string) {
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

export const jobNumeric = (key: string) =>
  !!JOB_MONEY_COLUMNS[key] ||
  !!COSTING_MONEY_COLUMNS[key] ||
  ['profitPercent', 'timeTracked', 'completedVisits', 'invoiceCount'].includes(key);

/** Column choice kept per report in this browser. */
export function useChosenColumns(storageKey: string) {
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

export function JobsTable({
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

export function ColumnPicker({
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

export function RangeFields({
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
