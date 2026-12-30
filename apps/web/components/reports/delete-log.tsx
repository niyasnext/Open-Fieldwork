'use client';

import { useEffect, useState } from 'react';
import type { User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import { ChecklistFileDownload } from '../checklists/file-download';
import { Button, Empty, ErrorMessage, Loading, Select } from '../ui';
import { PAGE } from './shared';

type DeleteLogRow = {
  id: string;
  type: string;
  title: string | null;
  client: string | null;
  deletedBy: string | null;
  deletedAt: string;
  deletedOn: string;
};

type DeleteLog = { total: number; truncated: boolean; rows: DeleteLogRow[] };

/** What was deleted, from which client, by whom and when, newest first. */
export function DeleteLogCard({ refresh }: { refresh: number }) {
  const team = useResource<User[]>('team');
  const [userId, setUserId] = useState('');
  const [shown, setShown] = useState(PAGE);
  const query = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  const resource = useResource<DeleteLog>(`reports/delete-log${query}`, refresh);
  useEffect(() => setShown(PAGE), [query]);
  const data = resource.data;
  return (
    <section className="card table-card invoices-report-card">
      <div className="section-title padded">
        <div>
          <h2>Delete log</h2>
          <p>
            Clients, properties, jobs, visits and other records deleted from Open Fieldwork, newest first. Quotes,
            invoices and requests are archived or voided instead, so they never appear here.
          </p>
        </div>
        <div className="action-group">
          <ChecklistFileDownload
            path={`reports/delete-log/csv${query}`}
            fileName="delete-log.csv"
            label="Export CSV"
            type="text/csv"
            disabled={!data}
          />
        </div>
      </div>
      <div className="taxation-filters invoices-report-filters">
        <Select aria-label="Deleted by" value={userId} onChange={(event) => setUserId(event.target.value)}>
          <option value="">Everyone</option>
          {team.data?.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
              {member.active === false ? ' (deactivated)' : ''}
            </option>
          ))}
        </Select>
        {data && (
          <span className="muted">
            {data.truncated
              ? `Latest ${data.rows.length.toLocaleString()} of ${data.total.toLocaleString()} deletions`
              : `${data.total.toLocaleString()} ${data.total === 1 ? 'deletion' : 'deletions'}`}
          </span>
        )}
      </div>
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <Loading />
      ) : !data.rows.length ? (
        <Empty title="No deletions recorded" text="Records deleted from Open Fieldwork will appear here." />
      ) : (
        <>
          <div className="table-scroll">
            <table className="invoices-report-table">
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Title</th>
                  <th scope="col">Client</th>
                  <th scope="col">Deleted by</th>
                  <th scope="col">Deleted on</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.slice(0, shown).map((row) => (
                  <tr key={row.id}>
                    <td>{row.type}</td>
                    <td className="report-wrap">{row.title ?? '—'}</td>
                    <td>{row.client ?? '—'}</td>
                    <td>{row.deletedBy ?? '—'}</td>
                    <td>{dateLabel(row.deletedOn, { year: 'numeric' })}</td>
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
