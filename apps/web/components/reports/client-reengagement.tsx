'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Columns3 } from 'lucide-react';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import { visibleColumns } from '@/lib/invoices-report';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading } from '../ui';
import { PAGE, useChosenColumns } from './shared';

type ReengagementRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  billingAddress: string | null;
  lastJobClosedDate: string;
};

type ReengagementReport = { since: string; columns: { key: string; label: string }[]; rows: ReengagementRow[] };

/** Clients whose last closed job closed more than 12 months ago. */
export function ReengagementCard({ refresh }: { refresh: number }) {
  const resource = useResource<ReengagementReport>('reports/client-reengagement', refresh);
  const [chosen, choose] = useChosenColumns('open-fieldwork.reengagementReport.columns');
  const [picking, setPicking] = useState(false),
    [shown, setShown] = useState(PAGE);
  const data = resource.data;
  const columns = data
    ? visibleColumns(
        chosen,
        data.columns,
        data.columns.map((column) => column.key),
      )
    : [];
  const label = (key: string) => data?.columns.find((column) => column.key === key)?.label ?? key;
  const cell = (row: ReengagementRow, key: string) =>
    key === 'lastJobClosedDate'
      ? dateLabel(row.lastJobClosedDate, { year: 'numeric' })
      : (row[key as keyof ReengagementRow] ?? '—');
  const csv = (keys: string[] | null) =>
    `reports/client-reengagement/csv${keys ? `?columns=${encodeURIComponent(keys.join(','))}` : ''}`;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Client re-engagement</h2>
          <p>
            Clients whose last closed job closed more than 12 months ago
            {data ? ` (before ${dateLabel(data.since, { year: 'numeric' })})` : ''}, most recent first, to win them
            back.
          </p>
        </div>
        <div className="action-group">
          <Button type="button" variant="ghost" aria-expanded={picking} onClick={() => setPicking((value) => !value)}>
            <Columns3 size={15} />
            Columns
          </Button>
          <ChecklistFileDownload
            path={csv(columns)}
            fileName="client-re-engagement.csv"
            label="Export CSV"
            type="text/csv"
            disabled={!data}
          />
          <ChecklistFileDownload
            path={csv(null)}
            fileName="client-re-engagement.csv"
            label="Export all columns"
            type="text/csv"
            disabled={!data}
          />
        </div>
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
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty
          title="No clients to re-engage"
          text="Every client with a closed job had one closed in the last 12 months."
        />
      ) : (
        <>
          <div className="table-scroll">
            <table className="invoices-report-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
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
                      <Link className="subtitle-link" href={`/clients/${row.id}`}>
                        {row.name}
                      </Link>
                    </td>
                    {columns.map((key) => (
                      <td key={key} className={key === 'billingAddress' ? 'report-wrap' : undefined}>
                        {cell(row, key)}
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
      )}
    </section>
  );
}
