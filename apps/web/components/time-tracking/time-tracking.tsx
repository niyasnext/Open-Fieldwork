'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Coffee,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Square,
  Wallet,
} from 'lucide-react';
import { companyDateKey, date, getTimeZone, time, type User } from '@/lib/api';
import { can } from '@/lib/permissions';
import { useCollection, useResource } from '@/lib/hooks';
import { dateLabel, durationLabel, shiftDate } from '@/lib/time-presentation';
import type { TimeCategory, TimeEntry, Timesheet } from '@/lib/time-types';
import { Button, ErrorMessage, Loading, Select } from '../ui';
import type { PageProps } from '../workspace';
import { DeleteEntryDialog, EntryDialog, EntryHistoryDialog, EntryLocationsDialog, TimerDialog } from './entry-dialogs';
import { recordedDuration, TimeEntryTable, WeeklyTotals } from './entry-table';
import { ReviewDialog } from './review-dialog';
import { TimeSettingsDialog } from './settings-dialog';
import { useActiveTimer, useElapsedTimer } from './timer-state';
import { useSync } from '../sync-queue';
import { localTimer } from '@/lib/sync-queue';
import { BreakReminder, useBreakState } from './break-reminder';
import { breakText } from '@/lib/break-reminder';
import { locate } from '@/lib/timer-location';

type Dialog =
  | { type: 'new' | 'settings' | 'approve' | 'payroll' }
  | { type: 'timer'; userId: string; userName: string; activeId: string | null }
  | { type: 'edit' | 'delete' | 'history' | 'locations'; entry: TimeEntry }
  | null;

