'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  MapPin,
  MapPinned,
  ListTodo,
  Plus,
  Settings2,
  Users,
} from 'lucide-react';
import {
  time,
  dayStartIso,
  companyDateKey,
  companyDateTimeInput,
  localDateInput,
  getHourCycle,
  getTimeZone,
  visitTimeRange,
  type Assessment,
  type Visit,
} from '@/lib/api';
import { defaultScheduleSettings, inputAt, isWeekend, movedTo, type ScheduleSettings } from '@/lib/calendar-time';
import { ScheduleSettingsDialog } from './schedule-settings';
import { showToday, TimeGrid, type GridItem } from './calendar-time-grid';
import { dropOnDay, type VisitPreset } from '@/lib/visit-schedule';
import { can, nameAndAddressOnly } from '@/lib/permissions';
import { AssignedVisitDialog } from './assigned-visit';
import { EditVisitDialog } from './visit-edit';
import { useAll, useResource } from '@/lib/hooks';
import { Badge, Button, Empty, ErrorMessage, Loading, Modal, MoreActions, MoreFilters, Select } from './ui';
import { CrewFilter, ManageCrewsDialog } from './crews';
import { UnscheduledDrawer, VISIT_DRAG } from './unscheduled-drawer';
import { ScheduleMapDrawer } from './schedule-map';
import { useMapsConfig } from './maps';
import { VisitForm } from './work';
import { AssessmentDetails, AssessmentForm } from './request-workflow';
import type { PageProps } from './workspace';
import type { InvoicingReminder } from '@/lib/invoicing-types';
import { shiftDate } from '@/lib/time-presentation';
import { CalendarInvoicingCard, useCalendarInvoicing } from './invoicing/calendar-reminders';
import { InvoicingReminderDialog } from './invoicing/reminder-dialog';
import { CalendarTaskCard, CalendarTaskDialog } from './calendar-tasks';
import { TaskDetailsDialog, TaskFormDialog, TeamTaskCard } from './schedule-tasks';
import { mayAddTasks, type TeamTask } from '@/lib/schedule-tasks';
import { EventDetailsDialog, EventFormDialog, TeamEventCard } from './schedule-events';
import { eventPassed, mayAddEvents, type TeamEvent } from '@/lib/schedule-events';
import type { ScheduleTask } from '@/lib/pipeline';
import { monthGrid, moreLabel, MONTH_CELL_LIMIT, shiftMonth } from '@/lib/calendar-month';
import { emptySelection, isSelected, toggleSelection, type Selection } from '@/lib/bulk-schedule';
import { BulkSchedulePanel } from './bulk-schedule';

// 'teamTask' is a schedule task; 'task' is a pipeline task due that day.
type CalendarEntry =
  | { type: 'visit'; record: Visit }
  | { type: 'assessment'; record: Assessment }
  | { type: 'invoicing'; record: InvoicingReminder }
  | { type: 'task'; record: ScheduleTask }
  | { type: 'teamTask'; record: TeamTask }
  | { type: 'event'; record: TeamEvent };
// Calendar entries always have a date: the range query never returns unscheduled visits.
const entryDate = (entry: CalendarEntry) =>
  entry.type === 'invoicing'
    ? entry.record.dueDate
    : entry.type === 'task'
      ? (entry.record.dueOn ?? '')
      : companyDateKey(entry.record.startAt ?? '');
const isTask = (entry: CalendarEntry) => entry.type === 'task' || entry.type === 'teamTask';
// Within a day: internal invoicing first, then tasks (they have no time), then appointments by start.
const entryRank = (entry: CalendarEntry) =>
  entry.type === 'invoicing'
    ? 0
    : entry.type === 'task' || ((entry.type === 'teamTask' || entry.type === 'event') && entry.record.anytime)
      ? 1
      : 2;
const entryStatus = (entry: CalendarEntry) =>
  entry.type === 'task' || entry.type === 'teamTask'
    ? entry.record.completedAt
      ? 'COMPLETED'
      : 'SCHEDULED'
    : entry.type === 'event'
      ? eventPassed(entry.record, new Date())
        ? 'COMPLETED'
        : 'SCHEDULED'
      : entry.type === 'invoicing'
        ? null
        : entry.record.status;

