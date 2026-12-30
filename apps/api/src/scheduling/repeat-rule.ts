import { z } from 'zod';
import { addDays } from '../time/time-policy';

/**
 * A recurring job's visits repeat daily, weekly on chosen days, monthly on chosen days of the month or on the 1st–4th
 * of a weekday, or yearly, every N periods, from a start date until "Ends after" a length of time (dates before the
 * same date that long after the start count) or "Ends on" a date (that date included). Visits are timed (a local
 * start and end time) or anytime. "As needed": no visits are made, and visits can be made later; such a series has no
 * dates and no end, and the job stays recurring (for billing) while visits are added one at a time. Pure date
 * arithmetic on local calendar dates; the caller turns dates into instants in the company time zone.
 */
export const MAX_SERIES_VISITS = 366;
/** A series ends within five years of its start. */
export const MAX_SERIES_YEARS = 5;
export const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export type Repeat =
  | { every: 'DAY'; interval: number }
  | { every: 'WEEK'; interval: number; weekdays: number[] }
  | { every: 'MONTH'; interval: number; monthDays: (number | 'LAST')[] }
  | { every: 'MONTH'; interval: number; monthWeekdays: { week: number; weekday: number }[] }
  | { every: 'YEAR'; interval: number }
  | { every: 'AS_NEEDED' };
export type Ends = { after: number; unit: 'DAYS' | 'WEEKS' | 'MONTHS' | 'YEARS' } | { on: string };
export type SeriesPattern = {
  startDate: string;
  startTime: string | null;
  endTime: string | null;
  repeat: Repeat;
  ends?: Ends;
};

const localDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-10-18')
  .refine(
    (value) =>
      Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
    'Not a real date',
  );
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:30');
const interval = z.number().int().min(1).max(99);
const unique = <T>(values: T[]) => new Set(values.map((value) => JSON.stringify(value))).size === values.length;
const repeatSchema = z.union([
  z.object({ every: z.literal('DAY'), interval }).strict(),
  z
    .object({
      every: z.literal('WEEK'),
      interval,
      weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(unique, 'Each day once'),
    })
    .strict(),
  z
    .object({
      every: z.literal('MONTH'),
      interval,
      monthDays: z
        .array(z.union([z.number().int().min(1).max(31), z.literal('LAST')]))
        .min(1)
        .max(32)
        .refine(unique, 'Each day once'),
    })
    .strict(),
  z
    .object({
      every: z.literal('MONTH'),
      interval,
      monthWeekdays: z
        .array(z.object({ week: z.number().int().min(1).max(4), weekday: z.number().int().min(0).max(6) }).strict())
        .min(1)
        .max(28)
        .refine(unique, 'Each day once'),
    })
    .strict(),
  z.object({ every: z.literal('YEAR'), interval }).strict(),
  z.object({ every: z.literal('AS_NEEDED') }).strict(),
]);
const endsSchema = z.union([
  z.object({ after: z.number().int().min(1).max(999), unit: z.enum(['DAYS', 'WEEKS', 'MONTHS', 'YEARS']) }).strict(),
  z.object({ on: localDay }).strict(),
]);
/** The repeat fields of a new or changed series (people, crews and the change's date are added by the caller). */
export const seriesPatternFields = {
  startDate: localDay,
  startTime: clock.nullable().default(null),
  endTime: clock.nullable().default(null),
  repeat: repeatSchema,
  ends: endsSchema.optional(),
};
/** Times come together (a timed series) or not at all (anytime), and a timed visit ends after it starts. */
export function patternProblem(pattern: SeriesPattern) {
  if ((pattern.startTime === null) !== (pattern.endTime === null))
    return 'Give both a start and an end time, or neither for anytime visits';
  if (pattern.startTime !== null && pattern.endTime! <= pattern.startTime)
    return 'The end time must be after the start time';
  if (pattern.repeat.every === 'AS_NEEDED') return pattern.ends ? 'An as-needed series has no end' : null;
  if (!pattern.ends) return 'Choose when the series ends';
  if ('on' in pattern.ends && pattern.ends.on < pattern.startDate) return 'The series cannot end before it starts';
  return null;
}

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const iso = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
const parts = (date: string) => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
  day: Number(date.slice(8, 10)),
});
/** The same day `count` months later, at most the last day of that month. */
export function addMonths(date: string, count: number) {
  const { year, month, day } = parts(date);
  const first = new Date(Date.UTC(year, month - 1 + count, 1));
  return iso(
    first.getUTCFullYear(),
    first.getUTCMonth() + 1,
    Math.min(day, daysInMonth(first.getUTCFullYear(), first.getUTCMonth() + 1)),
  );
}
/** The first date after the series (exclusive). */
export function seriesUntil(startDate: string, ends: Ends) {
  if ('on' in ends) return addDays(ends.on, 1);
  if (ends.unit === 'DAYS') return addDays(startDate, ends.after);
  if (ends.unit === 'WEEKS') return addDays(startDate, ends.after * 7);
  return addMonths(startDate, ends.after * (ends.unit === 'YEARS' ? 12 : 1));
}

/**
 * The series' local dates in order, from the start date until it ends. Throws when it would end more than five years
 * after the start; returns at most `limit` dates (pass MAX_SERIES_VISITS + 1 to detect a series that is too long).
 */
