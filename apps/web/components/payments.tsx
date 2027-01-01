'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { companyDateKey, date, money } from '@/lib/api';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import { depositMethods, paidMethodLabel } from '@/lib/deposit-presentation';
import {
  appliedLabel,
  ledgerQuery,
  ledgerStatus,
  notReceived,
  presets,
  type Filters,
  type Ledger,
  type Preset,
} from '@/lib/payments';
import { Empty, ErrorMessage, Field, Loading, SearchField, Select, Button } from './ui';
import type { PageProps } from './workspace';

// Every recorded payment and deposit, newest first, with kind, status, method
// and company-local date filters. Recorded payments are bookkeeping; online payments count once the provider confirms
// them, and online attempts that did not succeed are listed without counting as money received.
const pageSize = 25;
export function Payments({ refresh }: PageProps) {
  const [filters, setFilters] = useState<Filters>({
    search: '',
    kind: '',
    status: '',
    method: '',
    preset: 'ALL',
    from: '',
    to: '',
  });
  const [page, setPage] = useState(0);
  const search = useDebouncedValue(filters.search);
  const today = companyDateKey(new Date());
  const resource = useResource<Ledger>(
    `payments?${ledgerQuery({ ...filters, search }, today, page, pageSize)}`,
    refresh,
  );
  const update = (patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
  };
  const ledger = resource.data;
  const { preset, ...others } = filters;
  const filtered = preset !== 'ALL' || Object.values(others).some(Boolean);
  return (
    <section className="card table-card payments-card">
      <div className="table-toolbar payments-toolbar">
        <div className="toolbar-left">
          <SearchField
            value={filters.search}
            onChange={(value) => update({ search: value })}
            placeholder="Search client, reference or #number…"
          />
          <Select
            aria-label="Kind"
            value={filters.kind}
            onChange={(event) => update({ kind: event.target.value as Filters['kind'] })}
          >
            <option value="">Payments and deposits</option>
            <option value="PAYMENT">Payments</option>
            <option value="DEPOSIT">Deposits</option>
            <option value="REFUND">Refunds</option>
            <option value="ONLINE">Online attempts</option>
          </Select>
          <Select
            aria-label="Status"
            value={filters.status}
            onChange={(event) => update({ status: event.target.value as Filters['status'] })}
          >
            <option value="">All statuses</option>
            <option value="RECORDED">Recorded</option>
            <option value="VOIDED">Voided</option>
            <option value="REFUNDED">Refunded</option>
            <option value="PENDING">Pending</option>
            <option value="REVIEW">Needs review</option>
            <option value="FAILED">Failed</option>
            <option value="CANCELED">Cancelled</option>
            <option value="EXPIRED">Expired</option>
          </Select>
          <Select
            aria-label="Method"
            value={filters.method}
            onChange={(event) => update({ method: event.target.value })}
          >
            <option value="">All methods</option>
            {depositMethods.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Date"
            value={filters.preset}
            onChange={(event) => update({ preset: event.target.value as Preset })}
          >
            {presets.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {filters.preset === 'CUSTOM' && (
        <div className="form-row payments-range">
          <Field label="From">
            <input type="date" value={filters.from} onChange={(event) => update({ from: event.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" value={filters.to} onChange={(event) => update({ to: event.target.value })} />
          </Field>
        </div>
      )}
      {ledger && (
        <p className="payments-summary">
          <strong>{money(ledger.totals.recordedCents)}</strong> received across {ledger.total} record
          {ledger.total === 1 ? '' : 's'}
          {ledger.totals.voidedCents ? ` · ${money(ledger.totals.voidedCents)} voided` : ''}
          {ledger.totals.refundedCents ? ` · ${money(ledger.totals.refundedCents)} refunded` : ''}
          {ledger.totals.pendingCents ? ` · ${money(ledger.totals.pendingCents)} pending online` : ''}
          {ledger.totals.reviewCents
            ? ` · ${money(ledger.totals.reviewCents)} taken online, waiting for review`
            : ''}.{' '}
          <span className="muted" title={`Dates are in ${ledger.timeZone}.`}>
            Online payments count once the payment provider confirms them.
          </span>
        </p>
      )}
      {resource.loading && !ledger ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !ledger?.items.length ? (
        <Empty
          title={filtered ? 'No payments match these filters' : 'No payments yet'}
          text={filtered ? 'Change or clear the filters.' : 'Payments and deposits you record appear here.'}
        />
      ) : (
        <div className="table-scroll">
          <table className="stack">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Client</th>
                <th scope="col">Applied to</th>
                <th scope="col">Method</th>
                <th scope="col">Status</th>
                <th scope="col" className="numeric">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {ledger.items.map((row) => (
                <tr key={`${row.kind}:${row.id}`} className={row.status === 'VOIDED' ? 'excluded-line' : undefined}>
                  <td className="cell-later">{date(row.receivedAt)}</td>
                  <td className="cell-main">
                    <Link className="record-link" href={`/clients/${row.clientId}`}>
                      <strong>{row.clientName}</strong>
                    </Link>
                  </td>
                  <td>
                    <span>{appliedLabel(row)}</span>
                    {row.appliedTo.length > 1 && (
                      <small className="cell-note">
                        {row.appliedTo.map((item) => `#${item.number} ${money(item.amountCents)}`).join(' · ')}
                      </small>
                    )}
                  </td>
                  <td>
                    {paidMethodLabel(row.method, { online: row.online, test: row.test })}
                    {row.reference && <small className="cell-note">{row.reference}</small>}
                  </td>
                  <td>
                    <span className={`badge ${ledgerStatus(row.status).tone}`}>
                      <span />
                      {ledgerStatus(row.status).label}
                    </span>
                  </td>
                  <td className={`cell-end numeric ${notReceived(row) ? 'muted' : 'strong'}`}>
                    {row.kind === 'REFUND' ? `−${money(row.amountCents)}` : money(row.amountCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="table-footer directory-pagination">
        <span>
          {ledger?.total
            ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, ledger.total)} of ${ledger.total}`
            : '0 records'}
        </span>
        <div>
          <Button
            variant="ghost"
            aria-label="Previous payments page"
            disabled={page === 0 || resource.loading}
            onClick={() => setPage((current) => current - 1)}
          >
            <ChevronLeft size={14} />
            Previous
          </Button>
          <Button
            variant="ghost"
            aria-label="Next payments page"
            disabled={!ledger || (page + 1) * pageSize >= ledger.total || resource.loading}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
            <ChevronRight size={14} />
          </Button>
        </div>
      </div>
    </section>
  );
}
