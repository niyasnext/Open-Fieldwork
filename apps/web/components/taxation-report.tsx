'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import {
  componentRows,
  csvName,
  rangeProblem,
  ratePercent,
  taxationPeriods,
  type PeriodKey,
  type TaxationBasis,
  type TaxationReport,
  type TaxationRow,
  type TaxationTotals,
} from '@/lib/taxation';
import { ChecklistFileDownload } from './checklists/file-download';
import { Empty, ErrorMessage, Loading, Select } from './ui';

/**
 * Taxable value and tax per rate for a period. Accrual counts invoices sent in the period (bad debt apart); cash
 * counts money received, split by the invoices it paid.
 */
export function TaxationReportCard({ refresh }: { refresh: number }) {
  const periods = useMemo(() => taxationPeriods(companyDateKey(new Date())), []);
  const [period, setPeriod] = useState<PeriodKey>('thisMonth');
  const [custom, setCustom] = useState({ from: periods[0].from, to: periods[0].to });
  const [basis, setBasis] = useState<TaxationBasis>('ACCRUAL');
  const range = period === 'custom' ? custom : periods.find((item) => item.key === period)!;
  const problem = rangeProblem(range.from, range.to);
  const query = `from=${range.from}&to=${range.to}`;
  const resource = useResource<TaxationReport>(problem ? null : `reports/taxation?${query}`, refresh);
  // A report for another period is not shown while the chosen one loads.
  const data =
    !problem && resource.data && resource.data.from === range.from && resource.data.to === range.to
      ? resource.data
      : null;
  const span = `${dateLabel(range.from, { year: 'numeric' })} – ${dateLabel(range.to, { year: 'numeric' })}`;

  return (
    <section className="card table-card taxation-card">
      <div className="section-title padded">
        <div>
          <h2>Taxation</h2>
          <p>
            Taxable value and tax by rate. Accrual counts invoices sent in the period; cash counts money received, split
            by the invoices it paid.
          </p>
        </div>
        <div className="action-group">
          <div className="segmented" role="group" aria-label="Report basis">
            {(['ACCRUAL', 'CASH'] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={basis === item ? 'selected' : ''}
                aria-pressed={basis === item}
                onClick={() => setBasis(item)}
              >
                {item === 'ACCRUAL' ? 'Accrual' : 'Cash'}
              </button>
            ))}
          </div>
          <ChecklistFileDownload
            path={`reports/taxation/csv?${query}&basis=${basis}`}
            fileName={csvName(basis, range.from, range.to)}
            label="Export CSV"
            type="text/csv"
            disabled={!!problem}
          />
        </div>
      </div>
      <div className="taxation-filters">
        <Select aria-label="Period" value={period} onChange={(event) => setPeriod(event.target.value as PeriodKey)}>
          {periods.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
          <option value="custom">Custom range</option>
        </Select>
        {period === 'custom' ? (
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
          <span className="muted">{span}</span>
        )}
      </div>
      {problem ? (
        <ErrorMessage message={problem} />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : basis === 'ACCRUAL' ? (
        <>
          <TaxTable
            rows={data.accrual.rows}
            totals={data.accrual.totals}
            countLabel="Invoices"
            empty="No invoices were sent in this period."
          />
          {data.accrual.badDebt.rows.length > 0 && (
            <>
              <h3 className="taxation-heading">
                Bad debt <small>{money(data.accrual.badDebt.writtenOffCents)} written off</small>
              </h3>
              <TaxTable
                rows={data.accrual.badDebt.rows}
                totals={data.accrual.badDebt.totals}
                countLabel="Invoices"
                empty=""
              />
            </>
          )}
          <p className="muted taxation-note">
            Invoices sent (issued or marked as sent) in the period, by the tax on each invoice. Draft and voided
            invoices are not included; invoices written off as bad debt are listed apart.
          </p>
        </>
      ) : (
        <>
          <TaxTable
            rows={data.cash.rows}
            totals={data.cash.totals}
            empty="No payments were received in this period."
            extra={
              <>
                <tr className="taxation-unallocated">
                  <td>
                    Unallocated<small>Client credit not applied to an invoice</small>
                  </td>
                  <td className="numeric" colSpan={3}>
                    —
                  </td>
                  <td className="numeric">{money(data.cash.unallocatedCents)}</td>
                </tr>
                <tr className="taxation-total">
                  <td>Total collected</td>
                  <td className="numeric" colSpan={3} />
                  <td className="numeric">{money(data.cash.collectedCents)}</td>
                </tr>
              </>
            }
          />
          <p className="muted taxation-note">
            Payments {money(data.cash.received.paymentsCents)}, less refunds {money(data.cash.received.refundsCents)},
            plus deposits {money(data.cash.received.depositsCents)} received in the period. Each amount is split in the
            proportions of the invoice it paid; credit not yet applied to an invoice cannot be split.
          </p>
        </>
      )}
    </section>
  );
}

function TaxTable({
  rows,
  totals,
  countLabel,
  empty,
  extra,
}: {
  rows: TaxationRow[];
  totals: TaxationTotals;
  countLabel?: string;
  empty: string;
  extra?: ReactNode;
}) {
  if (!rows.length && !extra) return empty ? <Empty title="Nothing to report" text={empty} /> : null;
  const columns = countLabel ? 6 : 5;
  return (
    <div className="table-scroll">
      <table className="taxation-table">
        <thead>
          <tr>
            <th scope="col">Tax</th>
            {countLabel && (
              <th scope="col" className="numeric">
                {countLabel}
              </th>
            )}
            <th scope="col" className="numeric">
              Taxable
            </th>
            <th scope="col" className="numeric">
              Non-taxable
            </th>
            <th scope="col" className="numeric">
              Tax
            </th>
            <th scope="col" className="numeric">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={columns} className="muted">
                {empty}
              </td>
            </tr>
          )}
          {rows.map((row) => [
            <tr key={row.key}>
              <td>
                <strong>{row.label}</strong>
              </td>
              {countLabel && <td className="numeric">{row.count}</td>}
              <td className="numeric">{money(row.taxableCents)}</td>
              <td className="numeric">{money(row.nonTaxableCents)}</td>
              <td className="numeric">{money(row.taxCents)}</td>
              <td className="numeric">{money(row.totalCents)}</td>
            </tr>,
            ...componentRows(row).map((component) => (
              <tr key={`${row.key}-${component.name}`} className="taxation-component">
                <td>
                  {component.name} ({ratePercent(component.rateBps)})
                </td>
                {countLabel && <td />}
                <td />
                <td />
                <td className="numeric">{money(component.cents)}</td>
                <td />
              </tr>
            )),
          ])}
          {rows.length > 0 && (
            <tr className="taxation-total">
              <td>Total</td>
              {countLabel && <td className="numeric">{totals.count}</td>}
              <td className="numeric">{money(totals.taxableCents)}</td>
              <td className="numeric">{money(totals.nonTaxableCents)}</td>
              <td className="numeric">{money(totals.taxCents)}</td>
              <td className="numeric">{money(totals.totalCents)}</td>
            </tr>
          )}
          {extra}
        </tbody>
      </table>
    </div>
  );
}
