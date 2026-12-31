// Single-visit edits: a new time or team affects only this visit. Pure helpers, unit-tested.
export type VisitTimes = { startAt: string; endAt: string; assignments?: { userId: string }[] };

/** What an edit changes, compared by instant (not string form) and by the set of assignees. */
export function visitChange(visit: VisitTimes, startAt: string, endAt: string, assignedUserIds: string[]) {
  const rescheduled =
    Date.parse(startAt) !== Date.parse(visit.startAt) || Date.parse(endAt) !== Date.parse(visit.endAt);
  const before = (visit.assignments ?? [])
    .map((assignment) => assignment.userId)
    .sort()
    .join();
  const reassigned = before !== [...new Set(assignedUserIds)].sort().join();
  return { rescheduled, reassigned, changed: rescheduled || reassigned };
}

/** The optional client notice is only meaningful for a new time that is still ahead. */
export function canNotifyReschedule(change: { rescheduled: boolean }, startAt: string, now = Date.now()) {
  return change.rescheduled && Date.parse(startAt) > now;
}

// Sent through the manual appointment reminder route, so only documented reminder variables are used.
export const rescheduleNotice = {
  subject: 'Your {{appointment_type}} has been rescheduled',
  body: 'Hi {{client_name}},\n\nYour {{appointment_type}} with {{company_name}} is now scheduled for {{appointment_date}} at {{appointment_time}}{{property_address}}.\n\nIf the new time does not work for you, please contact us.',
};

/**
 * The people ticked in a form's team list, for the request. While the list is loading or could not load, nothing is
 * known about the choice, so the request names no team and the API keeps the one there is.
 */
export function chosenTeam(
  data: FormData,
  list: { data: unknown; loading: boolean; error: string },
): { assignedUserIds?: string[] } {
  if (list.loading || list.error || !list.data) return {};
  return { assignedUserIds: data.getAll('assignedUserIds').map(String) };
}
