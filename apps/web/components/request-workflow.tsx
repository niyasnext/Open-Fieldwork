'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Archive, CalendarDays, Check, Clock3, MapPin, Pencil, Users, X } from 'lucide-react';
import {
  companyDateKey,
  companyDateTimeInput,
  date,
  getTimeZone,
  humanize,
  localInputToIso,
  save,
  time,
  type Assessment,
  type Client,
  type User,
  type Work,
} from '@/lib/api';
import { canNotifySchedule, scheduleChanged, scheduleKind, visitWhen, type ScheduleKind } from '@/lib/visit-schedule';
import { rescheduleNotice } from '@/lib/visit-edit';
import { assessmentBadge } from '@/lib/request-status';
import { TeamReminderField, VisitScheduleFields, readSchedule } from './visit-form';
import { teamReminderBody, teamReminderSummary } from '@/lib/team-reminder';
import { useResource } from '@/lib/hooks';
import { can, canComplete, canReschedule } from '@/lib/permissions';
import { Badge, Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select, value } from './ui';
import { WhatsappButton } from './whatsapp';
import { TargetChecklists } from './checklists/target-checklists';
import { CompleteAppointmentDialog } from './checklists/complete-appointment';
import { AppointmentRemindersButton } from './reminders/appointment-reminders';
import { mailQueued } from '@/lib/mail-delivery';

type WorkflowProps = { request: Work; user: User; notify: (message: string) => void };

export function RequestWorkflow({ request, user, notify }: WorkflowProps) {
  const [modal, setModal] = useState<'edit' | 'archive' | 'assessment' | null>(null);
  const terminal = ['ARCHIVED', 'CONVERTED'].includes(request.status);
  return (
    <>
      <section className="card">
        <SectionTitle
          title="Request management"
          description={
            request.requestedAt
              ? `Requested service date: ${date(request.requestedAt)}`
              : 'Keep the request clear before planning the work.'
          }
          action={
            !terminal &&
            can(user, { area: 'requests', level: 'EDIT' }) && (
              <div className="action-group">
                <Button variant="secondary" onClick={() => setModal('edit')}>
                  <Pencil size={14} />
                  Edit request
                </Button>
                {can(user, { area: 'requests', level: 'DELETE' }) && (
                  <Button variant="ghost" onClick={() => setModal('archive')}>
                    <Archive size={14} />
                    Archive
                  </Button>
                )}
              </div>
            )
          }
        />
        {terminal ? (
          <p className="prose-text">
            This request is {humanize(request.status).toLowerCase()} and can no longer be changed.
          </p>
        ) : (
          <p className="prose-text">
            Arrange an assessment to understand the work, or convert this request into a quote or job.
          </p>
        )}
      </section>
      {request.assessment ? (
        <AssessmentDetails assessment={{ ...request.assessment, request }} user={user} notify={notify} />
      ) : (
        <section className="card">
          <SectionTitle
            title="On-site assessment"
            description="Visit the property before finalizing the scope."
            action={
              !terminal &&
              can(user, { schedule: true }) && (
                <Button variant="secondary" onClick={() => setModal('assessment')}>
                  <CalendarDays size={15} />
                  Schedule assessment
                </Button>
              )
            }
          />
          <Empty
            title="No assessment scheduled"
            text={
              terminal
                ? 'This request has no assessment.'
                : 'Choose a date and assign someone to review the work on site.'
            }
          />
        </section>
      )}
      {modal === 'edit' && (
        <RequestEditor
          request={request}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            notify('Request updated.');
          }}
        />
      )}
      {modal === 'assessment' && (
        <AssessmentForm
          requestId={request.id}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            setModal(null);
            notify(message);
          }}
        />
      )}
      {modal === 'archive' && (
        <Modal title="Archive this request" onClose={() => setModal(null)}>
          <p className="confirm-copy">
            Archive “{request.title}”? Any scheduled or in-progress assessment will be cancelled. Archived requests
            cannot be edited or converted.
          </p>
          <Form
            onCancel={() => setModal(null)}
            submitLabel="Archive request"
            onSubmit={async () => {
              await save(`requests/${request.id}`, { action: 'archive' }, 'PATCH');
              setModal(null);
              notify('Request archived.');
            }}
          >
            <></>
          </Form>
        </Modal>
      )}
    </>
  );
}

