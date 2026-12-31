'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CalendarClock, ClipboardList, GripVertical, X } from 'lucide-react';
import { date, money, save, type Assessment, type User, type Visit } from '@/lib/api';
import { can } from '@/lib/permissions';
import {
  isUnscheduledSort,
  moveBy,
  moveTo,
  sortUnscheduled,
  unscheduledSorts,
  type UnscheduledSort,
} from '@/lib/unscheduled';
import { Button, ErrorMessage, Select } from './ui';

const SORT_KEY = 'open-fieldwork.unscheduled-sort';
/** The drag data a visit carries between the calendar and the unscheduled drawer (its id). */
export const VISIT_DRAG = 'application/x-open-fieldwork-visit';
type Resource<T> = { data?: T | null; error?: string; reload: () => Promise<unknown> | void };

/**
 * A drawer beside the schedule with the job visits (and, for staff, the assessments) that have no date yet. Visits
 * sort by date added, client name, value or the company's manual order; with a crew filter it shows that crew's work
 * and everything unassigned, so unassigned work is never hidden.
 */
export function UnscheduledDrawer({
  user,
  visits,
  assessments,
  crewFiltered,
  onScheduleVisit,
  onScheduleAssessment,
  onDropVisit,
  onClose,
}: {
  user: User;
  visits: Resource<Visit[]>;
  assessments: Resource<Assessment[]>;
  crewFiltered: boolean;
  onScheduleVisit: (visit: Visit) => void;
  onScheduleAssessment: (assessment: Assessment) => void;
  /** A dated visit dragged from the calendar onto the drawer, to be moved to the unscheduled list. */
  onDropVisit: (visitId: string) => void;
  onClose: () => void;
}) {
  const [dropping, setDropping] = useState(false);
  const pricing = user.role !== 'FIELD' && can(user, { switch: 'showPricing' });
  const schedules = user.role !== 'FIELD' && can(user, { schedule: true });
  const sorts = unscheduledSorts.filter((sort) => sort.value !== 'value' || pricing);
  const [sort, setSortState] = useState<UnscheduledSort>('added');
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SORT_KEY);
      if (isUnscheduledSort(saved) && (saved !== 'value' || pricing)) setSortState(saved);
    } catch {}
  }, [pricing]);
  const setSort = (value: UnscheduledSort) => {
    setSortState(value);
    try {
      localStorage.setItem(SORT_KEY, value);
    } catch {}
  };
  // The manual order shows the change at once and saves it for everyone (its first 500 visits; the rest follow, oldest
  // first); a refused save reloads the saved order.
  const [order, setOrder] = useState<string[] | null>(null),
    [error, setError] = useState(''),
    [dragging, setDragging] = useState<string | null>(null);
  useEffect(() => {
    setOrder(null);
  }, [visits.data]);
  const sorted = sortUnscheduled(visits.data ?? [], sort);
  const rows =
    sort === 'manual' && order
      ? order.map((id) => sorted.find((visit) => visit.id === id)).filter((visit): visit is Visit => !!visit)
      : sorted;
  // The saved order covers every unscheduled visit, so it is changed only while all of them show (no crew filter).
  const ordering = sort === 'manual' && schedules && !crewFiltered;
  async function reorder(next: string[]) {
    if (next === ids) return;
    setOrder(next);
    setError('');
    try {
      await save('visits/unscheduled-order', { visitIds: next.slice(0, 500) }, 'PUT');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Unable to save the order.');
      setOrder(null);
      void visits.reload();
    }
  }
  const ids = rows.map((visit) => visit.id);
  const count = (visits.data?.length ?? 0) + (assessments.data?.length ?? 0);
  // Rows can be dragged onto a calendar day, and a dated visit
  // dragged here from the calendar is moved to the unscheduled list. Reordering stays inside the list.
  const external = (event: React.DragEvent) => !dragging && event.dataTransfer.types.includes(VISIT_DRAG);
  return (
    <aside
      id="unscheduled-drawer"
      className={`card unscheduled-drawer${dropping ? ' drop-ok' : ''}`}
      aria-labelledby="unscheduled-heading"
      onDragOver={(event) => {
        if (!schedules || !external(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        setDropping(false);
        if (!schedules || !external(event)) return;
        event.preventDefault();
        const id = event.dataTransfer.getData(VISIT_DRAG);
        if (id && !visits.data?.some((visit) => visit.id === id)) onDropVisit(id);
      }}
    >
      <div className="unscheduled-drawer-head">
        <h2 id="unscheduled-heading">
          Unscheduled <span className="count-chip">{count}</span>
        </h2>
        <button type="button" className="icon-button" aria-label="Close unscheduled drawer" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <p className="muted">
        Work without a date yet. Give each one a date or time when you are ready.
        {crewFiltered ? ' Showing this crew’s work and everything unassigned.' : ''}
      </p>
      <div className="unscheduled-sort">
        <label htmlFor="unscheduled-sort">Sort</label>
        <Select id="unscheduled-sort" value={sort} onChange={(event) => setSort(event.target.value as UnscheduledSort)}>
          {sorts.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
      {sort === 'manual' && (
        <p className="checklist-help">
          {!schedules
            ? 'The order your office has set.'
            : crewFiltered
              ? 'The saved order. Show all team members to change it.'
              : 'Drag visits, or use the arrows, to set the order your team works through them. Everyone sees the same order.'}
        </p>
      )}
      {error && <ErrorMessage message={error} />}
      {visits.error && <ErrorMessage message={`Unscheduled visits: ${visits.error}`} retry={visits.reload} />}
      <h3 className="unscheduled-group">
        Job visits <span className="muted">{rows.length}</span>
      </h3>
      {rows.length ? (
        <ol className="unscheduled-list">
          {rows.map((visit, index) => (
            <li
              key={visit.id}
              className={`unscheduled-row${dragging === visit.id ? ' dragging' : ''}`}
              draggable={schedules}
              onDragStart={(event) => {
                if (ordering) setDragging(visit.id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData(VISIT_DRAG, visit.id);
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(event) => {
                if (ordering && dragging) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging) void reorder(moveTo(ids, dragging, visit.id));
                setDragging(null);
              }}
            >
              {ordering ? (
                <span className="unscheduled-grip" aria-hidden="true">
                  <GripVertical size={16} />
                </span>
              ) : (
                <span className="square-icon">
                  <CalendarClock size={17} />
                </span>
              )}
              <div>
                <Link href={`/jobs/${visit.jobId}`}>
                  <strong>{visit.job?.title || 'Service visit'}</strong>
                </Link>
                <small>
                  {visit.job?.client?.name || 'Client'} · added {date(visit.createdAt)}
                </small>
                <small>
                  {visit.assignments
                    ?.map((assignment) => assignment.user?.name)
                    .filter(Boolean)
                    .join(', ') || 'Unassigned'}
                  {pricing && typeof visit.job?.totalCents === 'number' ? ` · ${money(visit.job.totalCents)}` : ''}
                </small>
              </div>
              <div className="unscheduled-actions">
                {ordering && (
                  <>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move ${visit.job?.title || 'visit'} up`}
                      disabled={index === 0}
                      onClick={() => void reorder(moveBy(ids, visit.id, -1))}
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move ${visit.job?.title || 'visit'} down`}
                      disabled={index === rows.length - 1}
                      onClick={() => void reorder(moveBy(ids, visit.id, 1))}
                    >
                      <ArrowDown size={14} />
                    </button>
                  </>
                )}
                {schedules && (
                  <Button variant="secondary" onClick={() => onScheduleVisit(visit)}>
                    Schedule
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        !visits.error && <p className="muted unscheduled-empty">No job visits are waiting for a date.</p>
      )}
      {user.role !== 'FIELD' && (
        <>
          <h3 className="unscheduled-group">
            Assessments <span className="muted">{assessments.data?.length ?? 0}</span>
          </h3>
          {assessments.error && (
            <ErrorMessage message={`Unscheduled assessments: ${assessments.error}`} retry={assessments.reload} />
          )}
          {assessments.data?.length ? (
            <ol className="unscheduled-list">
              {[...assessments.data]
                .sort((a, b) =>
                  sort === 'client'
                    ? (a.request?.client?.name ?? '').localeCompare(b.request?.client?.name ?? '', undefined, {
                        sensitivity: 'base',
                      })
                    : (a.createdAt ?? '').localeCompare(b.createdAt ?? ''),
                )
                .map((item) => (
                  <li key={item.id} className="unscheduled-row">
                    <span className="square-icon">
                      <ClipboardList size={17} />
                    </span>
                    <div>
                      <Link href={`/requests/${item.request?.id || item.requestId}`}>
                        <strong>{item.request?.title || 'On-site assessment'}</strong>
                      </Link>
                      <small>
                        {item.request?.client?.name || 'Client'}
                        {item.createdAt ? ` · added ${date(item.createdAt)}` : ''}
                      </small>
                      <small>
                        {item.assignments?.map((assignment) => assignment.user.name).join(', ') || 'Unassigned'}
                      </small>
                    </div>
                    {schedules && (
                      <div className="unscheduled-actions">
                        <Button variant="secondary" onClick={() => onScheduleAssessment(item)}>
                          Schedule
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
            </ol>
          ) : (
            !assessments.error && <p className="muted unscheduled-empty">No assessments are waiting for a date.</p>
          )}
        </>
      )}
    </aside>
  );
}
