'use client';

import { useMemo, useState } from 'react';
import { Columns3 } from 'lucide-react';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import { customProblem, rangeFor, rangePresets, visibleColumns, type RangePreset } from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { useChosenColumns } from './shared';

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

const productDefaultColumns = [
  'type',
  'quotedCount',
  'quotedCents',
  'jobCount',
  'jobCents',
  'invoicedCount',
  'invoicedCents',
];