function RequestEditor({ request, onClose, onSaved }: { request: Work; onClose: () => void; onSaved: () => void }) {
  // A request keeps its client; its property can change to another property of that client.
  const client = useResource<Client>(`clients/${request.clientId}`);
  const [openedVersion] = useState(request.updatedAt);
  return (
    <Modal title="Edit request" subtitle="Update your client’s requirements and service details." onClose={onClose}>
      {client.loading ? (
        <Loading />
      ) : client.error ? (
        <ErrorMessage message={client.error} retry={client.reload} />
      ) : (
        <Form
          onCancel={onClose}
          submitLabel="Save request"
          onSubmit={async (data) => {
            await save(
              `requests/${request.id}`,
              {
                title: value(data, 'title'),
                description: value(data, 'description'),
                propertyId: value(data, 'propertyId') || null,
                requestedAt: value(data, 'requestedAt')
                  ? localInputToIso(`${value(data, 'requestedAt')}T12:00:00`)
                  : null,
                expectedUpdatedAt: openedVersion,
              },
              'PATCH',
            );
            onSaved();
          }}
        >
          <Field label="Request title" required>
            <input name="title" defaultValue={request.title} maxLength={500} required />
          </Field>
          <Field label="Client" hint="A request keeps its client. For another client, create a new request.">
            <input value={client.data?.name ?? request.client?.name ?? ''} readOnly aria-readonly="true" />
          </Field>
          <Field label="Service property">
            <Select name="propertyId" defaultValue={request.propertyId || ''}>
              <option value="">No property selected</option>
              {client.data?.properties?.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name || property.address}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Requested service date"
            hint={`Date in ${getTimeZone()}; this does not schedule an assessment.`}
          >
            <input
              name="requestedAt"
              type="date"
              defaultValue={request.requestedAt ? companyDateTimeInput(request.requestedAt).slice(0, 10) : ''}
            />
          </Field>
          <Field label="Request details">
            <textarea name="description" defaultValue={request.description} rows={4} maxLength={5000} />
          </Field>
        </Form>
      )}
    </Modal>
  );
}

