import { Prisma } from '@prisma/client';
import { addDays, localDate, localMidnight } from '../time/time-policy';
import {
  daySlots,
  earliestDate,
  lastBookableDate,
  readHours,
  readMemberHours,
  type BookableMember,
  type BusyTime,
  type DayContext,
} from './booking-policy';

type Db = Prisma.TransactionClient;
const open = { in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[] };
export type BookingForm = {
  id: string;
  companyId: string;
  bookingKind: string | null;
  bookingMinutes: number | null;
  bookingInterval: number | null;
  bookingEarliestDays: number | null;
  bookingBuffer: number | null;
};

/**
 * What a booking form needs to offer times. Null when the company has no open business hours or the form has no
 * active bookable member, so the form takes no bookings. A job booking form's duration comes from the services the
 * client picked (`minutes`); without one its shortest service is used, which is enough to say whether the form can
 * take bookings at all.
 */
export async function bookingContext(db: Db, form: BookingForm, now: Date, minutes?: number) {
  if (form.bookingKind !== 'ASSESSMENT' && form.bookingKind !== 'JOB') return null;
  const company = await db.company.findUniqueOrThrow({
    where: { id: form.companyId },
    select: { timeZone: true, businessHours: true },
  });
  const hours = readHours(company.businessHours);
  const users = await db.user.findMany({
    where: { companyId: form.companyId, active: true, bookableForms: { some: { formId: form.id } } },
    select: { id: true, name: true, bookingHours: true },
    orderBy: { name: 'asc' },
  });
  if (!hours || !users.length) return null;
  const members: BookableMember[] = users.map((user) => ({
    id: user.id,
    name: user.name,
    hours: readMemberHours(user.bookingHours),
  }));
  const shortest =
    form.bookingKind === 'JOB'
      ? (
          await db.requestFormService.findFirst({
            where: { formId: form.id },
            orderBy: { minutes: 'asc' },
            select: { minutes: true },
          })
        )?.minutes
      : form.bookingMinutes;
  if (!shortest) return null;
  const rules = {
    minutes: form.bookingKind === 'JOB' ? (minutes ?? shortest) : form.bookingMinutes!,
    interval: form.bookingInterval!,
    earliestDays: form.bookingEarliestDays!,
    buffer: form.bookingBuffer!,
  };
  const today = localDate(now, company.timeZone);
  const earliest = earliestDate(today, rules.earliestDays, hours);
  const last = lastBookableDate(today);
  // With few open days, the notice can end after the last day clients may book.
  if (!earliest || earliest > last) return null;
  return { timeZone: company.timeZone, hours, members, rules, now, today, earliest, last };
}
export type BookingContext = NonNullable<Awaited<ReturnType<typeof bookingContext>>>;

/** The members' timed visits and assessments that are scheduled or in progress between two instants. */
export async function busyBetween(
  db: Db,
  companyId: string,
  userIds: string[],
  from: Date,
  to: Date,
): Promise<BusyTime[]> {
  const where = {
    companyId,
    anytime: false,
    status: open,
    startAt: { lt: to },
    endAt: { gt: from },
    assignments: { some: { userId: { in: userIds } } },
  };
  const select = { startAt: true, endAt: true, assignments: { select: { userId: true } } } as const;
  // An open, timed schedule task keeps its assignees busy too.
  const [visits, assessments, tasks] = await Promise.all([
    db.visit.findMany({ where, select }),
    db.requestAssessment.findMany({ where, select }),
    db.scheduleTask.findMany({
      where: {
        companyId,
        anytime: false,
        completedAt: null,
        startAt: { lt: to },
        endAt: { gt: from },
        assignments: { some: { userId: { in: userIds } } },
      },
      select,
    }),
  ]);
  // A timed event keeps the whole team busy.
  const events = await db.scheduleEvent.findMany({
    where: { companyId, anytime: false, startAt: { lt: to }, endAt: { gt: from } },
    select: { startAt: true, endAt: true },
  });
  const teamBusy = events.flatMap((event) =>
    userIds.map((userId) => ({ userId, startAt: event.startAt, endAt: event.endAt })),
  );
  return [
    ...teamBusy,
    ...[...visits, ...assessments, ...tasks].flatMap((row) =>
      row.assignments
        .filter((item) => userIds.includes(item.userId))
        .map((item) => ({ userId: item.userId, startAt: row.startAt!, endAt: row.endAt! })),
    ),
  ];
}

/** The times each of these local dates offers (busy work read once for the whole range, padded by the largest buffer). */
export async function slotsFor(db: Db, form: BookingForm, context: BookingContext, dates: string[]) {
  if (!dates.length) return [];
  const from = new Date(localMidnight(dates[0], context.timeZone).getTime() - 3_600_000);
  const to = new Date(localMidnight(addDays(dates[dates.length - 1], 1), context.timeZone).getTime() + 3_600_000);
  const busy = await busyBetween(
    db,
    form.companyId,
    context.members.map((member) => member.id),
    from,
    to,
  );
  const day: DayContext = { ...context, busy };
  return dates.map((date) => ({ date, slots: daySlots(date, day), busy }));
}
