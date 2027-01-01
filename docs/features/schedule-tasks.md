# Schedule tasks and events

Tasks schedule time for work that will not be invoiced: errands, picking up supplies, follow-ups. Events put something on the whole team's schedule, such as a team meeting. The sales pipeline has its own opportunity tasks, which stay with their request or quote ([sales-pipeline.md](sales-pipeline.md#tasks-on-the-schedule)). The schedule shows both under Tasks.

## Tasks

### Data (migration 073)

- **`ScheduleTask`:** title (1-200 characters, trimmed), optional instructions (up to 5,000) and client, `startAt`/`endAt` (timed, or `anytime` for all day: the local day, midnight to midnight, as for visits), at most seven days long, `seriesId` for a repeating task, `teamReminderMinutes` (none, at start, 30 minutes, 1, 2, 5 or 24 hours before; not on all-day tasks), `completedAt`/`completedById`, the creator.
- **`ScheduleTaskAssignment`:** the people assigned (each once).
- **Scope keys:** the client, the creator, the completer, the task and the assignees all belong to the task's company. A deleted client takes its tasks (and their assignments) along; a client merge ([client-merge.md](client-merge.md)) moves them.
- The guard is exercised by `tests/migrations/schedule-tasks.mjs`.

### Who may do what

| Action             | Allowed                                                                                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See                | Everyone's tasks for administrators and office users who see everyone's schedule; their own (assigned) tasks for field users and office users limited to their own schedule (others' are 404). |
| Add or change      | Administrators and office users who edit everyone's schedule; office users who edit their own schedule, for tasks assigned to just themselves. Field users do not add tasks.                   |
| Delete             | Administrators and office users with "Edit and delete everyone's schedule"; own-schedule users for tasks assigned to just themselves.                                                          |
| Complete or reopen | The people assigned (field users included), and anyone who edits everyone's schedule.                                                                                                          |

### Routes

- `GET /schedule-tasks?from=&to=&crewId=`: tasks overlapping the range (oldest first), each with `client`, `assignees` and `completedAt`; a crew filter keeps its members' tasks. An answer holds at most 1,000 tasks; `X-Total-Count` has the total, and `limit` and `offset` read the others.
- `GET /clients/:id/schedule-tasks?status=open|all` (office users): the client's tasks; another company's client is 404.
- `POST /schedule-tasks` `{title, instructions?, clientId?, startAt+endAt | date, assignedUserIds?, repeat?: {frequency: WEEKLY|BIWEEKLY|MONTHLY, occurrences: 2-52}, emailTeam?, teamReminderMinutes?}` returns the created tasks (one, or the series sharing a `seriesId`; all-day tasks in a series keep whole local days).
- `PATCH /schedule-tasks/:id` changes one task: title, instructions, client, times, assignees, reminder; `emailTeam` emails only the people added. Fields that are not sent stay as they are; empty instructions clear them.
- `POST /schedule-tasks/:id/complete` and `/reopen` (doing it again changes nothing).
- `DELETE /schedule-tasks/:id` `{scope: ONE | LATER}`: this task, or this and the later tasks of its series (400 for a single task).
- **Long client lists:** an answer of `GET /clients/:id/schedule-tasks` holds at most 200 tasks, oldest first. `X-Total-Count` has the total, and `limit` and `offset` read the others.
- **Refusals:** an end before the start, over seven days, no date, a reminder on an all-day task, a repeat outside 2-52 or another company's person are 400; an unknown client is 404. Audited as `schedule_task.created`, `.updated`, `.completed`, `.reopened` and `.deleted`.

### Email and reminders

- **Email team about assignment:** the outbox's `team.assignment_notice` (kind `TASK`) emails the people assigned, "New task: <title>, <when>", with the client, instructions and a link to the schedule. A series is announced once.
- **Team reminder:** the team reminder worker queues `team.reminder` (kind `TASK`) for open, timed tasks when due, "Reminder: <title> (task), <when>"; a completed, moved or deleted task cancels it as for visits.

### Elsewhere

- **Schedule:** tasks show in every view in light blue (greyed with "Task · done" when completed), all-day ones before timed work; **Add → Task** for people who may add tasks; a task opens its details (Mark complete or Reopen, Edit, Delete with "Only this one" or "This and later").
- **Client page:** the Client schedule card lists the client's tasks with their visits and assessments and has **New task**.
- **Online booking:** an open, timed task keeps its assignees busy (`busyBetween`).
- **Deleting and merging clients:** `removes.tasks` counts the tasks that go with a deleted client; the merge preview counts `tasks` that move.
- **Tests:** `tests/integration/schedule-tasks.test.mjs`.

## Events

Events are assigned to the entire team, so everyone sees them on their schedule, such as a team meeting or a company barbecue. Once an event's time has passed it is greyed out with a check.

- **Data** (migration 074, `ScheduleEvent`): name (1-200 characters, trimmed), optional details (up to 5,000), a time or all day (at most seven days), the creator (a scope key keeps them in the company). The guard is exercised by `tests/migrations/schedule-events.mjs`.
- **Routes:** `GET /schedule-events?from=&to=` (everyone, field users included, sees every event of the company; at most 500 per answer, with `X-Total-Count`, `limit` and `offset` as for tasks), `POST /schedule-events` `{title, details?, startAt+endAt | date}`, `PATCH /schedule-events/:id` (fields that are not sent stay as they are), `DELETE /schedule-events/:id`. Audited as `schedule_event.created`, `.updated` and `.deleted`.
- **Who:** administrators and office users who edit their own or everyone's schedule add events; the creator changes or deletes theirs, and anyone who edits everyone's schedule changes any; viewers and field users only see them (403 otherwise; another company's event 404).
- **Schedule:** yellow cards ("Event · whole team", time or All day, name), greyed with a check ("Event · done") once ended; the type filter has **Events**; **Add → Event** for people who may add them; a card opens its details with Edit and Delete.
- **Online booking:** a timed event keeps the whole team busy; an all-day event does not block bookings (as all-day work).
- **Tests:** `tests/integration/schedule-events.test.mjs`.

## Not supported

Push notifications, a calendar color per person, dragging tasks between days, and repeating events.
