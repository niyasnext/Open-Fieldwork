'use client';
import Link from 'next/link';
import { useState } from 'react';
import { activityHref, activityText } from '@/lib/activity';
import { profitAlertActivity } from '@/lib/profit-alerts';
import { date, time, type Audit } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { Reports } from './reports/reports';
import { Button, Empty, ErrorMessage, Loading, SearchField } from './ui';
import type { PageProps } from './workspace';
import { Operations } from './operations';
import { Settings, SettingsFrame } from './settings';
import { Catalog } from './catalog';

export function Administration(props: PageProps & { page: string; id?: string }) {
  if (props.page === 'settings') return <Settings {...props} section={props.id} />;
  if (props.page === 'reports') return <Reports {...props} report={props.id} />;
  if (props.page === 'audit') return <AuditLog {...props} />;
  if (props.page === 'products') return <Catalog {...props} />;
  return (
    <SettingsFrame current="team">
      <Operations {...props} />
    </SettingsFrame>
  );
}

const activityPage = 40;

function AuditLog({ refresh }: PageProps) {
  const resource = useResource<Audit[]>('audit', refresh);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(activityPage);
  const items = (resource.data || []).filter((item) =>
    `${activityText(item)} ${item.entityType} ${item.user?.name || item.actor?.name}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const shown = items.slice(0, limit);
  return (
    <section className="card table-card activity-log">
      <div className="table-toolbar">
        <SearchField
          value={search}
          onChange={(value) => {
            setSearch(value);
            setLimit(activityPage);
          }}
          placeholder="Search activity…"
        />
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : items.length ? (
        <div className="table-scroll">
          <table className="stack">
            <thead>
              <tr>
                <th scope="col">What happened</th>
                <th scope="col">Who</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((item) => {
                const href = activityHref(item);
                const alert = profitAlertActivity(item);
                return (
                  <tr key={item.id}>
                    <td>
                      {href ? (
                        <Link href={href}>
                          <strong>{activityText(item)}</strong>
                        </Link>
                      ) : (
                        <strong>{activityText(item)}</strong>
                      )}
                      {alert && <small className="muted"> {alert.detail}</small>}
                    </td>
                    <td>{item.user?.name || item.actor?.name || (alert ? 'Automatic check' : 'System')}</td>
                    <td>
                      {date(item.createdAt)} <span className="muted">{time(item.createdAt)}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title={search ? 'No matching activity' : 'No activity yet'}
          text="Changes made by your team appear here."
        />
      )}
      <div className="table-footer">
        <span>
          {shown.length} of {items.length} · the newest 200 are kept in this list
        </span>
        {items.length > shown.length && (
          <Button variant="ghost" onClick={() => setLimit(limit + activityPage)}>
            Show more
          </Button>
        )}
      </div>
    </section>
  );
}
