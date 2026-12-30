'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarSearch } from 'lucide-react';
import { companyDateKey, companyDateTimeInput, localInputToIso, save, time, type Work } from '@/lib/api';
import {
  driveNote,
  driveRange,
  fitText,
  typedMinutes,
  type FindAnswer,
  type MemberFit,
  type DriveState,
} from '@/lib/availability';
import { useResource } from '@/lib/hooks';
import { Button, ErrorMessage } from './ui';
import { useMapsConfig } from './maps';

type Typed = { timed: boolean; start: string; end: string; userIds: string[] };
const readForm = (form: HTMLFormElement | null): Typed => {
  const input = (name: string) => form?.elements.namedItem(name) as HTMLInputElement | null;
  return {
    timed: !!input('startAt'),
    start: input('startAt')?.value ?? '',
    end: input('endAt')?.value ?? '',
    userIds: form
      ? Array.from(form.querySelectorAll<HTMLInputElement>('input[name="assignedUserIds"]:checked')).map(
          (box) => box.value,
        )
      : [],
  };
};

/**
 * Inside a visit form, beside its time and team fields.
 * - Whether the typed time fits each ticked person: their working hours, other work, and the drive from the appointment
 *   before and to the one after (when maps are set up and the job's property has a pin).
 * - Find a time: free times on a day for the visit's length, for the ticked people (all of them) or anyone. Choosing one
 *   fills the start and end, and ticks the person with the shortest drive when nobody is ticked.
 * The form's own inputs stay the source of truth; this reads them and writes to them. The server still refuses overlaps.
 */