/** A timed, anytime or unscheduled ("Schedule later") assessment with optional team instructions. */
export function AssessmentForm({
  requestId,
  assessment,
  initialKind,
  timeOnly = false,
  canNotify = false,
  onClose,
  onSaved,
}: {
  requestId?: string;
  assessment?: Assessment;
  /** Notify client?: administrators may email the client a new time. */ canNotify?: boolean;
  /** A pipeline move to "Assessment scheduled" starts on a time. */ initialKind?: ScheduleKind;
  /** Only the date and time of an assigned assessment change. */ timeOnly?: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const team = useResource<User[]>('team');
  const requests = useResource<Work[]>(requestId || assessment ? null : 'requests');
  const [kind, setKind] = useState<ScheduleKind>(initialKind ?? (assessment ? scheduleKind(assessment) : 'TIMED'));
  const dated = !!assessment?.startAt;
  const [notifyClient, setNotifyClient] = useState(false);
  return (
    <Modal
      title={assessment ? (dated ? 'Reschedule assessment' : 'Schedule assessment') : 'Schedule an assessment'}
      subtitle={`An on-site assessment of a client request. Times are in ${getTimeZone()}.`}
      onClose={onClose}
    >
      <Form
        onCancel={onClose}
        submitLabel={assessment ? 'Save assessment' : kind === 'UNSCHEDULED' ? 'Add assessment' : 'Schedule assessment'}
        onSubmit={async (data) => {
          const schedule = readSchedule(data, kind);
          const instructions = value(data, 'instructions').trim();
          const body = timeOnly
            ? schedule
            : {
                ...schedule,
                instructions: instructions || null,
                assignedUserIds: data.getAll('assignedUserIds').map(String),
                ...(data.get('notifyTeam') === 'on' ? { notifyTeam: true } : {}),
                ...teamReminderBody(data, assessment ? (assessment.teamReminderMinutes ?? null) : undefined),
                ...(assessment?.status === 'CANCELLED' ? { status: 'SCHEDULED' } : {}),
              };
          const rescheduled = !!assessment && scheduleChanged(assessment, schedule, companyDateKey);
          await save(
            assessment
              ? `assessments/${assessment.id}`
              : `requests/${requestId || value(data, 'requestId')}/assessment`,
            body,
            assessment ? 'PATCH' : 'POST',
          );
          const done =
            schedule.schedule === 'UNSCHEDULED'
              ? assessment
                ? 'Assessment moved to the unscheduled list.'
                : 'Assessment added to the unscheduled list.'
              : assessment
                ? 'Assessment schedule updated.'
                : 'Assessment scheduled.';
          // As for visits, the notice goes only for a new time that is still ahead; the assessment is already saved, so a
          // failed notice is reported without undoing it.
          if (!(
            assessment &&
            canNotify &&
            notifyClient &&
            rescheduled &&
            canNotifySchedule(schedule, Date.now(), companyDateKey(new Date()))
          )) {
            onSaved(done);
            return;
          }
          try {
            await save(`assessments/${assessment.id}/reminders`, rescheduleNotice);
            onSaved(`${done} The client notice was ${mailQueued()}.`);
          } catch (failure) {
            onSaved(
              `${done} The client notice was not queued: ${failure instanceof Error ? failure.message : 'unknown error'}`,
            );
          }
        }}
      >
        {!requestId && !assessment && (
          <Field label="Request" required>
            <Select name="requestId" required>
              <option value="">Choose a request</option>
              {requests.data
                ?.filter((request) => !['ARCHIVED', 'CONVERTED'].includes(request.status) && !request.assessment)
                .map((request) => (
                  <option key={request.id} value={request.id}>
                    {request.title} · {request.client?.name}
                  </option>
                ))}
            </Select>
            {requests.error && <ErrorMessage message={requests.error} retry={requests.reload} />}
          </Field>
        )}
        {assessment?.clientConfirmedAt && (
          <p className="reminder-help">
            The client confirmed the current time on {date(assessment.clientConfirmedAt)}; a new date or time clears
            that confirmation.
          </p>
        )}
        {assessment &&
          kind !== 'UNSCHEDULED' &&
          (canNotify ? (
            <label className="inline-checkbox">
              <input
                type="checkbox"
                checked={notifyClient}
                onChange={(event) => setNotifyClient(event.target.checked)}
              />
              Email the client the new date or time (if it changed and is still ahead)
            </label>
          ) : (
            <p className="reminder-help">Administrators can email the client about a new time.</p>
          ))}
        <VisitScheduleFields
          noun="assessment"
          kind={kind}
          onKind={setKind}
          startAt={assessment?.startAt && !assessment.anytime ? companyDateTimeInput(assessment.startAt) : undefined}
          endAt={assessment?.endAt && !assessment.anytime ? companyDateTimeInput(assessment.endAt) : undefined}
          date={assessment?.anytime && assessment.startAt ? companyDateKey(assessment.startAt) : undefined}
        />
        {timeOnly ? (
          <p className="reminder-help">
            You can change the date and time of assessments you are assigned to. The team and instructions stay as they
            are.
          </p>
        ) : (
          <>
            <Field label="Instructions" hint="Notes for the team doing the assessment. Not shown to the client.">
              <textarea name="instructions" rows={3} maxLength={5000} defaultValue={assessment?.instructions ?? ''} />
            </Field>
            <div className="field">
              <span>Assigned team members</span>
              {team.loading ? (
                <p className="muted">Loading team…</p>
              ) : team.error ? (
                <ErrorMessage message={team.error} retry={team.reload} />
              ) : (
                <div className="checkbox-list">
                  {team.data?.map((member) => (
                    <label key={member.id}>
                      <input
                        name="assignedUserIds"
                        type="checkbox"
                        value={member.id}
                        defaultChecked={assessment?.assignments?.some((assignment) => assignment.userId === member.id)}
                      />
                      <span>
                        {member.name}
                        <small>{humanize(member.role)}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <small>Leave empty for an unassigned assessment.</small>
            </div>
            {kind !== 'UNSCHEDULED' && (
              <label className="inline-checkbox">
                <input type="checkbox" name="notifyTeam" />
                {assessment ? 'Email people added to the team' : 'Email team when assigned'}
              </label>
            )}
            {kind === 'TIMED' && <TeamReminderField defaultValue={assessment?.teamReminderMinutes} />}
          </>
        )}
      </Form>
    </Modal>
  );
}

export function AssessmentDetails({
  assessment,
  user,
  notify,
  onChanged,
  compact = false,
}: {
  assessment: Assessment;
  user: User;
  notify: (message: string) => void;
  onChanged?: () => void;
  compact?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [change, setChange] = useState<string | null>(null);
  const office = user.role !== 'FIELD';
  const terminalRequest = assessment.request?.status === 'ARCHIVED';
  // A booking awaiting approval keeps its held time until it is accepted or declined on the request.
  const held = !!assessment.request?.approvalPending;
  const mutable = assessment.status !== 'COMPLETED' && !terminalRequest && !held;
  const actionable = mutable && assessment.status !== 'CANCELLED';
  // An unscheduled assessment is given a date before it is started or completed.
  const dated = !!assessment.startAt;
  const when = visitWhen(assessment, {
    day: (iso) => date(iso, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }),
    time: (iso) => time(iso),
  });
  const changed = (message: string) => {
    setEditing(false);
    setChange(null);
    notify(message);
    onChanged?.();
  };
  const content = (
    <>
      <SectionTitle
        title="On-site assessment"
        description={
          compact ? assessment.request?.title : dated ? `Scheduled in ${getTimeZone()}` : 'Not scheduled yet'
        }
        action={<Badge status={assessmentBadge(assessment)} />}
      />
      <div className="assessment-facts">
        <div>
          <CalendarDays size={17} />
          <span>{when.day}</span>
        </div>
        <div>
          <Clock3 size={17} />
          <span>{when.time}</span>
        </div>
        <div>
          <Users size={17} />
          <span>{assessment.assignments?.map((assignment) => assignment.user.name).join(', ') || 'Unassigned'}</span>
        </div>
        {compact && assessment.request?.property?.address && (
          <div>
            <MapPin size={17} />
            <span>{assessment.request.property.address}</span>
          </div>
        )}
      </div>
      {/* Message the client about this assessment from WhatsApp. */}
      <div className="action-group">
        <WhatsappButton user={user} kind="ASSESSMENT" id={assessment.id} notify={notify} />
      </div>
      {assessment.instructions && (
        <p className="prose-text assessment-description">
          <strong>Instructions:</strong> {assessment.instructions}
        </p>
      )}
      {/* The team reminder applies to a set time only. */}
      {office && dated && !assessment.anytime && teamReminderSummary(assessment.teamReminderMinutes) && (
        <p className="muted assessment-description">{teamReminderSummary(assessment.teamReminderMinutes)}</p>
      )}
      {!dated && actionable && (
        <p className="info-note assessment-description">
          Give this assessment a date before starting or completing it.
        </p>
      )}
      {held && (
        <p className="info-note assessment-description">
          Booked online and awaiting approval. Accept or decline the booking on the request before changing, starting or
          completing it.
        </p>
      )}
      {/* The client confirmed this time in the client hub. */}
      {assessment.clientConfirmedAt && dated && (
        <p className="info-note assessment-description appointment-confirmed">
          <Check size={14} /> The client confirmed this time on {date(assessment.clientConfirmedAt)}.
        </p>
      )}
      {compact && assessment.request?.description && (
        <p className="prose-text assessment-description">{assessment.request.description}</p>
      )}
      {compact && assessment.request?.client && (
        <p className="prose-text assessment-description">
          {assessment.request.client.name}
          {assessment.request.client.phone && (
            <>
              {' '}
              · <a href={`tel:${assessment.request.client.phone}`}>{assessment.request.client.phone}</a>
            </>
          )}
        </p>
      )}
      {(mutable || (compact && office)) && (
        <div className="assessment-actions">
          {actionable && dated && canComplete(user, assessment, 'requests') && assessment.status === 'SCHEDULED' && (
            <Button variant="secondary" onClick={() => setChange('IN_PROGRESS')}>
              Start assessment
            </Button>
          )}
          {actionable && dated && canComplete(user, assessment, 'requests') && (
            <Button onClick={() => setChange('COMPLETED')}>
              <Check size={15} />
              Complete assessment
            </Button>
          )}
          {office &&
            (can(user, { schedule: true }) || (assessment.status === 'SCHEDULED' && canReschedule(user, assessment))) &&
            mutable &&
            ['SCHEDULED', 'CANCELLED'].includes(assessment.status) && (
              <Button variant={dated ? 'secondary' : 'primary'} onClick={() => setEditing(true)}>
                <CalendarDays size={15} />
                {dated ? 'Reschedule' : 'Schedule'}
              </Button>
            )}
          {office && can(user, { scheduleDelete: true }) && actionable && (
            <Button variant="ghost" onClick={() => setChange('CANCELLED')}>
              <X size={15} />
              Cancel assessment
            </Button>
          )}
          {office && dated && assessment.status === 'SCHEDULED' && (
            <AppointmentRemindersButton kind="ASSESSMENT" id={assessment.id} user={user} notify={notify} />
          )}
          {compact && office && assessment.request && (
            <Link className="button ghost" href={`/requests/${assessment.request.id}`}>
              View request
            </Link>
          )}
        </div>
      )}
      <TargetChecklists
        kind="assessments"
        id={assessment.id}
        user={user}
        notify={notify}
        canAttach={actionable}
        compact
      />
    </>
  );
  return (
    <>
      {compact ? content : <section className="card">{content}</section>}
      {editing && (
        <AssessmentForm
          assessment={assessment}
          canNotify={user.role === 'ADMIN'}
          timeOnly={!can(user, { schedule: true })}
          onClose={() => setEditing(false)}
          onSaved={changed}
        />
      )}
      {change === 'COMPLETED' ? (
        <CompleteAppointmentDialog
          kind="assessments"
          id={assessment.id}
          user={user}
          notify={notify}
          onClose={() => setChange(null)}
          onCompleted={() => changed('Assessment completed.')}
        />
      ) : (
        change && (
          <Modal title={`${change === 'CANCELLED' ? 'Cancel' : 'Start'} assessment`} onClose={() => setChange(null)}>
            <p className="confirm-copy">
              {change === 'CANCELLED'
                ? 'Cancel this assessment? It will remain in the record and can be explicitly rescheduled later.'
                : 'Mark this assessment as in progress.'}
            </p>
            <Form
              onCancel={() => setChange(null)}
              submitLabel={change === 'CANCELLED' ? 'Cancel assessment' : 'Start assessment'}
              onSubmit={async () => {
                await save(`assessments/${assessment.id}`, { status: change }, 'PATCH');
                changed(`Assessment ${humanize(change).toLowerCase()}.`);
              }}
            >
              <></>
            </Form>
          </Modal>
        )
      )}
    </>
  );
}
