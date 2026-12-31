'use client';

import { useState } from 'react';
import { CalendarClock, CalendarRange, ClipboardCheck, Pencil, Plus, Repeat } from 'lucide-react';
import { date, time, type User, type Visit, type Work } from '@/lib/api';
import { describeRecurrence } from '@/lib/recurrence';
import { ChangeSeriesDialog } from '../series-change';
import { seriesDay } from '../series-fields';
import { Badge, Button, Empty, Modal, SectionTitle } from '../ui';
import { TargetChecklists } from './target-checklists';
import { CompleteAppointmentDialog } from './complete-appointment';
import { WhatsappButton } from '../whatsapp';
import { AppointmentRemindersButton } from '../reminders/appointment-reminders';
import { EditVisitDialog } from '../visit-edit';
import { can, canComplete, canReschedule } from '@/lib/permissions';
import { movable } from '@/lib/visit-moves';
import { MoveVisitsDialog } from '../visit-moves';
import { visitWhen } from '@/lib/visit-schedule';

const when = (visit: Visit) =>
  visitWhen(visit, { day: (iso) => date(iso, { weekday: 'long', month: 'short', day: 'numeric' }), time });

export function JobVisits({
  job,
  user,
  refresh,
  notify,
  onSchedule,
}: {
  job: Work;
  user: User;
  refresh: number;
  notify: (message: string) => void;
  onSchedule: () => void;
}) {
  const [forms, setForms] = useState<Visit | null>(null),
    [completing, setCompleting] = useState<Visit | null>(null),
    [editing, setEditing] = useState<Visit | null>(null);
  // On an active one-off job, scheduled visits can be selected and moved to new dates together.
  const [selected, setSelected] = useState<string[]>([]),
    [moving, setMoving] = useState(false);
  // Change the repeating schedule from today, or from a visit (its edit dialog).
  const [changing, setChanging] = useState<{ visit?: Visit } | null>(null);
  const canChangeSeries = !!job.recurrence && job.status === 'ACTIVE' && can(user, { schedule: true });
  const canMove =
    job.status === 'ACTIVE' &&
    !job.recurrence &&
    can(user, { schedule: true }) &&
    (job.visits?.filter(movable).length ?? 0) > 0;
  const chosen = job.visits?.filter((visit) => selected.includes(visit.id) && movable(visit)) ?? [];
  return (
    <>
      <section className="card">
        <SectionTitle
          title="Visits"
          description={
            job.recurrence ? `${describeRecurrence(job.recurrence, seriesDay)} · manual invoicing` : undefined
          }
          action={
            job.status === 'ACTIVE' &&
            can(user, { schedule: true }) && (
              <div className="action-group">
                {canMove && chosen.length > 0 && (
                  <Button variant="secondary" onClick={() => setMoving(true)}>
                    <CalendarRange size={15} />
                    Move dates ({chosen.length})
                  </Button>
                )}
                {canChangeSeries && (
                  <Button variant="secondary" onClick={() => setChanging({})}>
                    <Repeat size={15} />
                    Change schedule
                  </Button>
                )}
                <Button variant="ghost" onClick={onSchedule}>
                  <Plus size={16} />
                  Schedule visit
                </Button>
              </div>
            )
          }
        />
        {canMove && <p className="visit-move-hint">Select visits to move them to new dates together.</p>}
        {job.visits?.length ? (
          <div className="visit-list">
            {job.visits.map((visit) => (
              <div className="visit-row checklist-visit-row" id={`visit-${visit.id}`} key={visit.id}>
                {canMove &&
                  (movable(visit) ? (
                    <input
                      type="checkbox"
                      className="visit-select"
                      aria-label={`Select the visit on ${when(visit).day}`}
                      checked={selected.includes(visit.id)}
                      onChange={(event) =>
                        setSelected((current) =>
                          event.target.checked ? [...current, visit.id] : current.filter((id) => id !== visit.id),
                        )
                      }
                    />
                  ) : (
                    <span className="visit-select" aria-hidden="true" />
                  ))}
                {visit.startAt ? (
                  <span className="date-tile">
                    <strong>{date(visit.startAt, { day: 'numeric' })}</strong>
                    <small>{date(visit.startAt, { month: 'short' })}</small>
                  </span>
                ) : (
                  <span className="date-tile unscheduled-tile" aria-hidden="true">
                    <CalendarClock size={18} />
                  </span>
                )}
                <div className="visit-info">
                  <strong>{when(visit).day}</strong>
                  <span>{when(visit).time}</span>
                  {visit.status === 'COMPLETED' && visit.completedAt && (
                    <small className="visit-completed">
                      Completed {date(visit.completedAt)}
                      {visit.completedBy ? ` by ${visit.completedBy.name}` : ''}
                    </small>
                  )}
                </div>
                <Badge status={visit.status} />
                <div className="checklist-visit-actions">
                  {visit.clientConfirmedAt && (
                    <span className="badge green">
                      <span />
                      Client confirmed
                    </span>
                  )}
                  {visit.startAt && (
                    <AppointmentRemindersButton kind="VISIT" id={visit.id} user={user} notify={notify} />
                  )}
                  {visit.startAt && visit.status !== 'CANCELLED' && (
                    <WhatsappButton user={user} kind="VISIT" id={visit.id} notify={notify} />
                  )}
                  {canReschedule(user, visit) && !['COMPLETED', 'CANCELLED'].includes(visit.status) && (
                    <Button variant={visit.startAt ? 'ghost' : 'secondary'} onClick={() => setEditing(visit)}>
                      <Pencil size={14} />
                      {visit.startAt ? 'Edit' : 'Schedule'}
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => setForms(visit)}>
                    <ClipboardCheck size={14} />
                    Checklists
                  </Button>
                  {visit.startAt &&
                    !['COMPLETED', 'CANCELLED'].includes(visit.status) &&
                    canComplete(user, visit, 'jobs') && (
                      <Button variant="secondary" onClick={() => setCompleting(visit)}>
                        Complete
                      </Button>
                    )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Empty title="No visits scheduled" text="Add a visit to put this job on your team’s calendar." />
        )}
      </section>
      <TargetChecklists
        kind="jobs"
        id={job.id}
        user={user}
        refresh={refresh}
        notify={notify}
        visits={job.visits}
        canAttach={job.status === 'ACTIVE'}
      />
      {forms && (
        <Modal
          title={`Visit checklists · ${forms.startAt ? date(forms.startAt) : 'Unscheduled'}`}
          subtitle={when(forms).time}
          onClose={() => setForms(null)}
          wide
        >
          <TargetChecklists
            kind="visits"
            id={forms.id}
            user={user}
            refresh={refresh}
            notify={notify}
            canAttach={
              !['COMPLETED', 'CANCELLED'].includes(
                job.visits?.find((visit) => visit.id === forms.id)?.status || forms.status,
              )
            }
            compact
          />
        </Modal>
      )}
      {moving && chosen.length > 0 && (
        <MoveVisitsDialog
          jobId={job.id}
          visits={chosen}
          onClose={() => setMoving(false)}
          onMoved={(moved) => {
            setMoving(false);
            setSelected([]);
            notify(moved === 1 ? '1 visit moved.' : `${moved} visits moved.`);
          }}
        />
      )}
      {editing && (
        <EditVisitDialog
          visit={editing}
          user={user}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
          }}
          onChangeSeries={
            canChangeSeries
              ? () => {
                  setChanging({ visit: editing });
                  setEditing(null);
                }
              : undefined
          }
        />
      )}
      {changing && (
        <ChangeSeriesDialog
          jobId={job.id}
          visit={changing.visit}
          onClose={() => setChanging(null)}
          onSaved={(message) => {
            setChanging(null);
            notify(message);
          }}
        />
      )}
      {completing && (
        <CompleteAppointmentDialog
          kind="visits"
          id={completing.id}
          user={user}
          notify={notify}
          onClose={() => setCompleting(null)}
          onCompleted={() => {
            setCompleting(null);
            notify('Visit completed.');
          }}
        />
      )}
    </>
  );
}
