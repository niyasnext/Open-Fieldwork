# Sales pipeline

The sales pipeline is a board of open requests and quotes, grouped by stage, so a sales team can see what is waiting, move opportunities forward, assign a salesperson, track follow-up tasks and record why an opportunity was lost. The data is a salesperson on requests and quotes, a lost outcome (`lostAt`, `lostById`, `lostReason`) on requests and quotes, and `OpportunityTask` (migration 042).

## Access

Every route is office-only and needs requests EDIT, quotes EDIT, everyone's schedule (EDIT_ALL), Show pricing and Reports; administrators always pass. Field users, crew leads (no reports) and Viewers get 403. Records of another company give 404. Mark as Lost archives, so it also needs requests DELETE or quotes DELETE, like archiving.

## Opportunities and stages

- **Requests:** a request that is not converted or archived is an opportunity. Its stage follows its request status:
  - New → New request;
  - Unscheduled → Assessment unscheduled;
  - Today, Upcoming or Overdue → Assessment scheduled;
  - Assessment completed → Assessment completed.
- **Quotes:** Draft, Awaiting response and Changes requested are their own stages.
  - A quote converted from a request continues that opportunity. It dates from the request, and its tasks and salesperson come along.
  - Several requests or quotes for a client are separate opportunities.
- **Won:**
  - a quote is won when approved (`approvedAt`), at its total;
  - a request converted straight to a job is won when it converted, at the job's total.
  - Won opportunities leave the board.
- **Lost:** `POST /pipeline/{requests|quotes}/:id/lost { reason? }` archives the record with the time, the user and an optional reason (1–200 characters). It is not available for draft quotes (409 `DRAFT_QUOTE`) or closed opportunities (409 `OPPORTUNITY_CLOSED`).
  - **A lost request:** its scheduled assessment is cancelled and its open tasks are completed.
  - **A lost quote:** its tasks are deleted and its follow-up reminders stop.
  - Archiving without marking lost closes an opportunity without an outcome, and deletes its tasks.
  - SQL keeps lost records archived and the lost fields paired.

## Routes

- `GET /pipeline?salespersonId=<id>|unassigned&from=&to=&sort=time_in_stage|created|value&search=` returns:
  - `stages[]`: `{ key, label, count, valueCents, items[] }`;
  - `won30`, `lost30`: `{ count, valueCents }` for the last 30 days, including today;
  - `salespeople[]`;
  - `total`.
- **Cards** carry:
  - kind, id, number, title, client, salesperson and `valueCents` (quotes only);
  - `createdAt`, `stageSince` and `freshness`: `NEW` under an hour and `STALE` over 24 hours, counted from the opportunity's creation;
  - `canMarkLost`;
  - `task`: the open task due first, the first created on a tie, or the oldest when none are dated, with `overdue`;
  - `openTasks`.
