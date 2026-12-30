'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3 } from 'lucide-react';
import { ariaSort, nextSort, sortRows, type SortState } from '@/lib/report-sort';
import { money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import { visibleColumns } from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading } from '../ui';
import { useChosenColumns } from './shared';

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
