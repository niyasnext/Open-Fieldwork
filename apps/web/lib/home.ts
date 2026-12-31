// The visits on Home, by day. Pure and unit-tested.
type Planned = { startAt?: string | null };

export type VisitDay<T> = {
  key: string;
  /** Set for late visits, today and tomorrow; other days show their date. */
  name: string | null;
  visits: T[];
};

const nextDay = (key: string) => {
  const day = new Date(`${key}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
};

/**
 * Groups visits by the company's day (`dateKey` turns an instant into it), in the order given. Open visits of earlier
 * days come first, as "Late". Today is always there, also without visits, so that a free day is not mistaken for
 * tomorrow's list. Of the days after today, only the next `ahead` visits are kept.
 */
export function visitDays<T extends Planned>(
  visits: T[],
  today: string,
  dateKey: (instant: string) => string,
  ahead = 5,
): VisitDay<T>[] {
  const days: VisitDay<T>[] = [{ key: today, name: 'Today', visits: [] }];
  let later = 0;
  for (const visit of visits) {
    if (!visit.startAt) continue;
    const key = dateKey(visit.startAt);
    if (key < today) {
      if (days[0].key !== 'late') days.unshift({ key: 'late', name: 'Late', visits: [] });
      days[0].visits.push(visit);
      continue;
    }
    if (key > today && ++later > ahead) continue;
    let day = days.find((item) => item.key === key);
    if (!day) days.push((day = { key, name: key === nextDay(today) ? 'Tomorrow' : null, visits: [] }));
    day.visits.push(visit);
  }
  return days;
}
