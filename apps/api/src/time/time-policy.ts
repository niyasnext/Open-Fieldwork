import { BadRequestException } from '@nestjs/common';
import { OFFLINE_CLOCK_SKEW_MS, OFFLINE_MAX_AGE_MS } from '../common/offline';

export const builtInCategories = [
  ['JOB', 'Job'],
  ['VISIT', 'Visit'],
  ['ASSESSMENT', 'Assessment'],
  ['GENERAL', 'General'],
  ['DRIVING', 'Driving'],
  ['OFFICE', 'Office'],
  ['SUPPLIES', 'Supplies'],
  ['BREAK', 'Break'],
] as const;
export const mandatoryCategories = new Set(['JOB', 'VISIT', 'ASSESSMENT', 'GENERAL']);
export function seconds(start: Date, end: Date): number {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000));
}
/**
 * When a timer change made offline syncs, it keeps the time it was tapped. Device clocks may run up to two minutes
 * ahead; a change older than seven days is refused so the time is recorded by hand instead (limits in
 * common/offline.ts).
 */
export function offlineInstant(clientAt: string | undefined, now: Date): Date | null {
  if (!clientAt) return null;
  const at = new Date(clientAt);
  if (at.getTime() > now.getTime() + OFFLINE_CLOCK_SKEW_MS)
    throw new BadRequestException('The device clock is ahead of the server; check its time and try again');
  if (at.getTime() < now.getTime() - OFFLINE_MAX_AGE_MS)
    throw new BadRequestException('This timer change is more than seven days old; record the time by hand instead');
  return new Date(Math.min(at.getTime(), now.getTime()));
}
export function validateInterval(start: Date, end: Date, manual: boolean, now: Date) {
  const elapsed = end.getTime() - start.getTime();
  if (!Number.isFinite(elapsed) || elapsed < (manual ? 1000 : 0))
    throw new BadRequestException(manual ? 'Minimum manual duration is one second' : 'End must not precede start');
  if (manual && elapsed > 86400000) throw new BadRequestException('Manual time entries cannot exceed 24 hours');
  if (end.getTime() > now.getTime() + 60000) throw new BadRequestException('Time entries cannot end in the future');
}
// Creating a formatter is slow, and reports work out the day of thousands of records.
const dayFormats = new Map<string, Intl.DateTimeFormat>();
export function localDate(instant: Date, timeZone: string): string {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(timeZone, format);
  }
  const parts = format.formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export function validLocalDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value &&
    value >= '1900-01-01' &&
    value <= '2200-12-31'
  );
}
export function addDays(value: string, count: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
// Search for the first instant of a local calendar date, including midnight DST changes.
export function localMidnight(value: string, timeZone: string): Date {
  const utc = Date.parse(`${value}T00:00:00Z`);
  let low = utc - 36 * 3600000,
    high = utc + 36 * 3600000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (localDate(new Date(middle), timeZone) < value) low = middle + 1;
    else high = middle;
  }
  return new Date(low);
}
export function periodDays(date: string, view: 'day' | 'week', weekStartsOn: number): string[] {
  if (view === 'day') return [date];
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const first = addDays(date, -((weekday - weekStartsOn + 7) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}
// Prefix differences conserve stored seconds when milliseconds straddle midnight.
export function clippedSeconds(start: Date, end: Date, from: Date, to: Date, storedSeconds?: number): number {
  const lower = Math.max(start.getTime(), from.getTime());
  const upper = Math.min(end.getTime(), to.getTime());
  if (upper <= lower) return 0;
  if (storedSeconds !== undefined) {
    const elapsed = end.getTime() - start.getTime();
    const prefix = (instant: number) => Math.floor(storedSeconds * ((instant - start.getTime()) / elapsed));
    return prefix(upper) - prefix(lower);
  }
  return Math.floor((upper - start.getTime()) / 1000) - Math.floor((lower - start.getTime()) / 1000);
}
export type TimeTotals = {
  totalSeconds: number;
  payableSeconds: number;
  unpaidSeconds: number;
  runningSeconds: number;
};
export const emptyTotals = (): TimeTotals => ({
  totalSeconds: 0,
  payableSeconds: 0,
  unpaidSeconds: 0,
  runningSeconds: 0,
});
export function addTotal(total: TimeTotals, duration: number, payable: boolean, running: boolean) {
  if (running) total.runningSeconds += duration;
  else {
    total.totalSeconds += duration;
    if (payable) total.payableSeconds += duration;
    else total.unpaidSeconds += duration;
  }
}