export function TimeTracking({ user, refresh, notify }: PageProps) {
  const [day, setDay] = useState(() => companyDateKey(new Date()));
  const [view, setView] = useState<'day' | 'week'>('week');
  const [userId, setUserId] = useState(user.role === 'FIELD' ? user.id : '');
  const [reviewStatus, setReviewStatus] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [deletedOffset, setDeletedOffset] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [stopping, setStopping] = useState('');
  const [mutationError, setMutationError] = useState('');
  // Office users without everyone's timesheets get the own-time view, like field users.
  const office = user.role !== 'FIELD' && can(user, { timesheets: true });
  const query = new URLSearchParams({ date: day, view, ...(userId ? { userId } : {}) });
  const sheet = useResource<Timesheet>(`timesheets?${query}`, refresh);
  const categories = useResource<TimeCategory[]>('time-categories', refresh);
  // Job and assessment time need the jobs and requests areas; office users without them are not offered those activities.
  const offered = categories.data?.filter(
    (category) =>
      user.role !== 'OFFICE' ||
      ((category.code !== 'JOB' || can(user, { area: 'jobs', level: 'VIEW' })) &&
        (category.code !== 'ASSESSMENT' || can(user, { area: 'requests', level: 'VIEW' }))),
  );
  const team = useResource<User[]>(office ? 'team' : null, refresh);
  const deletedQuery = sheet.data
    ? new URLSearchParams({
        from: sheet.data.from,
        to: sheet.data.to,
        includeDeleted: 'true',
        limit: '50',
        offset: String(deletedOffset),
        ...(userId ? { userId } : {}),
      })
    : null;
  const deletedEntries = useCollection<TimeEntry>(
    office && includeDeleted && deletedQuery ? `time-entries?${deletedQuery}` : null,
    refresh,
  );
  const timerUserId = userId || user.id;
  const timer = useActiveTimer(timerUserId, refresh);
  // The timer shown includes starts, switches and stops made on this device that have not synced yet.
  const sync = useSync();
  const serverActive = timer.snapshot?.entry ?? null;
  const shown = useMemo(
    () => localTimer(serverActive, sync.queue, timerUserId),
    [serverActive, sync.queue, timerUserId],
  );
  const pendingTimer = !!shown && 'pendingSync' in shown && !!shown.pendingSync;
  const shownSnapshot = useMemo(
    () =>
      shown === serverActive || !timer.snapshot
        ? timer.snapshot
        : {
            ...timer.snapshot,
            entry: shown
              ? {
                  ...(shown as unknown as TimeEntry),
                  elapsedSeconds: Math.max(0, (Date.now() - Date.parse(shown.startedAt)) / 1000),
                }
              : null,
            receivedAt: performance.now(),
          },
    [shown, serverActive, timer.snapshot],
  );
  const elapsed = useElapsedTimer(shownSnapshot);

  const people = useMemo(() => {
    const merged = new Map<string, User>([[user.id, user]]);
    sheet.data?.users.forEach((member) => merged.set(member.id, { ...member, email: '', role: '', active: false }));
    team.data?.forEach((member) => merged.set(member.id, member));
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [sheet.data?.users, team.data, user]);
  const selectedPerson = people.find((person) => person.id === timerUserId);
  const timerName = timerUserId === user.id ? 'Your timer' : `${selectedPerson?.name || 'Team member'}’s timer`;
  const active = shown as (TimeEntry & { pendingSync?: boolean }) | null;
  // A break with a length counts down, reminds two minutes before the end and shows when it runs over.
  const breakNow = useBreakState(active, elapsed);
  const entriesResource = includeDeleted && office ? deletedEntries : sheet;
  const entries = includeDeleted && office ? deletedEntries.data?.items || [] : sheet.data?.entries || [];
  const visibleEntries = entries.filter((entry) => !reviewStatus || entry.status === reviewStatus);
  const format = sheet.data?.settings.displayFormat || 'HOURS_MINUTES';
  const canCreate = !categories.loading && !!categories.data && !categories.error;
  // Only a person's own timer records a location (it is where their device is).
  const recordLocation = !!sheet.data?.settings.recordTimerLocation;

  useEffect(() => {
    setDeletedOffset(0);
  }, [day, view, userId, includeDeleted]);
  useEffect(() => {
    const total = deletedEntries.data?.total;
    if (total !== undefined && deletedOffset > 0 && deletedOffset >= total)
      setDeletedOffset(Math.floor(Math.max(0, total - 1) / 50) * 50);
  }, [deletedEntries.data?.total, deletedOffset]);

  const reloadSheet = sheet.reload;
  useEffect(() => {
    const reload = () => {
      if (document.visibilityState === 'visible') void reloadSheet();
    };
    const interval = setInterval(reload, 30000);
    window.addEventListener('focus', reload);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', reload);
    };
  }, [reloadSheet]);

  function saved(message: string) {
    setDialog(null);
    setMutationError('');
    notify(message);
  }
  function openTimer() {
    setDialog({
      type: 'timer',
      userId: timerUserId,
      userName: selectedPerson?.name || user.name,
      activeId: active?.id || null,
    });
  }
  async function stop(entry: Pick<TimeEntry, 'id' | 'categoryName'>, ownerId: string) {
    setStopping(entry.id);
    setMutationError('');
    try {
      const location = recordLocation && ownerId === user.id ? await locate() : null;
      const result = await sync.submit({
        kind: 'timer.stop',
        label: `Stop the ${entry.categoryName} timer`,
        path: `timers/${entry.id}/stop`,
        body: location ? { location } : {},
      });
      notify(
        result.queued
          ? 'Timer stopped on this device. It will sync when you are back online.'
          : 'Timer stopped. Time saved.',
      );
    } catch (error) {
      setMutationError(error instanceof Error ? error.message : 'Cannot stop timer.');
      void timer.reload();
    } finally {
      setStopping('');
    }
  }

  return (
    <div className="time-workspace">
      <section
        className={`card time-timer-card ${active ? 'running' : ''}${breakNow.kind === 'left' ? ' on-break' : breakNow.kind === 'over' ? ' break-over' : ''}`}
        aria-label={timerName}
      >
        <div className="time-timer-identity">
          <span className="time-timer-icon">
            <Clock3 size={24} />
          </span>
          <div>
            <small>{timerName}</small>
            <h2>{active?.categoryName || (timer.loading ? 'Checking timer…' : 'Ready when you are')}</h2>
            <p>
              {active
                ? [
                    active.job?.title || active.assessment?.request.title,
                    `Started ${date(active.startedAt)} at ${time(active.startedAt)}`,
                    active.payable ? 'Payable' : 'Unpaid',
                    pendingTimer ? 'Waiting to sync' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : 'Track an activity, then switch or stop when you’re done.'}
            </p>
          </div>
        </div>
        <div className="time-timer-controls">
          <div className="time-live-clock" aria-label={`Elapsed ${durationLabel(elapsed)}`}>
            <strong>{durationLabel(elapsed, true)}</strong>
            <small>{active ? breakText(breakNow) || 'Timer running' : 'No active timer'}</small>
          </div>
          <div className="time-timer-buttons">
            {active ? (
              <>
                <Button
                  variant="secondary"
                  onClick={openTimer}
                  disabled={!canCreate || timer.loading || (!!timer.error && sync.online) || !!stopping}
                >
                  <ArrowLeftRight size={16} />
                  Switch
                </Button>
                <Button
                  onClick={() => void stop(active, timerUserId)}
                  busy={stopping === active.id}
                  disabled={!pendingTimer && !active.canStop}
                >
                  <Square size={14} />
                  Stop
                </Button>
              </>
            ) : (
              <Button onClick={openTimer} disabled={!canCreate || timer.loading || (!!timer.error && sync.online)}>
                <Play size={16} />
                Start timer
              </Button>
            )}
          </div>
        </div>
      </section>
      <BreakReminder entry={active} state={breakNow} />
      {timer.error && sync.online && (
        <ErrorMessage message={`The timer could not be refreshed. ${timer.error}`} retry={timer.reload} />
      )}
      {mutationError && <ErrorMessage message={mutationError} />}
      {categories.error && <ErrorMessage message={categories.error} retry={categories.reload} />}
      {team.error && <ErrorMessage message={team.error} retry={team.reload} />}

      <div className="time-toolbar">
        <div className="time-date-controls">
          <button
            className="icon-button"
            aria-label={`Previous ${view}`}
            onClick={() => setDay(shiftDate(day, view === 'week' ? -7 : -1))}
          >
            <ChevronLeft size={19} />
          </button>
          <label className="time-date-picker">
            <span className="sr-only">Timesheet date</span>
            <input
              type="date"
              value={day}
              onChange={(event) => {
                if (event.target.value) setDay(event.target.value);
              }}
            />
          </label>
          <button
            className="icon-button"
            aria-label={`Next ${view}`}
            onClick={() => setDay(shiftDate(day, view === 'week' ? 7 : 1))}
          >
            <ChevronRight size={19} />
          </button>
          <Button variant="ghost" onClick={() => setDay(companyDateKey(new Date()))}>
            Today
          </Button>
        </div>
        <div className="time-filter-controls">
          <div className="segmented" role="group" aria-label="Timesheet view">
            {(['day', 'week'] as const).map((item) => (
              <button
                key={item}
                aria-pressed={view === item}
                className={view === item ? 'selected' : ''}
                onClick={() => setView(item)}
              >
                {item === 'day' ? 'Day' : 'Week'}
              </button>
            ))}
          </div>
          {office && (
            <Select
              aria-label="Filter by team member"
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
            >
              <option value="">All team members</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                  {person.active === false ? ' · Inactive' : ''}
                </option>
              ))}
            </Select>
          )}
          <button
            className="icon-button"
            aria-label="Refresh timesheet and timer"
            onClick={() => {
              void sheet.reload();
              void timer.reload();
              if (includeDeleted) void deletedEntries.reload();
            }}
          >
            <RefreshCw size={17} />
          </button>
          {office && (
            <button
              className="icon-button"
              aria-label="Time tracking settings"
              onClick={() => setDialog({ type: 'settings' })}
            >
              <Settings2 size={18} />
            </button>
          )}
        </div>
      </div>
      <p className="time-period-label">
        {sheet.data?.days.length
          ? `${dateLabel(sheet.data.days[0], { year: 'numeric' })}${view === 'week' ? ` – ${dateLabel(sheet.data.days.at(-1)!, { year: 'numeric' })}` : ''} · `
          : ''}
        {getTimeZone()}
        <span>Running totals refresh every 30 seconds.</span>
      </p>
      {sheet.error && <ErrorMessage message={sheet.error} retry={sheet.reload} />}
      {sheet.data && (
        <div className="time-summary-grid">
          {[
            {
              label: 'Recorded time',
              seconds: sheet.data.totals.totalSeconds,
              icon: Clock3,
              tone: 'green',
              detail: 'Stopped entries',
            },
            {
              label: 'Payable time',
              seconds: sheet.data.totals.payableSeconds,
              icon: Wallet,
              tone: 'blue',
              detail: 'Includes all review states',
            },
            {
              label: 'Unpaid time',
              seconds: sheet.data.totals.unpaidSeconds,
              icon: Coffee,
              tone: 'amber',
              detail: 'Excluded from payable hours',
            },
            {
              label: 'Running time',
              seconds: sheet.data.totals.runningSeconds,
              icon: Play,
              tone: 'purple',
              detail: 'Not yet recorded',
            },
          ].map((item) => (
            <div className="metric-card" key={item.label}>
              <div className="metric-top">
                <span>{item.label}</span>
                <span className={`metric-icon ${item.tone}`}>
                  <item.icon size={18} />
                </span>
              </div>
              <strong>{recordedDuration(item.seconds, format)}</strong>
              <div className="metric-bottom">
                <small>{item.detail}</small>
              </div>
            </div>
          ))}
        </div>
      )}

      {view === 'week' && sheet.data && <WeeklyTotals sheet={sheet.data} />}
      <section className="card table-card time-entries-card">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <h2>
              Time entries <span className="count">{visibleEntries.length}</span>
            </h2>
            <Select
              aria-label="Filter review status"
              value={reviewStatus}
              onChange={(event) => setReviewStatus(event.target.value)}
            >
              <option value="">All review states</option>
              <option value="UNAPPROVED">Awaiting approval</option>
              <option value="APPROVED">Approved</option>
              <option value="PAID">Paid</option>
            </Select>
          </div>
          {(user.role !== 'OFFICE' || can(user, { ownTime: true })) && (
            <Button onClick={() => setDialog({ type: 'new' })} disabled={!canCreate}>
              <Plus size={16} />
              Add time
            </Button>
          )}
        </div>
        {office && (
          <div className="time-entry-options">
            <label>
              <input
                type="checkbox"
                checked={includeDeleted}
                onChange={(event) => setIncludeDeleted(event.target.checked)}
              />
              Show deleted entries
            </label>
            <div>
              <Button variant="ghost" onClick={() => setDialog({ type: 'approve' })}>
                <CheckCheck size={15} />
                Approve time
              </Button>
              {user.role === 'ADMIN' && (
                <Button variant="ghost" onClick={() => setDialog({ type: 'payroll' })}>
                  <ShieldCheck size={15} />
                  Confirm payroll
                </Button>
              )}
            </div>
          </div>
        )}
        {entriesResource.loading && !entries.length ? (
          <Loading />
        ) : entriesResource.error ? (
          <ErrorMessage message={entriesResource.error} retry={entriesResource.reload} />
        ) : (
          <TimeEntryTable
            entries={visibleEntries}
            stopping={stopping}
            onEdit={(entry) => setDialog({ type: 'edit', entry })}
            onDelete={(entry) => setDialog({ type: 'delete', entry })}
            onHistory={(entry) => setDialog({ type: 'history', entry })}
            onLocations={(entry) => setDialog({ type: 'locations', entry })}
            onStop={(entry) => void stop(entry, entry.userId)}
          />
        )}
        <div className="table-footer time-entry-footer">
          <span>
            {includeDeleted
              ? `Showing ${deletedOffset + (entries.length ? 1 : 0)}–${deletedOffset + entries.length} of ${deletedEntries.data?.total || 0} entries${reviewStatus ? ' (review filter applies to this page)' : ''}`
              : `${visibleEntries.length} entries`}{' '}
            · durations on entries are their full recorded duration; daily totals include only time within the selected
            dates.
          </span>
          {includeDeleted && (
            <div>
              <Button
                variant="secondary"
                disabled={deletedOffset === 0 || deletedEntries.loading}
                onClick={() => setDeletedOffset((offset) => Math.max(0, offset - 50))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={deletedOffset + entries.length >= (deletedEntries.data?.total || 0) || deletedEntries.loading}
                onClick={() => setDeletedOffset((offset) => offset + 50)}
              >
                Next
              </Button>
            </div>
          )}
        </div>
      </section>

      {dialog?.type === 'timer' && offered && (
        <TimerDialog
          categories={offered}
          userId={dialog.userId}
          userName={dialog.userName}
          activeId={dialog.activeId}
          recordLocation={recordLocation && dialog.userId === user.id}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
      {(dialog?.type === 'new' || dialog?.type === 'edit') && offered && (
        <EntryDialog
          entry={dialog.type === 'edit' ? dialog.entry : undefined}
          categories={offered}
          users={people}
          currentUser={user}
          selectedUserId={timerUserId}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
      {dialog?.type === 'delete' && (
        <DeleteEntryDialog entry={dialog.entry} onClose={() => setDialog(null)} onSaved={saved} />
      )}
      {dialog?.type === 'history' && <EntryHistoryDialog entry={dialog.entry} onClose={() => setDialog(null)} />}
      {dialog?.type === 'locations' && <EntryLocationsDialog entry={dialog.entry} onClose={() => setDialog(null)} />}
      {dialog?.type === 'settings' && (
        <TimeSettingsDialog
          refresh={refresh}
          isAdmin={user.role === 'ADMIN'}
          onClose={() => setDialog(null)}
          onChanged={notify}
        />
      )}
      {(dialog?.type === 'approve' || dialog?.type === 'payroll') && (
        <ReviewDialog
          mode={dialog.type}
          users={people}
          selectedUserId={userId}
          throughDate={sheet.data?.days.at(-1) || day}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
    </div>
  );
}
