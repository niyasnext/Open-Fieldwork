'use client';
import { useRef, useState, type ReactNode } from 'react';
import type { BusinessHours } from '@/lib/company-settings';
import {
  alongTimeline,
  blockBox,
  gridHours,
  HOUR_HEIGHT,
  HOUR_WIDTH,
  hourLabel,
  keyedEnd,
  layoutColumns,
  minutesOn,
  openHours,
  resizedEnd,
  SNAP_MINUTES,
  stackedPlace,
  timeAt,
} from '@/lib/calendar-time';

/** One calendar item for the grid: timed ones carry their local start and end inputs; the rest sit in the all-day row. */
export type GridItem = {
  id: string;
  day: string;
  start: string | null;
  end: string | null;
  node: ReactNode;
  label: string;
  onResize?: (endMinutes: number) => void;
};
type DropProps = {
  onDragOver?: (event: React.DragEvent) => void;
  onDragLeave?: (event: React.DragEvent) => void;
  onDrop?: (event: React.DragEvent) => void;
};
type GridProps = {
  days: string[];
  items: GridItem[];
  hours: BusinessHours | null | undefined;
  today: string;
  hourCycle?: 'h12' | 'h23';
  dayLabel: (day: string) => { weekday: string; date: string };
  allDayDrop: (day: string) => DropProps;
  dropDay: string | null;
  isDragging: (event: React.DragEvent) => boolean;
  onDropAt?: (day: string, minutes: number, event: React.DragEvent) => void;
  /** "Stacked" (week view): one column, overlaps indented. */ stacked?: boolean;
  /** "Horizontal" (day view): the day as a timeline, anytime work in a column. */ horizontal?: boolean;
};
const LANE_HEIGHT = 58;
const clockText = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Changing an appointment's end: vertical grids drag the bottom edge, the horizontal timeline the right edge (mouse,
 * pen or touch). The edge is also a slider for the keyboard: the arrow keys move the end a quarter hour, Page Up and
 * Page Down an hour, Enter saves it and Escape (or leaving the edge) puts it back.
 */
function useResize(axis: 'y' | 'x') {
  const [resizing, setResizing] = useState<{ id: string; end: number } | null>(null);
  const from = useRef(0);
  const distance = (event: React.PointerEvent) => {
    const moved = (axis === 'y' ? event.clientY : event.clientX) - from.current;
    return axis === 'y' ? moved : alongTimeline(moved);
  };
  const handle = (item: { id: string; from: number; to: number; label: string; onResize?: (end: number) => void }) =>
    item.onResize ? (
      <span
        className={`tg-resize${axis === 'x' ? ' horizontal' : ''}`}
        role="slider"
        tabIndex={0}
        aria-label={`End time of ${item.label}`}
        aria-orientation={axis === 'y' ? 'vertical' : 'horizontal'}
        aria-valuemin={item.from + SNAP_MINUTES}
        aria-valuemax={1440}
        aria-valuenow={resizing?.id === item.id ? resizing.end : item.to}
        aria-valuetext={clockText(resizing?.id === item.id ? resizing.end : item.to)}
        title="Drag, or use the arrow keys and Enter, to change the end time"
        onKeyDown={(event) => {
          const pending = resizing?.id === item.id ? resizing.end : null;
          if ((event.key === 'Enter' || event.key === 'Escape') && pending !== null) {
            event.preventDefault();
            event.stopPropagation();
            setResizing(null);
            if (event.key === 'Enter' && pending !== item.to) item.onResize!(pending);
            return;
          }
          const next = keyedEnd(item.from, pending ?? item.to, event.key);
          if (next === null) return;
          event.preventDefault();
          event.stopPropagation();
          setResizing({ id: item.id, end: next });
        }}
        onBlur={() => {
          if (resizing?.id === item.id) setResizing(null);
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          from.current = axis === 'y' ? event.clientY : event.clientX;
          setResizing({ id: item.id, end: item.to });
        }}
        onPointerMove={(event) => {
          if (resizing?.id === item.id)
            setResizing({ id: item.id, end: resizedEnd(item.from, item.to, distance(event)) });
        }}
        onPointerUp={(event) => {
          if (resizing?.id !== item.id) return;
          event.preventDefault();
          event.stopPropagation();
          const next = resizedEnd(item.from, item.to, distance(event));
          setResizing(null);
          if (next !== item.to) item.onResize!(next);
        }}
        onPointerCancel={() => setResizing(null)}
      />
    ) : null;
  return { resizing, handle };
}

/** In a week that is wider than the screen, brings today beside the hours unless it is in view. */
export function showToday(scroller: HTMLElement | null) {
  const today = scroller?.querySelector('.tg-day-head.is-today')?.getBoundingClientRect(),
    hours = scroller?.querySelector('.tg-gutter')?.getBoundingClientRect();
  if (!scroller || !today || !hours) return;
  if (today.left < hours.right || today.right > scroller.getBoundingClientRect().right)
    scroller.scrollLeft += today.left - hours.right;
}