export function Schedule({ refresh, notify, user }: PageProps) {
  const [anchor, setAnchor] = useState(() => new Date(`${companyDateKey(new Date())}T12:00:00`));
  const [view, setView] = useState<'week' | 'day' | 'month' | 'list'>('week');
  const [create, setCreate] = useState<'visit' | 'assessment' | null>(null);
  const [status, setStatus] = useState('all');
  const [type, setType] = useState('all');
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [invoicingId, setInvoicingId] = useState<string | null>(null),
    [invoicingState, setInvoicingState] = useState('OPEN');
  const [scheduling, setScheduling] = useState<Visit | null>(null);
  // Visits dragged to another day, from the unscheduled drawer onto a day, or back to the drawer open
  // the visit editor with the new day (or "Schedule later") filled in; saving there is the confirmation.
  const [moving, setMoving] = useState<{ visit: Visit; preset: VisitPreset } | null>(null),
    [dropDay, setDropDay] = useState<string | null>(null);
  const canMove = user.role !== 'FIELD' && can(user, { schedule: true });
  // Filter the calendar by crew and manage crews from the schedule.
  const [crewId, setCrewId] = useState(''),
    [managingCrews, setManagingCrews] = useState(false);
  // Choose several appointments, then move them and/or give them a new team.
  const [bulkOpen, setBulkOpen] = useState(false),
    [selection, setSelection] = useState<Selection>(emptySelection);
  const closeBulk = () => {
    setBulkOpen(false);
    setSelection(emptySelection);
  };
  // The first day of the week (time settings) starts the schedule week; Monday by default.
  const weekStartsOn = useResource<{ weekStartsOn: number }>('time-settings').data?.weekStartsOn ?? 1;
  // The viewer's own schedule settings.
  const [settingsChanged, setSettingsChanged] = useState(0),
    [editingSettings, setEditingSettings] = useState(false);
  const settings = useResource<ScheduleSettings>('schedule-settings', settingsChanged).data ?? defaultScheduleSettings;
  // "Show weekends": when off, Saturday and Sunday leave the Week and Month views and the weekdays widen.
  const shown = (key: string) => settings.showWeekends || view === 'day' || view === 'list' || !isWeekend(key);
  // The month view shows the whole weeks that cover the anchor's month.
  const grid = useMemo(
    () => (view === 'month' ? monthGrid(localDateInput(anchor), weekStartsOn) : null),
    [anchor, view, weekStartsOn],
  );
  const { start, end, days } = useMemo(() => {
    if (grid) {
      const at = (key: string) => new Date(`${key}T12:00:00`);
      return { start: at(grid.start), end: at(grid.end), days: grid.days.map((day) => at(day.key)) };
    }
    const start = new Date(anchor);
    start.setHours(12, 0, 0, 0);
    if (view !== 'day') start.setDate(start.getDate() - ((start.getDay() - weekStartsOn + 7) % 7));
    const end = new Date(start);
    end.setDate(end.getDate() + (view === 'day' ? 1 : 7));
    return {
      start,
      end,
      days: Array.from({ length: view === 'day' ? 1 : 7 }, (_, index) => {
        const day = new Date(start);
        day.setDate(day.getDate() + index);
        return day;
      }),
    };
  }, [anchor, view, weekStartsOn, grid]);
  const dateQuery = `from=${encodeURIComponent(dayStartIso(localDateInput(start)))}&to=${encodeURIComponent(dayStartIso(localDateInput(end)))}`;
  const crewQuery = crewId ? `&crewId=${encodeURIComponent(crewId)}` : '';
  // Visits are jobs' and assessments are requests'; an office user with the area off loads none.
  // With client access at NAME_ADDRESS the jobs area is off, but their own visits stay on their schedule.
  const restricted = nameAndAddressOnly(user);
  const [openVisit, setOpenVisit] = useState<Visit | null>(null);
  const seesVisits = user.role !== 'OFFICE' || can(user, { area: 'jobs', level: 'VIEW' }) || restricted,
    seesAssessments = user.role !== 'OFFICE' || can(user, { area: 'requests', level: 'VIEW' });
  const visits = useAll<Visit>(seesVisits ? `visits?${dateQuery}${crewQuery}` : null, refresh);
  // Unscheduled visits wait in their own list until someone gives them a date. They sit in a
  // drawer beside the calendar; a crew filter shows that crew's and all unassigned work.
  const unscheduled = useAll<Visit>(seesVisits ? `visits?unscheduled=true${crewQuery}` : null, refresh);
  const assessments = useAll<Assessment>(seesAssessments ? `assessments?${dateQuery}${crewQuery}` : null, refresh);
  // Assessments saved with "Schedule later" wait in the same panel.
  const unscheduledAssessments = useAll<Assessment>(
    user.role === 'FIELD' || !seesAssessments ? null : `assessments?unscheduled=true${crewQuery}`,
    refresh,
  );
  const unscheduledCount = (unscheduled.data?.length ?? 0) + (unscheduledAssessments.data?.length ?? 0);
  // Open while anything waits, until the viewer closes it (remembered on this device).
  const [drawerChoice, setDrawerChoice] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      const saved = localStorage.getItem('open-fieldwork.unscheduled-drawer');
      if (saved) setDrawerChoice(saved === 'open');
    } catch {}
  }, []);
  const drawerOpen = drawerChoice ?? unscheduledCount > 0;
  const toggleDrawer = (open: boolean) => {
    setDrawerChoice(open);
    try {
      localStorage.setItem('open-fieldwork.unscheduled-drawer', open ? 'open' : 'closed');
    } catch {}
  };
  // The map drawer, offered when maps are set up; open or closed is remembered on this device.
  const mapsConfig = useMapsConfig();
  const [mapChoice, setMapChoice] = useState(false);
  useEffect(() => {
    try {
      setMapChoice(localStorage.getItem('open-fieldwork.map-drawer') === 'open');
    } catch {}
  }, []);
  const mapOpen = !!mapsConfig?.configured && mapChoice;
  const toggleMap = (open: boolean) => {
    setMapChoice(open);
    try {
      localStorage.setItem('open-fieldwork.map-drawer', open ? 'open' : 'closed');
    } catch {}
  };
  const sideOpen = drawerOpen || mapOpen;
  const [schedulingAssessment, setSchedulingAssessment] = useState<Assessment | null>(null);
  // Invoicing reminders belong to invoices, and opportunity tasks
  // to requests and quotes; an office user with one of those off loads none instead of seeing a refusal on the schedule.
  const invoicing = useCalendarInvoicing(
    localDateInput(start),
    shiftDate(localDateInput(end), -1),
    invoicingState,
    user.role !== 'FIELD' && can(user, { area: 'invoices', level: 'VIEW' }),
    refresh,
  );
  const seesOpportunityTasks =
    user.role !== 'OFFICE' ||
    (can(user, { area: 'requests', level: 'VIEW' }) && can(user, { area: 'quotes', level: 'VIEW' }));
  // Opportunity tasks due in this period (everyone's for people with
  // pipeline access, otherwise the viewer's own).
  const [taskChanged, setTaskChanged] = useState(0),
    [openTask, setOpenTask] = useState<ScheduleTask | null>(null);
  const tasks = useResource<ScheduleTask[]>(
    seesOpportunityTasks
      ? `opportunity-tasks?from=${localDateInput(start)}&to=${shiftDate(localDateInput(end), -1)}${crewQuery}`
      : null,
    refresh + taskChanged,
  );
  // Schedule tasks in this period (each person's own for own-schedule and field users).
  const teamTasks = useAll<TeamTask>(`schedule-tasks?${dateQuery}${crewQuery}`, refresh + taskChanged);
  const [openTeamTask, setOpenTeamTask] = useState<TeamTask | null>(null),
    [taskForm, setTaskForm] = useState<{ task?: TeamTask } | null>(null);
  // Events for the whole team, on everyone's schedule.
  const events = useAll<TeamEvent>(`schedule-events?${dateQuery}`, refresh + taskChanged);
  const [openEvent, setOpenEvent] = useState<TeamEvent | null>(null),
    [eventForm, setEventForm] = useState<{ event?: TeamEvent } | null>(null);
  const entries: CalendarEntry[] = [
    ...(visits.data || []).filter((record) => record.startAt).map((record) => ({ type: 'visit' as const, record })),
    ...(assessments.data || []).map((record) => ({ type: 'assessment' as const, record })),
    ...invoicing.data.map((record) => ({ type: 'invoicing' as const, record })),
    ...(tasks.data || []).map((record) => ({ type: 'task' as const, record })),
    ...(teamTasks.data || []).map((record) => ({ type: 'teamTask' as const, record })),
    ...(events.data || []).map((record) => ({ type: 'event' as const, record })),
  ]
    .filter(
      (entry) =>
        (entry.type === 'invoicing' || status === 'all' || entryStatus(entry) === status) &&
        (type === 'all' || entry.type === type || (type === 'task' && isTask(entry))),
    )
    .sort(
      (a, b) =>
        entryDate(a).localeCompare(entryDate(b)) ||
        entryRank(a) - entryRank(b) ||
        (a.type !== 'invoicing' && a.type !== 'task' && b.type !== 'invoicing' && b.type !== 'task'
          ? ((a.record as { startAt?: string | null }).startAt ?? '').localeCompare(
              (b.record as { startAt?: string | null }).startAt ?? '',
            )
          : 0) ||
        a.record.id.localeCompare(b.record.id),
    );
  const move = (direction: number) =>
    setAnchor((current) => {
      if (view === 'month') return new Date(`${shiftMonth(localDateInput(current), direction)}T12:00:00`);
      const next = new Date(current);
      next.setDate(next.getDate() + direction * (view === 'day' ? 1 : 7));
      return next;
    });
  const openDay = (day: Date) => {
    setAnchor(day);
    setView('day');
  };
  const entriesOn = (day: Date) => entries.filter((entry) => entryDate(entry) === localDateInput(day));
  const draggedVisit = (event: React.DragEvent) => {
    const id = event.dataTransfer.getData(VISIT_DRAG);
    return [...(visits.data || []), ...(unscheduled.data || [])].find((visit) => visit.id === id) ?? null;
  };
  // In the time grid, the all-day row is for anytime work, so a visit dropped there becomes anytime that day.
  const dropTarget = (
    key: string,
    presetFor: (visit: Visit) => VisitPreset | null = (visit) =>
      dropOnDay(visit, key, {
        startInput: visit.startAt && !visit.anytime ? companyDateTimeInput(visit.startAt) : undefined,
        endInput: visit.endAt && !visit.anytime ? companyDateTimeInput(visit.endAt) : undefined,
        date: visit.startAt ? companyDateKey(visit.startAt) : undefined,
      }),
  ) =>
    canMove
      ? {
          onDragOver: (event: React.DragEvent) => {
            if (!event.dataTransfer.types.includes(VISIT_DRAG)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDropDay(key);
          },
          onDragLeave: (event: React.DragEvent) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDropDay((current) => (current === key ? null : current));
          },
          onDrop: (event: React.DragEvent) => {
            event.preventDefault();
            setDropDay(null);
            const visit = draggedVisit(event);
            if (!visit) return;
            const preset = presetFor(visit);
            if (preset) setMoving({ visit, preset });
          },
        }
      : {};
  const choosable = (kind: 'visit' | 'assessment', record: Visit | Assessment) =>
    bulkOpen
      ? {
          selected: isSelected(selection, kind, record.id),
          disabled:
            record.status !== 'SCHEDULED' ||
            (kind === 'assessment' && !!(record as Assessment).request?.approvalPending),
          onToggle: () => setSelection((current) => toggleSelection(current, kind, record.id)),
        }
      : undefined;
  const counted = (kind: CalendarEntry['type'], one: string, many: string) => {
    const count = entries.filter((entry) => entry.type === kind).length;
    return `${count} ${count === 1 ? one : many}`;
  };
  const card = (entry: CalendarEntry, compact = false) =>
    entry.type === 'invoicing' ? (
      <CalendarInvoicingCard
        key={`invoicing-${entry.record.id}`}
        reminder={entry.record}
        compact={compact}
        onClick={() => setInvoicingId(entry.record.id)}
      />
    ) : entry.type === 'event' ? (
      <TeamEventCard
        key={`event-${entry.record.id}`}
        event={entry.record}
        compact={compact}
        onClick={() => setOpenEvent(entry.record)}
      />
    ) : entry.type === 'teamTask' ? (
      <TeamTaskCard
        key={`team-task-${entry.record.id}`}
        task={entry.record}
        compact={compact}
        onClick={() => setOpenTeamTask(entry.record)}
      />
    ) : entry.type === 'task' ? (
      <CalendarTaskCard
        key={`task-${entry.record.id}`}
        task={entry.record}
        compact={compact}
        onClick={() => setOpenTask(entry.record)}
      />
    ) : entry.type === 'visit' ? (
      <VisitCard
        key={`visit-${entry.record.id}`}
        visit={entry.record}
        compact={compact}
        draggable={!bulkOpen && canMove && entry.record.status === 'SCHEDULED'}
        select={choosable('visit', entry.record)}
        onOpen={restricted ? () => setOpenVisit(entry.record as Visit) : undefined}
      />
    ) : (
      <AssessmentCard
        key={`assessment-${entry.record.id}`}
        assessment={entry.record}
        compact={compact}
        onClick={() => setAssessment(entry.record)}
        select={choosable('assessment', entry.record)}
      />
    );
  // The day and week views place timed appointments on a time grid.
  const dayName = (key: string, style: 'short' | 'long') =>
    new Date(`${key}T12:00:00`).toLocaleDateString(undefined, {
      weekday: style,
      month: style === 'long' ? 'short' : undefined,
      day: style === 'long' ? 'numeric' : undefined,
    });
  const gridItems: GridItem[] = days
    .filter((day) => shown(localDateInput(day)))
    .flatMap((day) => {
      const key = localDateInput(day);
      return entriesOn(day).map((entry) => {
        const record = entry.record as { startAt?: string | null; endAt?: string | null; anytime?: boolean };
        const times =
          entry.type !== 'invoicing' && entry.type !== 'task' && record.startAt && record.endAt && !record.anytime
            ? { start: companyDateTimeInput(record.startAt), end: companyDateTimeInput(record.endAt) }
            : null;
        const resizable =
          entry.type === 'visit' && times && canMove && !bulkOpen && entry.record.status === 'SCHEDULED'
            ? entry.record
            : null;
        return {
          id: `${entry.type}-${entry.record.id}`,
          day: key,
          start: times?.start ?? null,
          end: times?.end ?? null,
          // Names the end-time slider ("End time of visit Hedge trim starting 10:00 AM").
          label:
            entry.type === 'visit'
              ? `visit ${entry.record.job?.title || entry.record.title || ''} starting ${time(entry.record.startAt)}`.replace(
                  /\s+/g,
                  ' ',
                )
              : entry.type,
          node: card(entry, true),
          onResize:
            resizable && times
              ? (minutes: number) =>
                  setMoving({
                    visit: resizable,
                    preset: {
                      kind: 'TIMED',
                      date: key,
                      startInput: times.start,
                      endInput: inputAt(key, minutes),
                      note: `Changing this visit to end at ${inputAt(key, minutes).slice(11)}. Check the time, then save.`,
                    },
                  })
              : undefined,
        };
      });
    });
  const dropAtTime = (day: string, minutes: number, event: React.DragEvent) => {
    const visit = draggedVisit(event);
    if (!visit) return;
    const timedNow = visit.startAt && visit.endAt && !visit.anytime;
    const span = movedTo(
      minutes,
      timedNow ? (new Date(visit.endAt!).getTime() - new Date(visit.startAt!).getTime()) / 60000 : 60,
    );
    const startInput = inputAt(day, span.start);
    if (timedNow && companyDateTimeInput(visit.startAt!) === startInput) return;
    setMoving({
      visit,
      preset: {
        kind: 'TIMED',
        date: day,
        startInput,
        endInput: inputAt(day, span.end),
        note: `Moving this visit to ${dayName(day, 'long')} at ${startInput.slice(11)}. Check the time, then save.`,
      },
    });
  };
  // The period the map drawer shows (the calendar's filters apply to it too).
  const shortDay = (day: Date) => day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const periodLabel =
    view === 'month'
      ? anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
      : view === 'day'
        ? start.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
        : `${shortDay(days[0])} – ${shortDay(days[days.length - 1])}`;
  const loading =
    visits.loading || assessments.loading || invoicing.loading || tasks.loading || teamTasks.loading || events.loading;
  // On a phone the week opens with today in view, and "Today" returns there.
  const weekScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loading) showToday(weekScroll.current);
  }, [loading, days, settings.showWeekends]);
  const eventCount = entries.filter((entry) => entry.type === 'event').length;
  const taskCount = entries.filter(isTask).length;
  // Adding visits and managing crews need everyone's schedule (Viewers and own-schedule users see theirs).
  const plans = user.role !== 'FIELD' && can(user, { schedule: true });
  return (
    <>
      <div className={`schedule-layout${sideOpen ? ' with-drawer' : ''}`}>
        <section
          className={`card calendar-card${settings.completedStyle === 'STRIKETHROUGH' ? ' completed-strike' : ''}`}
        >
          <div className="calendar-toolbar">
            <div className="calendar-date">
              <Button variant="secondary" onClick={() => setAnchor(new Date(`${companyDateKey(new Date())}T12:00:00`))}>
                Today
              </Button>
              <div className="date-arrows">
                <button aria-label="Previous period" onClick={() => move(-1)}>
                  <ChevronLeft size={18} />
                </button>
                <button aria-label="Next period" onClick={() => move(1)}>
                  <ChevronRight size={18} />
                </button>
              </div>
              <h2>
                {(view === 'month' ? anchor : start).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
              </h2>
            </div>
            <div className="calendar-actions">
              {mapsConfig?.configured && (
                <Button
                  variant={mapOpen ? 'primary' : 'secondary'}
                  aria-expanded={mapOpen}
                  aria-controls="schedule-map-drawer"
                  onClick={() => toggleMap(!mapOpen)}
                >
                  <MapPinned size={15} />
                  Map
                </Button>
              )}
              <Button
                variant={drawerOpen ? 'primary' : 'secondary'}
                aria-expanded={drawerOpen}
                aria-controls="unscheduled-drawer"
                onClick={() => toggleDrawer(!drawerOpen)}
              >
                <CalendarClock size={15} />
                Unscheduled<span className="count-chip">{unscheduledCount}</span>
              </Button>
              <div className="segmented" aria-label="Calendar view">
                {(['week', 'day', 'month', 'list'] as const).map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={view === mode}
                    className={view === mode ? 'selected' : ''}
                    onClick={() => setView(mode)}
                  >
                    {mode.charAt(0).toUpperCase() + mode.slice(1)}
                  </button>
                ))}
              </div>
              <MoreActions>
                {plans && (
                  <Button variant="ghost" onClick={() => (bulkOpen ? closeBulk() : setBulkOpen(true))}>
                    <CalendarRange size={15} />
                    {bulkOpen ? 'Stop rescheduling' : 'Reschedule & reassign'}
                  </Button>
                )}
                {plans && (
                  <Button variant="ghost" onClick={() => setManagingCrews(true)}>
                    <Users size={15} />
                    Manage crews
                  </Button>
                )}
                <Button variant="ghost" onClick={() => setEditingSettings(true)}>
                  <Settings2 size={15} />
                  Schedule settings
                </Button>
              </MoreActions>
              <MoreActions label="Add" variant="primary" icon={<Plus size={16} aria-hidden="true" />}>
                {plans && (
                  <Button variant="ghost" onClick={() => setCreate('visit')}>
                    <CalendarClock size={15} />
                    Job visit
                  </Button>
                )}
                {plans && (
                  <Button variant="ghost" onClick={() => setCreate('assessment')}>
                    <ClipboardList size={15} />
                    Assessment
                  </Button>
                )}
                {mayAddTasks(user) && (
                  <Button variant="ghost" onClick={() => setTaskForm({})}>
                    <ListTodo size={15} />
                    Task
                  </Button>
                )}
                {mayAddEvents(user) && (
                  <Button variant="ghost" onClick={() => setEventForm({})}>
                    <CalendarDays size={15} />
                    Event
                  </Button>
                )}
              </MoreActions>
            </div>
          </div>
          <div className="calendar-filter">
            <span>
              <span className="status-dot" />
              {counted('visit', 'visit', 'visits')} · {counted('assessment', 'assessment', 'assessments')}
              {taskCount ? ` · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}` : ''}
              {eventCount ? ` · ${eventCount} ${eventCount === 1 ? 'event' : 'events'}` : ''}
              {user.role !== 'FIELD' && ` · ${counted('invoicing', 'invoicing reminder', 'invoicing reminders')}`}
            </span>
            <MoreFilters
              onPhone
              active={[crewId, type !== 'all', status !== 'all', invoicingState !== 'OPEN'].filter(Boolean).length}
            >
              {user.role !== 'FIELD' && <CrewFilter value={crewId} onChange={setCrewId} refresh={refresh} />}
              <Select
                aria-label="Filter calendar item type"
                value={type}
                onChange={(event) => setType(event.target.value)}
              >
                <option value="all">All calendar items</option>
                <option value="visit">Job visits</option>
                <option value="assessment">Assessments</option>
                <option value="task">Tasks</option>
                <option value="event">Events</option>
                {user.role !== 'FIELD' && <option value="invoicing">Internal invoicing</option>}
              </Select>
              <Select
                aria-label="Filter appointment status"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
              >
                <option value="all">All appointment statuses</option>
                <option value="SCHEDULED">Scheduled</option>
                <option value="IN_PROGRESS">In progress</option>
                <option value="COMPLETED">Completed</option>
                <option value="CANCELLED">Cancelled</option>
              </Select>
              {user.role !== 'FIELD' && (
                <Select
                  aria-label="Internal reminder state"
                  value={invoicingState}
                  onChange={(event) => setInvoicingState(event.target.value)}
                >
                  <option value="OPEN">Open invoicing reminders</option>
                  <option value="">All reminder states</option>
                  <option value="INVOICED">Invoice created</option>
                  <option value="DISMISSED">Dismissed</option>
                  <option value="CANCELED">Cancelled</option>
                </Select>
              )}
            </MoreFilters>
          </div>
          {bulkOpen && (
            <BulkSchedulePanel
              selection={selection}
              today={companyDateKey(new Date())}
              onClear={() => setSelection(emptySelection)}
              onClose={closeBulk}
              onDone={(message) => {
                closeBulk();
                notify(message);
              }}
            />
          )}
          {visits.error && <ErrorMessage message={`Job visits: ${visits.error}`} retry={visits.reload} />}
          {assessments.error && (
            <ErrorMessage message={`Assessments: ${assessments.error}`} retry={assessments.reload} />
          )}
          {invoicing.error && (
            <ErrorMessage message={`Internal invoicing: ${invoicing.error}`} retry={invoicing.reload} />
          )}
          {tasks.error && <ErrorMessage message={`Tasks: ${tasks.error}`} retry={tasks.reload} />}
          {teamTasks.error && <ErrorMessage message={`Schedule tasks: ${teamTasks.error}`} retry={teamTasks.reload} />}
          {events.error && <ErrorMessage message={`Events: ${events.error}`} retry={events.reload} />}
          {loading ? (
            <Loading />
          ) : grid ? (
            <div className={`month-grid${settings.showWeekends ? '' : ' no-weekends'}`}>
              <div className="month-weekdays" aria-hidden="true">
                {days
                  .slice(0, 7)
                  .filter((day) => shown(localDateInput(day)))
                  .map((day) => (
                    <span key={localDateInput(day)}>{day.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                  ))}
              </div>
              <div className="month-days">
                {days.map((day, index) => {
                  const key = localDateInput(day),
                    dayEntries = entriesOn(day),
                    today = key === companyDateKey(new Date()),
                    more = moreLabel(dayEntries.length);
                  if (!shown(key)) return null;
                  return (
                    <div
                      key={key}
                      className={`month-day${grid.days[index]?.inMonth ? '' : ' outside'}${today ? ' is-today' : ''}${dropDay === key ? ' drop-ok' : ''}`}
                      {...dropTarget(key)}
                    >
                      <button
                        type="button"
                        className="month-date"
                        aria-label={`${day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${dayEntries.length ? `, ${dayEntries.length} ${dayEntries.length === 1 ? 'item' : 'items'}` : ''}`}
                        onClick={() => openDay(day)}
                      >
                        {day.getDate()}
                        {dayEntries.length > 0 && <span className="month-count">{dayEntries.length}</span>}
                      </button>
                      <div className="month-entries">
                        {dayEntries.slice(0, MONTH_CELL_LIMIT).map((entry) => card(entry, true))}
                        {more && (
                          <button type="button" className="month-more" onClick={() => openDay(day)}>
                            {more}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : view === 'week' || view === 'day' ? (
            <div className="week-scroll" ref={weekScroll}>
              <TimeGrid
                days={days.map(localDateInput).filter(shown)}
                items={gridItems}
                stacked={view === 'week' && settings.appointmentLayout === 'STACKED'}
                horizontal={view === 'day' && settings.dayOrientation === 'HORIZONTAL'}
                hours={user.company?.businessHours}
                today={companyDateKey(new Date())}
                hourCycle={getHourCycle()}
                dayLabel={(key) => ({
                  weekday: dayName(key, view === 'day' ? 'long' : 'short'),
                  date: view === 'day' ? '' : String(Number(key.slice(8))),
                })}
                allDayDrop={(key) =>
                  dropTarget(key, (visit) =>
                    visit.anytime && visit.startAt && companyDateKey(visit.startAt) === key
                      ? null
                      : {
                          kind: 'ANYTIME',
                          date: key,
                          note: `Moving this visit to ${dayName(key, 'long')} as an anytime visit. Check, then save.`,
                        },
                  )
                }
                dropDay={dropDay}
                isDragging={(event) => canMove && event.dataTransfer.types.includes(VISIT_DRAG)}
                onDropAt={canMove && !bulkOpen ? dropAtTime : undefined}
              />
            </div>
          ) : entries.length ? (
            <div className="schedule-list">
              {days.map((day) => {
                const dayEntries = entriesOn(day);
                return dayEntries.length ? (
                  <div key={localDateInput(day)}>
                    <h3>{day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
                    {dayEntries.map((entry) => card(entry))}
                  </div>
                ) : null;
              })}
            </div>
          ) : (
            <Empty
              title="Nothing planned"
              text="No visits, tasks or events in this period with these filters."
              action={
                user.role !== 'FIELD' && (
                  <Button variant="secondary" onClick={() => setCreate('visit')}>
                    <Plus size={16} />
                    Schedule a visit
                  </Button>
                )
              }
            />
          )}
        </section>
        {sideOpen && (
          <div className="schedule-side">
            {mapOpen && mapsConfig && (
              <ScheduleMapDrawer
                config={mapsConfig}
                period={periodLabel}
                linked={!restricted}
                visits={entries.flatMap((entry) => (entry.type === 'visit' ? [entry.record] : []))}
                assessments={entries.flatMap((entry) => (entry.type === 'assessment' ? [entry.record] : []))}
                unscheduled={drawerOpen ? (unscheduled.data ?? []) : null}
                onClose={() => toggleMap(false)}
              />
            )}
            {drawerOpen && (
              <UnscheduledDrawer
                user={user}
                visits={unscheduled}
                assessments={unscheduledAssessments}
                crewFiltered={!!crewId}
                onScheduleVisit={setScheduling}
                onScheduleAssessment={setSchedulingAssessment}
                onDropVisit={(id) => {
                  const visit = visits.data?.find((row) => row.id === id);
                  if (visit && visit.status === 'SCHEDULED') setMoving({ visit, preset: { kind: 'UNSCHEDULED' } });
                }}
                onClose={() => toggleDrawer(false)}
              />
            )}
          </div>
        )}
      </div>
      <div className="calendar-legend">
        <span>
          <i className="legend-green" />
          Job visit
        </span>
        <span>
          <i className="legend-purple" />
          Assessment
        </span>
        <span>
          <i className="legend-blue" />
          Task
        </span>
        <span>
          <i className="legend-yellow" />
          Event
        </span>
        <span>
          <i className="legend-gray" />
          Completed
        </span>
        {user.role !== 'FIELD' && (
          <span>
            <i className="legend-invoicing" />
            Internal invoicing · staff only
          </span>
        )}
        <p>Times shown in {getTimeZone()}.</p>
      </div>
      {editingSettings && (
        <ScheduleSettingsDialog
          settings={settings}
          onClose={() => setEditingSettings(false)}
          onSaved={(message) => {
            setEditingSettings(false);
            setSettingsChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {managingCrews && <ManageCrewsDialog onClose={() => setManagingCrews(false)} notify={notify} />}
      {create === 'visit' && (
        <VisitForm
          onClose={() => setCreate(null)}
          onSaved={(message) => {
            setCreate(null);
            notify(message ?? 'Visit added to the schedule.');
          }}
        />
      )}
      {moving && (
        <EditVisitDialog
          visit={moving.visit}
          user={user}
          preset={moving.preset}
          onClose={() => setMoving(null)}
          onSaved={(message) => {
            setMoving(null);
            notify(message);
          }}
        />
      )}
      {openVisit && (
        <AssignedVisitDialog
          visit={openVisit}
          user={user}
          onClose={() => setOpenVisit(null)}
          onChanged={(message) => {
            setOpenVisit(null);
            notify(message);
          }}
        />
      )}
      {scheduling && (
        <EditVisitDialog
          visit={scheduling}
          user={user}
          onClose={() => setScheduling(null)}
          onSaved={(message) => {
            setScheduling(null);
            notify(message);
          }}
        />
      )}
      {create === 'assessment' && (
        <AssessmentForm
          onClose={() => setCreate(null)}
          onSaved={(message) => {
            setCreate(null);
            notify(message);
          }}
        />
      )}
      {schedulingAssessment && (
        <AssessmentForm
          assessment={schedulingAssessment}
          canNotify={user.role === 'ADMIN'}
          onClose={() => setSchedulingAssessment(null)}
          onSaved={(message) => {
            setSchedulingAssessment(null);
            notify(message);
          }}
        />
      )}
      {openTeamTask && (
        <TaskDetailsDialog
          task={openTeamTask}
          user={user}
          onClose={() => setOpenTeamTask(null)}
          onEdit={() => {
            setTaskForm({ task: openTeamTask });
            setOpenTeamTask(null);
          }}
          onChanged={(message) => {
            setOpenTeamTask(null);
            setTaskChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {openEvent && (
        <EventDetailsDialog
          event={openEvent}
          user={user}
          onClose={() => setOpenEvent(null)}
          onEdit={() => {
            setEventForm({ event: openEvent });
            setOpenEvent(null);
          }}
          onChanged={(message) => {
            setOpenEvent(null);
            setTaskChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {eventForm && (
        <EventFormDialog
          event={eventForm.event}
          onClose={() => setEventForm(null)}
          onSaved={(message) => {
            setEventForm(null);
            setTaskChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {taskForm && (
        <TaskFormDialog
          task={taskForm.task}
          user={user}
          onClose={() => setTaskForm(null)}
          onSaved={(message) => {
            setTaskForm(null);
            setTaskChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {openTask && (
        <CalendarTaskDialog
          task={openTask}
          user={user}
          onClose={() => setOpenTask(null)}
          onChanged={(message) => {
            setOpenTask(null);
            setTaskChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {invoicingId && (
        <InvoicingReminderDialog
          id={invoicingId}
          onClose={() => setInvoicingId(null)}
          notify={notify}
          onChanged={invoicing.reload}
        />
      )}
      {assessment && (
        <Modal title="Assessment details" onClose={() => setAssessment(null)}>
          <AssessmentDetails
            assessment={assessment}
            compact
            user={user}
            notify={notify}
            onChanged={() => setAssessment(null)}
          />
        </Modal>
      )}
    </>
  );
}

type SelectProps = { selected: boolean; disabled: boolean; onToggle: () => void };
/** While choosing appointments, a card selects instead of opening. */
function Choosable({
  select,
  className,
  label,
  children,
}: {
  select: SelectProps;
  className: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`${className} selectable${select.selected ? ' is-selected' : ''}`}
      aria-pressed={select.selected}
      disabled={select.disabled}
      title={select.disabled ? 'Only scheduled appointments can be rescheduled or reassigned' : undefined}
      aria-label={`${select.selected ? 'Deselect' : 'Select'} ${label}`}
      onClick={select.onToggle}
    >
      <span className="select-mark" aria-hidden="true">
        {select.selected && <Check size={11} />}
      </span>
      {children}
    </button>
  );
}

function VisitCard({
  visit,
  compact,
  draggable = false,
  select,
  onOpen,
}: {
  visit: Visit;
  compact?: boolean;
  draggable?: boolean;
  select?: SelectProps;
  onOpen?: () => void;
}) {
  const className = `calendar-visit ${compact ? 'compact' : ''} status-${visit.status.toLowerCase()}`;
  const body = (
    <>
      {/* Visits booked online carry the online-booking indicator. */}
      <div className="appointment-kind">{visit.job?.bookedAt ? 'Job visit · booked online' : 'Job visit'}</div>
      <div className="calendar-visit-time">
        <Clock3 size={12} />
        {visit.anytime ? (
          'Anytime'
        ) : (
          <>
            {time(visit.startAt)}
            {!compact && ` – ${time(visit.endAt)}`}
          </>
        )}
      </div>
      <strong>{visit.job?.title || visit.title || 'Service visit'}</strong>
      <span>{visit.job?.client?.name || 'View job'}</span>
      {!compact && visit.job?.property?.address && (
        <small>
          <MapPin size={13} />
          {visit.job.property.address}
        </small>
      )}
      <small>
        <Users size={12} />
        {visit.assignments
          ?.map((assignment) => assignment.user?.name)
          .filter(Boolean)
          .join(', ') || 'Unassigned'}
      </small>
      {!compact && <Badge status={visit.status} />}
    </>
  );
  if (select)
    return (
      <Choosable
        select={select}
        className={className}
        label={`visit ${visit.job?.title || visit.title || ''} ${visit.anytime ? 'anytime' : time(visit.startAt)}`
          .replace(/\s+/g, ' ')
          .trim()}
      >
        {body}
      </Choosable>
    );
  // Without the jobs area the card opens the visit itself instead of its job.
  if (onOpen)
    return (
      <button type="button" className={className} onClick={onOpen}>
        {body}
      </button>
    );
  return (
    <Link
      href={`/jobs/${visit.jobId}`}
      className={className}
      draggable={draggable}
      onDragStart={(event) => {
        if (!draggable) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(VISIT_DRAG, visit.id);
      }}
    >
      {body}
    </Link>
  );
}

function AssessmentCard({
  assessment,
  compact,
  onClick,
  select,
}: {
  assessment: Assessment;
  compact?: boolean;
  onClick: () => void;
  select?: SelectProps;
}) {
  // A booking awaiting approval shows as an outlined, held block.
  const held = !!assessment.request?.approvalPending;
  const className = `calendar-visit calendar-assessment ${compact ? 'compact' : ''} status-${assessment.status.toLowerCase()}${held ? ' held' : ''}`;
  const body = (
    <>
      <div className="appointment-kind">
        <ClipboardList size={10} />
        {held ? 'Awaiting approval' : 'Assessment'}
      </div>
      <div className="calendar-visit-time">
        <Clock3 size={12} />
        {assessment.anytime ? 'Anytime' : compact ? time(assessment.startAt) : visitTimeRange(assessment)}
      </div>
      <strong>{assessment.request?.title || 'On-site assessment'}</strong>
      <span>{assessment.request?.client?.name || 'View assessment'}</span>
      {!compact && assessment.request?.property?.address && (
        <small>
          <MapPin size={13} />
          {assessment.request.property.address}
        </small>
      )}
      <small>
        <Users size={12} />
        {assessment.assignments?.map((assignment) => assignment.user.name).join(', ') || 'Unassigned'}
      </small>
      {!compact && <Badge status={assessment.status} />}
    </>
  );
  if (select)
    return (
      <Choosable
        select={select}
        className={className}
        label={`assessment ${assessment.request?.title || ''} ${assessment.anytime ? 'anytime' : time(assessment.startAt)}`
          .replace(/\s+/g, ' ')
          .trim()}
      >
        {body}
      </Choosable>
    );
  return (
    <button onClick={onClick} className={className}>
      {body}
    </button>
  );
}