export function ScheduleHelper({
  propertyId,
  jobId,
  exceptVisitId,
}: {
  propertyId?: string | null;
  jobId?: string | null;
  exceptVisitId?: string;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const config = useMapsConfig();
  const job = useResource<Work>(!propertyId && jobId ? `jobs/${jobId}` : null);
  const target = propertyId ?? job.data?.propertyId ?? undefined;
  const [typed, setTyped] = useState<Typed>({ timed: false, start: '', end: '', userIds: [] });
  const formOf = useCallback(() => anchor.current?.closest('form') ?? null, []);
  useEffect(() => {
    const form = formOf();
    if (!form) return;
    const read = () => setTyped(readForm(form));
    read();
    form.addEventListener('input', read);
    form.addEventListener('change', read);
    // The time fields appear and disappear with the schedule kind.
    const observer = new MutationObserver(read);
    observer.observe(form, { childList: true, subtree: true });
    return () => {
      form.removeEventListener('input', read);
      form.removeEventListener('change', read);
      observer.disconnect();
    };
  }, [formOf]);

  // Whether the typed time fits each ticked person (asked half a second after the last change).
  const [fits, setFits] = useState<{ members: MemberFit[]; driveTimes: DriveState } | null>(null),
    [fitError, setFitError] = useState('');
  const minutes = typedMinutes(typed.start, typed.end);
  // As one text, because the list is new after every change of the form.
  const typedPeople = typed.userIds.join();
  useEffect(() => {
    setFitError('');
    if (!typed.timed || !minutes || !typedPeople) {
      setFits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      save<{ members: MemberFit[]; driveTimes: DriveState }>('schedule/feasibility', {
        startAt: localInputToIso(typed.start),
        endAt: localInputToIso(typed.end),
        userIds: typedPeople.split(','),
        ...(target ? { propertyId: target } : {}),
        ...(exceptVisitId ? { exceptVisitId } : {}),
      })
        .then((answer) => {
          if (live) setFits(answer);
        })
        .catch((cause) => {
          if (live) {
            setFits(null);
            setFitError(cause instanceof Error ? cause.message : 'The times could not be checked.');
          }
        });
    }, 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [typed.timed, typed.start, typed.end, typedPeople, minutes, target, exceptVisitId]);

  // Find a time.
  const [finding, setFinding] = useState(false),
    [day, setDay] = useState(''),
    [length, setLength] = useState(60);
  const [found, setFound] = useState<FindAnswer | null>(null),
    [findError, setFindError] = useState(''),
    [busy, setBusy] = useState(false);
  const open = () => {
    setFinding(true);
    setDay(typed.start.slice(0, 10) || companyDateKey(new Date()));
    setLength(minutes ?? 60);
    setFound(null);
    setFindError('');
  };
  const search = async () => {
    setBusy(true);
    setFindError('');
    try {
      setFound(
        await save<FindAnswer>('schedule/find-a-time', {
          from: day,
          minutes: length,
          step: 30,
          userIds: typed.userIds,
          ...(target ? { propertyId: target } : {}),
          ...(exceptVisitId ? { exceptVisitId } : {}),
        }),
      );
    } catch (cause) {
      setFound(null);
      setFindError(cause instanceof Error ? cause.message : 'Free times could not be found.');
    } finally {
      setBusy(false);
    }
  };
  const pick = (slot: FindAnswer['days'][number]['slots'][number]) => {
    const form = formOf();
    if (!form) return;
    const set = (name: string, value: string) => {
      const input = form.elements.namedItem(name) as HTMLInputElement | null;
      if (input) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    set('startAt', companyDateTimeInput(slot.startAt));
    set('endAt', companyDateTimeInput(slot.endAt));
    if (!typed.userIds.length) {
      const choice = [...slot.members].sort((a, b) => (a.driveSeconds ?? Infinity) - (b.driveSeconds ?? Infinity))[0];
      const box =
        choice &&
        form.querySelector<HTMLInputElement>(`input[name="assignedUserIds"][value="${CSS.escape(choice.id)}"]`);
      if (box && !box.checked) {
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    setFinding(false);
  };
  const attribution = (state: DriveState | undefined) =>
    (state === 'ON' || state === 'PARTIAL') && config?.mode === 'google' ? (
      <small className="maps-attribution">Drive times: Google Maps</small>
    ) : null;
  const notes = fits?.members.map(fitText).filter((line): line is string => !!line) ?? [];

  if (!typed.timed) return <div ref={anchor} hidden />;
  return (
    <div ref={anchor} className="schedule-helper">
      {fitError && <ErrorMessage message={fitError} />}
      {fits && (
        <div
          className={`fit-notes${fits.members.some((row) => row.status !== 'AVAILABLE') ? ' warn' : ''}`}
          role="status"
        >
          {fits.members.every((row) => row.status === 'AVAILABLE') && (
            <p>{fits.members.length === 1 ? `${fits.members[0].name} is` : 'Everyone ticked is'} free at this time.</p>
          )}
          {notes.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {driveNote(fits.driveTimes, config?.mode) && (
            <p className="muted">{driveNote(fits.driveTimes, config?.mode)}</p>
          )}
          {attribution(fits.driveTimes)}
        </div>
      )}
      {!finding ? (
        <Button type="button" variant="secondary" onClick={open}>
          <CalendarSearch size={14} />
          Find a time
        </Button>
      ) : (
        <div className="find-a-time">
          <div className="find-a-time-fields">
            <label>
              Day
              <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
            </label>
            <label>
              Length (minutes)
              <input
                type="number"
                min={15}
                max={720}
                step={15}
                value={length}
                onChange={(event) => setLength(Number(event.target.value))}
              />
            </label>
            <Button type="button" busy={busy} disabled={!day || !(length >= 15 && length <= 720)} onClick={search}>
              Show free times
            </Button>
            <Button type="button" variant="ghost" onClick={() => setFinding(false)}>
              Close
            </Button>
          </div>
          <p className="muted">
            {typed.userIds.length
              ? 'Times when everyone ticked is free.'
              : 'Times when anyone is free; choosing one ticks the person with the shortest drive.'}
          </p>
          {findError && <ErrorMessage message={findError} />}
          {found &&
            (() => {
              const slots = found.days[0]?.slots ?? [];
              return (
                <>
                  {driveNote(found.driveTimes, config?.mode) && (
                    <p className="muted">{driveNote(found.driveTimes, config?.mode)}</p>
                  )}
                  {attribution(found.driveTimes)}
                  {slots.length ? (
                    <ul className="free-times">
                      {slots.map((slot) => {
                        const range = driveRange(slot.members);
                        return (
                          <li key={slot.startAt}>
                            <button
                              type="button"
                              onClick={() => pick(slot)}
                              className={slot.members.some((row) => row.best) ? 'best' : undefined}
                            >
                              <strong>
                                {time(slot.startAt)}–{time(slot.endAt)}
                              </strong>
                              <span>
                                {slot.members
                                  .map((row) => `${row.name}${row.best ? ' (shortest drive)' : ''}`)
                                  .join(', ')}
                              </span>
                              {range && <small>{range}</small>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="muted">No free time that day for this length.</p>
                  )}
                </>
              );
            })()}
        </div>
      )}
    </div>
  );
}