/**
 * The day and week views as a time grid. Business hours are white and other hours muted; the grid fits them and
 * widens to every appointment. Overlapping appointments share the width (or, stacked, indent). Anytime and all-day
 * items sit in the row above. With `onDropAt`, a visit dragged onto a time moves there (keeping its length); a visit
 * with `onResize` has an edge that drags to a new end.
 */
export function TimeGrid(props: GridProps) {
  const { days, items, hours, today, hourCycle, dayLabel, allDayDrop, dropDay, isDragging, onDropAt, stacked } = props;
  const timed = items
    .filter((item) => item.start && item.end)
    .map((item) => ({ ...item, from: minutesOn(item.start!, item.day), to: minutesOn(item.end!, item.day) }));
  const range = gridHours(
    hours,
    days,
    timed.map((item) => ({ start: item.from, end: item.to })),
  );
  const [dropAt, setDropAt] = useState<{ day: string; minutes: number } | null>(null);
  const { resizing, handle } = useResize(props.horizontal ? 'x' : 'y');
  if (props.horizontal && days.length === 1)
    return (
      <TimeLine
        {...props}
        timed={timed}
        range={range}
        dropAt={dropAt}
        setDropAt={setDropAt}
        resizing={resizing}
        handle={handle}
      />
    );
  const height = (range.to - range.from) * HOUR_HEIGHT;
  const offset = (event: React.DragEvent) =>
    event.clientY - (event.currentTarget as HTMLElement).getBoundingClientRect().top;
  const muted = (day: string) => {
    const open = openHours(hours, day);
    if (!open) return [{ top: 0, height }];
    const top = Math.max(0, ((open.open - range.from * 60) / 60) * HOUR_HEIGHT),
      bottom = Math.min(height, ((open.close - range.from * 60) / 60) * HOUR_HEIGHT);
    return [
      { top: 0, height: top },
      { top: bottom, height: height - bottom },
    ].filter((band) => band.height > 0);
  };
  return (
    <div
      className={`time-grid${days.length === 1 ? ' single-day' : ''}${stacked ? ' stacked' : ''}`}
      style={{ '--days': days.length } as React.CSSProperties}
    >
      <div className="tg-head">
        <span className="tg-gutter" />
        {days.map((day) => {
          const label = dayLabel(day);
          return (
            <div key={day} className={`tg-day-head${day === today ? ' is-today' : ''}`}>
              <span>{label.weekday}</span>
              <strong>{label.date}</strong>
              {day === today && <small>Today</small>}
            </div>
          );
        })}
      </div>
      <div className="tg-allday">
        <span className="tg-gutter">All day</span>
        {days.map((day) => {
          const rest = items.filter((item) => item.day === day && !(item.start && item.end));
          return (
            <div key={day} className={`tg-allday-cell${dropDay === day ? ' drop-ok' : ''}`} {...allDayDrop(day)}>
              {rest.map((item) => (
                <div key={item.id}>{item.node}</div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="tg-body">
        <div className="tg-hours" style={{ height }} aria-hidden="true">
          {Array.from({ length: range.to - range.from }, (_, index) => (
            <span key={index} style={{ top: index * HOUR_HEIGHT }}>
              {hourLabel(range.from + index, hourCycle)}
            </span>
          ))}
        </div>
        {days.map((day) => {
          const dayItems = timed.filter((item) => item.day === day);
          const columns = layoutColumns(dayItems.map((item) => ({ id: item.id, start: item.from, end: item.to })));
          return (
            <div
              key={day}
              className={`tg-day${day === today ? ' is-today' : ''}`}
              style={{ height, backgroundSize: `100% ${HOUR_HEIGHT}px` }}
              onDragOver={
                onDropAt
                  ? (event) => {
                      if (!isDragging(event)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      setDropAt({ day, minutes: timeAt(offset(event), range.from) });
                    }
                  : undefined
              }
              onDragLeave={
                onDropAt
                  ? (event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null);
                    }
                  : undefined
              }
              onDrop={
                onDropAt
                  ? (event) => {
                      event.preventDefault();
                      const minutes = timeAt(offset(event), range.from);
                      setDropAt(null);
                      onDropAt(day, minutes, event);
                    }
                  : undefined
              }
            >
              {muted(day).map((band, index) => (
                <i key={index} className="tg-closed" style={{ top: band.top, height: band.height }} />
              ))}
              {dropAt?.day === day && (
                <i className="tg-drop-line" style={{ top: ((dropAt.minutes - range.from * 60) / 60) * HOUR_HEIGHT }}>
                  <b>{clockText(dropAt.minutes)}</b>
                </i>
              )}
              {dayItems.map((item) => {
                const place = columns.get(item.id) ?? { column: 0, columns: 1 };
                const box = blockBox(item.from, resizing?.id === item.id ? resizing.end : item.to, range.from);
                const across = stacked
                  ? stackedPlace(place.column)
                  : {
                      left: `calc(${(place.column / place.columns) * 100}% + 2px)`,
                      width: `calc(${100 / place.columns}% - 4px)`,
                    };
                return (
                  <div
                    key={item.id}
                    className={`tg-item${resizing?.id === item.id ? ' is-resizing' : ''}`}
                    style={{
                      top: box.top,
                      height: box.height,
                      ...across,
                      ...(stacked ? { zIndex: 1 + place.column } : {}),
                    }}
                  >
                    {item.node}
                    {handle(item)}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

type Timed = GridItem & { from: number; to: number };
/** "Horizontal": the day laid out like a timeline, hours across, overlapping appointments in lanes and anytime work in a column. */
function TimeLine({
  days,
  items,
  hours,
  today,
  hourCycle,
  dayLabel,
  allDayDrop,
  dropDay,
  isDragging,
  onDropAt,
  timed,
  range,
  dropAt,
  setDropAt,
  resizing,
  handle,
}: GridProps & {
  timed: Timed[];
  range: { from: number; to: number };
  dropAt: { day: string; minutes: number } | null;
  setDropAt: (value: { day: string; minutes: number } | null) => void;
  resizing: { id: string; end: number } | null;
  handle: (item: Timed) => ReactNode;
}) {
  const day = days[0],
    label = dayLabel(day),
    width = (range.to - range.from) * HOUR_WIDTH;
  const lanes = layoutColumns(timed.map((item) => ({ id: item.id, start: item.from, end: item.to })));
  const laneCount = Math.max(1, ...[...lanes.values()].map((place) => place.column + 1));
  const x = (minutes: number) => ((minutes - range.from * 60) / 60) * HOUR_WIDTH;
  const offset = (event: React.DragEvent) =>
    alongTimeline(event.clientX - (event.currentTarget as HTMLElement).getBoundingClientRect().left);
  const open = openHours(hours, day);
  const muted = !open
    ? [{ left: 0, width }]
    : [
        { left: 0, width: Math.max(0, x(open.open)) },
        { left: Math.min(width, x(open.close)), width: Math.max(0, width - x(open.close)) },
      ].filter((band) => band.width > 0);
  const rest = items.filter((item) => !(item.start && item.end));
  return (
    <div className="time-line">
      <div className={`tg-day-head${day === today ? ' is-today' : ''}`}>
        <span>{label.weekday}</span>
        <strong>{label.date}</strong>
        {day === today && <small>Today</small>}
      </div>
      <div className="tl-row">
        <div className={`tl-anytime${dropDay === day ? ' drop-ok' : ''}`} {...allDayDrop(day)}>
          <span className="tg-gutter">Anytime</span>
          {rest.map((item) => (
            <div key={item.id}>{item.node}</div>
          ))}
        </div>
        <div className="tl-scroll">
          <div className="tl-track" style={{ width }}>
            <div className="tl-hours" aria-hidden="true">
              {Array.from({ length: range.to - range.from }, (_, index) => (
                <span key={index} style={{ left: index * HOUR_WIDTH }}>
                  {hourLabel(range.from + index, hourCycle)}
                </span>
              ))}
            </div>
            <div
              className="tl-lanes"
              style={{ height: laneCount * LANE_HEIGHT + 8, backgroundSize: `${HOUR_WIDTH}px 100%` }}
              onDragOver={
                onDropAt
                  ? (event) => {
                      if (!isDragging(event)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      setDropAt({ day, minutes: timeAt(offset(event), range.from) });
                    }
                  : undefined
              }
              onDragLeave={
                onDropAt
                  ? (event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null);
                    }
                  : undefined
              }
              onDrop={
                onDropAt
                  ? (event) => {
                      event.preventDefault();
                      const minutes = timeAt(offset(event), range.from);
                      setDropAt(null);
                      onDropAt(day, minutes, event);
                    }
                  : undefined
              }
            >
              {muted.map((band, index) => (
                <i key={index} className="tl-closed" style={{ left: band.left, width: band.width }} />
              ))}
              {dropAt?.day === day && (
                <i className="tl-drop-line" style={{ left: x(dropAt.minutes) }}>
                  <b>{clockText(dropAt.minutes)}</b>
                </i>
              )}
              {timed.map((item) => {
                const lane = lanes.get(item.id)?.column ?? 0,
                  end = resizing?.id === item.id ? resizing.end : item.to;
                return (
                  <div
                    key={item.id}
                    className={`tg-item tl-item${resizing?.id === item.id ? ' is-resizing' : ''}`}
                    style={{
                      left: x(item.from) + 2,
                      width: Math.max(x(Math.max(end, item.from + 15)) - x(item.from) - 4, 24),
                      top: 4 + lane * LANE_HEIGHT,
                      height: LANE_HEIGHT - 6,
                    }}
                  >
                    {item.node}
                    {handle(item)}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
