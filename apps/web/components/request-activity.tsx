'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, History, X } from 'lucide-react';
import { calendarDate, date, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  activityQuery,
  activityTypeLabels,
  activityValue,
  changeLabel,
  isEmptyValue,
  rangeProblem,
  type ActivityFeed,
  type ActivityFilters,
  type ActivityFormat,
  type ActivityType,
} from '@/lib/request-activity';
import { Button, Empty, ErrorMessage, Loading, Select } from './ui';

const format: ActivityFormat = {
  day: (value) => calendarDate(value),
  dateTime: (value) => `${date(value)} ${time(value)}`,
  time: (value) => time(value),
};

/** The History button on a request; the activity panel opens on the right. */
export function RequestActivityButton({ requestId }: { requestId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        aria-label="Request activity history"
        title="Activity history"
        onClick={() => setOpen(true)}
      >
        <History size={16} />
        History
      </Button>
      {open && <RequestActivityPanel requestId={requestId} onClose={() => setOpen(false)} />}
    </>
  );
}

function RequestActivityPanel({ requestId, onClose }: { requestId: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [filters, setFilters] = useState<ActivityFilters>({});
  const problem = rangeProblem(filters);
  const feed = useResource<ActivityFeed>(problem ? null : `requests/${requestId}/activity${activityQuery(filters)}`);
  // Team options come from the unfiltered feed so choosing a person does not empty the list of people.
  const everyone = useResource<ActivityFeed>(`requests/${requestId}/activity`);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  const set = (key: keyof ActivityFilters) => (event: { target: { value: string } }) =>
    setFilters((current) => ({ ...current, [key]: event.target.value || undefined }));
  const filtered = Object.values(filters).some(Boolean);
  return (
    <dialog ref={dialog} className="activity-panel" aria-labelledby="activity-title" onClose={onClose}>
      <div className="activity-panel-head">
        <h2 id="activity-title">Activity</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close activity"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} />
        </button>
      </div>
      <div className="activity-filters" role="group" aria-label="Filter activity">
        <label>
          Team
          <Select value={filters.actorId ?? ''} onChange={set('actorId')}>
            <option value="">All team members</option>
            {everyone.data?.actors.map((actor) => (
              <option key={actor.id} value={actor.id}>
                {actor.name}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Type
          <Select value={filters.type ?? ''} onChange={set('type')}>
            <option value="">All types</option>
            {(Object.keys(activityTypeLabels) as ActivityType[]).map((type) => (
              <option key={type} value={type}>
                {activityTypeLabels[type]}
              </option>
            ))}
          </Select>
        </label>
        <label>
          From
          <input type="date" value={filters.from ?? ''} onChange={set('from')} />
        </label>
        <label>
          To
          <input type="date" value={filters.to ?? ''} onChange={set('to')} />
        </label>
        {filtered && (
          <button type="button" className="text-button" onClick={() => setFilters({})}>
            Clear filters
          </button>
        )}
      </div>
      <div className="activity-body">
        {problem ? (
          <ErrorMessage message={problem} />
        ) : feed.loading && !feed.data ? (
          <Loading />
        ) : feed.error ? (
          <ErrorMessage message={feed.error} retry={feed.reload} />
        ) : feed.data?.items.length ? (
          <ol className="activity-feed">
            {feed.data.items.map((entry) => (
              <li key={entry.id}>
                <div className="activity-entry-head">
                  <strong>{entry.summary}</strong>
                  <span className={`activity-type ${entry.type}`}>{activityTypeLabels[entry.type]}</span>
                </div>
                <small className="activity-meta">
                  {entry.by} · {format.dateTime(entry.at)}
                </small>
                {!!entry.changes.length && (
                  <dl className="activity-changes">
                    {entry.changes.map((change) => (
                      <div key={change.field}>
                        <dt>{changeLabel(change, entry.subject)}</dt>
                        {/* A created entry shows its first values, a deleted one what it had; an update shows the previous value beside the new one. */}
                        <dd>
                          {entry.type === 'created' ? (
                            activityValue(change, entry.subject, change.after, format)
                          ) : entry.type === 'deleted' ? (
                            activityValue(change, entry.subject, change.before, format)
                          ) : (
                            <>
                              <span
                                className={
                                  isEmptyValue(change.before) ? 'activity-before activity-none' : 'activity-before'
                                }
                              >
                                {activityValue(change, entry.subject, change.before, format)}
                              </span>
                              <ArrowRight size={12} aria-label="changed to" />
                              <span>{activityValue(change, entry.subject, change.after, format)}</span>
                            </>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {entry.notes.map((note) => (
                  <p key={note} className="activity-note">
                    {note}
                  </p>
                ))}
              </li>
            ))}
          </ol>
        ) : (
          <Empty
            title={filtered ? 'No activity matches these filters' : 'No activity yet'}
            text={filtered ? 'Change or clear the filters.' : undefined}
          />
        )}
      </div>
    </dialog>
  );
}
