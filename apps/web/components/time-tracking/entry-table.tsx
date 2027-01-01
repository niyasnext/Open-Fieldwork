'use client';

import Link from 'next/link';
import { History, MapPin, Pencil, Square, Trash2 } from 'lucide-react';
import { date, time } from '@/lib/api';
import type { TimeEntry, Timesheet } from '@/lib/time-types';
import { dateLabel, durationLabel } from '@/lib/time-presentation';
import { Badge, Empty } from '../ui';

export function recordedDuration(seconds: number, format: string) {
  return format === 'DECIMAL' ? `${(seconds / 3600).toFixed(2)} hrs` : durationLabel(seconds);
}

export function TimeEntryTable({
  entries,
  onEdit,
  onDelete,
  onHistory,
  onLocations,
  onStop,
  stopping,
}: {
  entries: TimeEntry[];
  onEdit: (entry: TimeEntry) => void;
  onDelete: (entry: TimeEntry) => void;
  onHistory: (entry: TimeEntry) => void;
  onLocations: (entry: TimeEntry) => void;
  onStop: (entry: TimeEntry) => void;
  stopping: string;
}) {
  if (!entries.length)
    return (
      <Empty
        title="No time entries in this view"
        text="Change the date or filters, start a timer, or add a manual entry."
      />
    );
  return (
    <div className="table-scroll">
      <table className="time-entry-table stack">
        <thead>
          <tr>
            <th scope="col">Team member / activity</th>
            <th scope="col">Work</th>
            <th scope="col">Date / time</th>
            <th scope="col" className="numeric">
              Duration
            </th>
            <th scope="col">Review</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id} className={entry.deletedAt ? 'time-deleted-row' : ''}>
              <td>
                <div className="record-link">
                  <strong>{entry.user.name}</strong>
                  <small>
                    {entry.categoryName} · {entry.payable ? 'Payable' : 'Unpaid'}
                  </small>
                </div>
                {entry.note && <small className="cell-note time-entry-note">{entry.note}</small>}
              </td>
              <td>
                {entry.job ? (
                  <Link href={`/jobs/${entry.job.id}`} className="record-link">
                    <strong>{entry.job.title}</strong>
                    <small>
                      {entry.visitId ? 'Visit' : 'Job'} #{entry.job.number}
                    </small>
                  </Link>
                ) : entry.assessment ? (
                  <div className="record-link">
                    <strong>{entry.assessment.request.title}</strong>
                    <small>Assessment</small>
                  </div>
                ) : (
                  <span className="time-muted">General activity</span>
                )}
              </td>
              <td>
                <div className="record-link">
                  <strong>{date(entry.startedAt)}</strong>
                  <small>
                    {time(entry.startedAt)} –{' '}
                    {entry.endedAt
                      ? `${date(entry.startedAt) !== date(entry.endedAt) ? `${date(entry.endedAt)} ` : ''}${time(entry.endedAt)}`
                      : 'Running'}
                  </small>
                </div>
              </td>
              <td className="numeric cell-end">
                <strong
                  className="time-duration"
                  title={entry.isRunning ? 'Timer is running' : `${entry.durationSeconds} seconds`}
                >
                  {entry.isRunning ? 'Running' : durationLabel(entry.durationSeconds)}
                </strong>
                <small className="cell-note">{entry.source === 'TIMER' ? 'Timer' : 'Manual'}</small>
              </td>
              <td>
                <Badge status={entry.deletedAt ? 'DELETED' : entry.status} />
              </td>
              <td className="cell-actions">
                <div className="time-row-actions">
                  {entry.canStop && (
                    <button
                      className="icon-button"
                      aria-label={`Stop ${entry.categoryName} timer for ${entry.user.name}`}
                      disabled={!!stopping}
                      onClick={() => onStop(entry)}
                    >
                      <Square size={14} />
                    </button>
                  )}
                  {entry.canEdit && (
                    <button
                      className="icon-button"
                      aria-label={`Edit ${entry.categoryName} entry for ${entry.user.name}`}
                      onClick={() => onEdit(entry)}
                    >
                      <Pencil size={15} />
                    </button>
                  )}
                  {!!entry.waypoints?.length && (
                    <button
                      className="icon-button"
                      aria-label={`Timer locations for ${entry.user.name}'s ${entry.categoryName} entry`}
                      title="Timer locations"
                      onClick={() => onLocations(entry)}
                    >
                      <MapPin size={15} />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label={`View history for ${entry.user.name}'s ${entry.categoryName} entry`}
                    onClick={() => onHistory(entry)}
                  >
                    <History size={16} />
                  </button>
                  {entry.canDelete && (
                    <button
                      className="icon-button"
                      aria-label={`Delete ${entry.categoryName} entry for ${entry.user.name}`}
                      onClick={() => onDelete(entry)}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WeeklyTotals({ sheet }: { sheet: Timesheet }) {
  return (
    <section className="card table-card time-week-card">
      <div className="time-section-heading">
        <h2>Week by team member</h2>
        <p>Recorded payable time · running timers excluded</p>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Team member</th>
              {sheet.days.map((day) => (
                <th scope="col" key={day} className="numeric">
                  {dateLabel(day, { weekday: 'short' })}
                </th>
              ))}
              <th scope="col" className="numeric">
                Payable
              </th>
              <th scope="col" className="numeric">
                Unpaid
              </th>
            </tr>
          </thead>
          <tbody>
            {sheet.users.map((user) => (
              <tr key={user.id}>
                <td>
                  <strong>{user.name}</strong>
                </td>
                {sheet.days.map((day) => (
                  <td key={day} className="numeric">
                    {recordedDuration(
                      user.days.find((item) => item.date === day)?.payableSeconds || 0,
                      sheet.settings.displayFormat,
                    )}
                  </td>
                ))}
                <td className="numeric strong">
                  {recordedDuration(user.payableSeconds, sheet.settings.displayFormat)}
                </td>
                <td className="numeric">{recordedDuration(user.unpaidSeconds, sheet.settings.displayFormat)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!sheet.users.length && <Empty title="No recorded time this week" />}
    </section>
  );
}
