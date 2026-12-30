'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { companyDateKey, money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import { balancePresets, balanceQuery, customProblem, rangeFor, type BalanceShow } from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Empty, ErrorMessage, Loading, Select } from '../ui';

type BalancePreset = (typeof balancePresets)[number][0];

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
