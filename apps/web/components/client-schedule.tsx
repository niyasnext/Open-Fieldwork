'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CalendarDays, ListChecks, Plus } from 'lucide-react';
import { date, visitTimeRange, type User } from '@/lib/api';
import { mayAddTasks } from '@/lib/schedule-tasks';
import { TaskFormDialog } from './schedule-tasks';
import { useResource } from '@/lib/hooks';
import { Badge, Button, Empty, ErrorMessage, Loading } from './ui';

type ScheduleItem = {
  kind: 'VISIT' | 'ASSESSMENT' | 'TASK';
  id: string;
  title: string;
  jobId?: string;
  requestId?: string;
  startAt: string | null;
  endAt: string | null;
  anytime: boolean;
  status: string;
  assignees: { id: string; name: string }[];
};
type ClientScheduleData = { upcoming: ScheduleItem[]; past: ScheduleItem[]; unscheduled: number };

/** The client's upcoming and past visits, assessments and tasks. */
export function ClientSchedule({
  clientId,
  clientName,
  user,
  refresh,
  notify,
}: {
  clientId: string;
  clientName?: string;
  user?: User;
  refresh: number;
  notify?: (message: string) => void;
}) {
  const [added, setAdded] = useState(0),
    [adding, setAdding] = useState(false);
  const resource = useResource<ClientScheduleData>(`clients/${clientId}/schedule`, refresh + added);
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const rows = resource.data?.[tab] ?? [];
  return (
    <section className="card table-card client-schedule">
      <div className="section-title padded">
        <div>
          <h2>Client schedule</h2>
          <p>
            Visits, assessments and tasks for this client
            {resource.data?.unscheduled ? ` · ${resource.data.unscheduled} not scheduled yet` : ''}.
          </p>
        </div>
        {user && mayAddTasks(user) && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus size={14} />
            New task
          </Button>
        )}
      </div>
      <div className="history-tabs">
        {(['upcoming', 'past'] as const).map((item) => (
          <button
            key={item}
            className={tab === item ? 'selected' : ''}
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
          >
            {item === 'upcoming' ? 'Upcoming' : 'Past'}
            <span>{resource.data?.[item].length ?? 0}</span>
          </button>
        ))}
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : rows.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Work</th>
                <th scope="col">Status</th>
                <th scope="col">Team</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={`${item.kind}-${item.id}`}>
                  <td>
                    <div className="record-link">
                      <strong>{item.startAt ? date(item.startAt) : 'Not scheduled'}</strong>
                      <small>{item.kind === 'TASK' && item.anytime ? 'All day' : visitTimeRange(item)}</small>
                    </div>
                  </td>
                  <td>
                    {item.kind === 'TASK' ? (
                      <span className="text-link">
                        <ListChecks size={13} /> {item.title}
                      </span>
                    ) : (
                      <Link
                        className="text-link"
                        href={item.kind === 'VISIT' ? `/jobs/${item.jobId}` : `/requests/${item.requestId}`}
                      >
                        <CalendarDays size={13} /> {item.title}
                      </Link>
                    )}
                  </td>
                  <td>
                    <Badge status={item.status} />
                  </td>
                  <td>{item.assignees.map((person) => person.name).join(', ') || 'Unassigned'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title={tab === 'upcoming' ? 'Nothing scheduled ahead' : 'No past visits yet'}
          text={
            tab === 'upcoming'
              ? 'Scheduled visits, assessments and tasks for this client appear here.'
              : 'Completed and earlier appointments appear here.'
          }
        />
      )}
      {adding && user && (
        <TaskFormDialog
          client={{ id: clientId, name: clientName ?? 'this client' }}
          user={user}
          onClose={() => setAdding(false)}
          onSaved={(message) => {
            setAdding(false);
            setAdded((value) => value + 1);
            notify?.(message);
          }}
        />
      )}
    </section>
  );
}