- **Filters and sorting:**
  - `from`/`to` are company-local created dates.
  - Search matches the title, the client name or `#number`.
  - Time in stage puts the longest waiting first (from the request's creation, its assessment's creation or completion, or the quote's creation, sending or change request). Created puts the newest first; value the largest first.
- `GET /pipeline/outcomes?type=won|lost|all&from=&to=` is the Sales Outcomes report: `items[]` (outcome, kind, title, number, client, created, closed, total, lost reason), plus `won` and `lost` totals. The dates filter by when the opportunity closed; with no dates it covers all time.
- `GET /pipeline/requests/:id` and `/pipeline/quotes/:id` return the brief:
  - the record, client contact, property, value, salesperson, stage, time in stage and tasks (open first by due date, then completed);
  - for quotes, the request it came from and any change request.
- `PATCH /pipeline/{requests|quotes}/:id/salesperson { salespersonId | null }` takes an active team member of the company, on open opportunities only. Audited.
- **Tasks:**
  - `POST /pipeline/{requests|quotes}/:id/tasks { title, instructions?, ownerId?, dueOn? }`;
  - `PATCH /pipeline/tasks/:id { title?, instructions?, ownerId?, dueOn?, completed? }`;
  - `DELETE /pipeline/tasks/:id`.
  - Limits: title 1–120 characters, instructions at most 2000, a real date, an active owner.
  - At most 5 open and 5 completed tasks per opportunity (409 `TASK_LIMIT`); tasks only on open opportunities. Tasks are internal; nothing is sent to clients. Audited.

## Web

- **Pipeline** (between Quotes and Jobs) appears for users with access. It has:
  - the Won and Lost boxes (opening the report);
  - search, salesperson, created-date presets (last week, last 30 days, last month, this month, this year, last 12 months, custom; weeks start on Monday) and sort;
  - one column per stage, with a count and value.
- **Cards** open the brief panel. It has client details, View request or quote, the salesperson, **Mark as lost** (suggested reasons or Other), and tasks (add, complete or reopen, delete). It works like a dialog: the focus moves into it, Escape closes it (unless the field in use holds text), and the focus returns to the card.
- **The Sales outcomes view** filters by All, Won or Lost and by closed date (with All time).

## Drag and drop

Moving a card triggers the stage's action (schedule an assessment, complete it, create a quote, send it); backwards moves are not supported. The board's cards also carry `stage`, `assessmentId` (requests) and `approvalPending`.

| Card                            | Dropped on             | What happens                                                                                                                                                        |
| ------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request                         | Assessment unscheduled | After a confirmation, an assessment without a date is added (`POST /requests/:id/assessment {schedule: "UNSCHEDULED"}`).                                            |
| Request                         | Assessment scheduled   | The assessment form opens on "Set a time", for the request's assessment if it has one, otherwise for a new one.                                                     |
| Request with a dated assessment | Assessment completed   | After a confirmation, the assessment is completed (`PATCH /assessments/:id {status: "COMPLETED"}`).                                                                 |
| Request                         | Draft quote            | After a confirmation, the request converts to a quote; the opportunity continues as the quote.                                                                      |
| Draft quote                     | Awaiting response      | After a confirmation, the quote is marked as sent and its email is queued. A quote without line items is refused with the server's "Add line items before sending". |
| Quote awaiting response         | Changes requested      | After a confirmation, changes requested is recorded.                                                                                                                |

- **Refused moves:** backwards moves, a held online booking, and moves that skip a step say why ("Cards only move forward…", "Accept or decline this online booking on the request first.", "Schedule an assessment before completing it.", "Give the assessment a date before completing it.", "Create a quote from this request first.", "Send the quote before recording requested changes.").
- **Without a mouse:** the brief's **Move to** lists the later stages the card can reach and starts the same actions, for keyboards and touch screens.
- **Rules:** the actions use the same routes and permissions as the request and quote pages; the move rules are in `apps/web/lib/pipeline-moves.ts`.

## Tasks on the schedule

Dated tasks show on the owner's schedule.

- `GET /opportunity-tasks?from=&to=&crewId=` (company-local dates, at most 62 days apart) lists open and completed tasks due in the range, each with its owner and opportunity.
  - People with pipeline access see everyone's. Anyone else, field users included, sees the tasks they own.
  - `crewId` keeps tasks owned by the crew's current members, following the schedule's crew filter.
- `PATCH /opportunity-tasks/:id {completed}` lets the owner, or anyone with pipeline access, complete or reopen a task. Others get 404. Open opportunities and the five open and five completed limits still apply, and it is audited with `from: "schedule"`.
- **The schedule:** tasks show as blue **Task** cards on their due day, before the day's appointments. Completed ones are greyed out and struck through ("Task · done").
  - The type filter has **Tasks**, the status filter treats open tasks as Scheduled and done ones as Completed, and the summary counts them.
  - A task opens a dialog with its due day, owner, status and instructions, and **Mark complete** or **Reopen task**. People with pipeline access also get **Open the sales pipeline**.

## Custom stages and brief notes (migration 081)

A company can create up to 25 custom stages and place them after any built-in stage, in both the requests and quotes sections. The first stage of each section cannot be replaced or moved. If an opportunity reaches a built-in state, its card moves back into the correct built-in stage even if it was placed in a custom stage. Only custom stages are renamed, reordered or deleted, and opportunities can be dragged into any custom stage without restrictions.

- **Data:**
  - **Stages:** `PipelineCustomStage` (`section` REQUEST|QUOTE, `name` 1–40 trimmed, `afterStage` a built-in stage of that section, `position`). Order is unique per built-in stage (deferred, so two stages can swap), with at most 25 per company (a trigger).
  - **Placements:** `PipelinePlacement` puts one request or one quote in a custom stage, remembering the built-in stage it was placed from. Stage, record and person are all the same company's; deleting a stage or the record removes the placement.
- **Board:** `GET /pipeline` lists the columns in order. Each built-in stage is followed by its custom stages, each `{key (the stage id), label, custom: true, section, afterStage}`.
  - **Cards:** each card adds `column`. A placed card shows in its custom stage while its request or quote is still in the built-in stage it was placed from; any other built-in state wins. Its time in stage counts from when it was placed.
- **Routes** (pipeline access, as the board):
  - `POST /pipeline/stages` `{section, name, afterStage}` adds a stage last after that built-in stage. A stage must follow a built-in stage of its own section, and a 26th is 409 "A pipeline has at most 25 custom stages".
  - `PATCH /pipeline/stages/:id` `{name?, afterStage?, position?}` renames or moves a stage within its section ("A stage stays in its own section"); positions close up behind it.
  - `DELETE /pipeline/stages/:id` returns `{deleted, returnedCards}`; the cards go back to their built-in stages.
  - `PUT /pipeline/requests/:id/stage` and `/quotes/:id/stage` take `{stageId}` (any custom stage, either section) or `{stageId: null}` to take the card back out. Closed opportunities are 409; another company's stage is 400.
  - **Audit:** `pipeline.stage_created`, `pipeline.stage_updated`, `pipeline.stage_deleted`, `request.pipeline_stage_set` and `quote.pipeline_stage_set`.
  - **Brief:** it adds `customStage` (`{id, name, since}`, or null).
- **Web:**
  - **Edit stages:** a toolbar button lists each section's built-in stages (locked, **Add a stage after**) with their custom stages, each renamed in place, moved with **Up** and **Down** buttons, or deleted after a confirmation that says how many cards return.
  - **Board:** custom columns are dashed and tagged Custom. A card dropped on one is placed there; dropped back on its built-in stage it leaves the custom stage. Moves between built-in stages keep their actions (above).
  - **Brief:** "Move to" offers "Back to <stage>", the later stages and every custom stage.
- **Notes in the brief:** the brief shows the request's or quote's Notes card, with files, linking and @mentions ([notes.md](notes.md)). The card reloads itself after its own changes.
- **Automations:** custom stages do not trigger automations.
- **Approval:** an approved quote wins the opportunity and leaves the board; it does not move into an "approved" stage.
- **Tests:** `apps/api/src/sales/pipeline-policy.test.ts` (columns, placement rule), `apps/web/tests/pipeline.test.cjs` (drops, Up and Down), `tests/integration/pipeline-stages.test.mjs`.

## Not supported

- The Sales Outcomes report on the Reports or Insights page; it opens from the pipeline.
- Moving a card backwards between built-in stages.