export function seriesDates(
  pattern: Pick<SeriesPattern, 'startDate' | 'repeat' | 'ends'>,
  limit = MAX_SERIES_VISITS + 1,
): string[] {
  const { startDate: start, repeat } = pattern;
  if (repeat.every === 'AS_NEEDED' || !pattern.ends) return [];
  const until = seriesUntil(start, pattern.ends);
  if (until > addMonths(start, MAX_SERIES_YEARS * 12))
    throw new Error(`A series ends within ${MAX_SERIES_YEARS} years of its start`);
  const dates: string[] = [];
  const take = (date: string) => {
    if (date >= start && date < until && dates.length < limit) dates.push(date);
  };
  if (repeat.every === 'DAY') {
    for (let date = start; date < until && dates.length < limit; date = addDays(date, repeat.interval)) take(date);
  } else if (repeat.every === 'WEEK') {
    // Weeks run Sunday to Saturday, like the weekday boxes in the form; the start's week is the first.
    const days = [...repeat.weekdays].sort((a, b) => a - b);
    for (
      let week = addDays(start, -weekday(start));
      week < until && dates.length < limit;
      week = addDays(week, 7 * repeat.interval)
    )
      for (const day of days) take(addDays(week, day));
  } else if (repeat.every === 'MONTH') {
    const { year, month } = parts(start);
    for (let index = 0; dates.length < limit; index += repeat.interval) {
      const first = new Date(Date.UTC(year, month - 1 + index, 1)),
        y = first.getUTCFullYear(),
        m = first.getUTCMonth() + 1;
      if (iso(y, m, 1) >= until) break;
      const length = daysInMonth(y, m);
      const days =
        'monthDays' in repeat
          ? // A day the month does not have is skipped ("Last day" is the month's end).
            repeat.monthDays.map((day) => (day === 'LAST' ? length : day)).filter((day) => day <= length)
          : repeat.monthWeekdays.map(
              ({ week, weekday: wanted }) =>
                1 + ((wanted - new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 7) % 7) + (week - 1) * 7,
            );
      for (const day of [...new Set(days)].sort((a, b) => a - b)) take(iso(y, m, day));
    }
  } else {
    // Yearly on the start's month and day; 29 February falls on the 28th in other years.
    for (let index = 0; dates.length < limit; index += repeat.interval) {
      const date = addMonths(start, index * 12);
      if (date >= until) break;
      take(date);
    }
  }
  return dates;
}

const ordinal = (value: number) =>
  `${value}${value % 100 >= 11 && value % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][value % 10] ?? 'th')}`;
const list = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
/** "Weekly on Sundays", "Every 2 weeks on Mondays and Wednesdays", "Monthly on the 1st and 3rd Friday", "Daily", "Yearly". */
export function describeRepeat(repeat: Repeat) {
  if (repeat.every === 'AS_NEEDED') return 'As needed';
  const every = (unit: string, plain: string) => (repeat.interval === 1 ? plain : `Every ${repeat.interval} ${unit}s`);
  if (repeat.every === 'DAY') return every('day', 'Daily');
  if (repeat.every === 'YEAR') return every('year', 'Yearly');
  if (repeat.every === 'WEEK')
    return `${every('week', 'Weekly')} on ${list([...repeat.weekdays].sort((a, b) => a - b).map((day) => `${weekdayNames[day]}s`))}`;
  if ('monthDays' in repeat) {
    const days = [...repeat.monthDays]
      .sort((a, b) => (a === 'LAST' ? 32 : a) - (b === 'LAST' ? 32 : b))
      .map((day) => (day === 'LAST' ? 'last day' : ordinal(day)));
    return `${every('month', 'Monthly')} on the ${list(days)}`;
  }
  const byDay = new Map<number, number[]>();
  for (const { week, weekday: day } of repeat.monthWeekdays) byDay.set(day, [...(byDay.get(day) ?? []), week]);
  const phrases = [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([day, weeks]) => `${list(weeks.sort((a, b) => a - b).map(ordinal))} ${weekdayNames[day]}`);
  return `${every('month', 'Monthly')} on the ${list(phrases)}`;
}

/** The legacy stored shape of a series (weekly, every two weeks or monthly, a number of visits). */
export type LegacyRule = {
  startAt: string;
  endAt: string;
  frequency: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
  occurrences: number;
  timeZone: string;
};
export const isLegacyRule = (rule: unknown): rule is LegacyRule =>
  !!rule && typeof rule === 'object' && 'frequency' in rule && 'occurrences' in rule;
/**
 * The repeat of a legacy rule in today's terms. Its monthly series clamped to short months, so a start on the 31st is
 * the last day of every month; a start on the 29th or 30th keeps that day, which February may not have.
 */
export function legacyRepeat(rule: LegacyRule, startDate: string): Repeat {
  if (rule.frequency === 'MONTHLY') {
    const day = parts(startDate).day;
    return { every: 'MONTH', interval: 1, monthDays: [day === 31 ? 'LAST' : day] };
  }
  return { every: 'WEEK', interval: rule.frequency === 'BIWEEKLY' ? 2 : 1, weekdays: [weekday(startDate)] };
}
