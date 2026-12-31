# Offline field work

Field staff can keep working without a connection. Timers, job notes, job files, checklist images and signatures, and checklist answers made offline are kept on the device and synced, safely and in order, when the connection returns. Visited pages open from the last kept copy.

Timers, notes, job files, and checklist images and signatures all take an idempotency key, so a change sent twice is applied once. Notes, files and checklist assets also store a fingerprint of the request (migration 047).

Shared rules (`apps/api/src/common/offline.ts`):

- **Clock limits:** a device clock may run up to two minutes ahead, and a change more than seven days old is not trusted to its device time.
- **Idempotency:** a repeated key returns the first result. The same key with other details is 409.

## Timer API

`POST /api/v1/timers/start` and `POST /api/v1/timers/:id/stop` take an optional `clientAt` (an ISO date-time with an offset): the moment the change was tapped on a device that was offline.

- **Without `clientAt`:** the server's time is used.
- **With `clientAt`:**
  - **Future:** a time more than two minutes ahead of the server gives 400 "The device clock is ahead of the server; check its time and try again". Up to two minutes ahead is clamped to now.
  - **Too old:** a time more than seven days old gives 400 "This timer change is more than seven days old; record the time by hand instead".
  - **Start or switch:** the new timer starts at that time. A replaced timer ends at the same moment. The time is never earlier than the replaced timer's start.
  - **Stop:** the timer ends at that time, never before it started. Stopping a timer that has already ended changes nothing.
- **Checks that still apply:**
  - `expectedActiveId`: a switch made offline after the timer changed elsewhere gives 409 "Active timer changed; refresh before switching".
  - The overlap check refuses a start inside time already recorded.
  - Idempotency keys: syncing the same change twice returns the first result.
- **Audit:** `time.started` and `time.stopped` entries for these changes carry `recordedOffline: true` and the device's `clientAt`.
- **Response:** `serverNow` and the entries' elapsed seconds use the server's clock. A timer started offline hours ago shows those hours.

## Notes, files and checklists API

- **Notes:** `POST /api/v1/jobs/:id/notes` takes `{ body, idempotencyKey?, clientAt? }`.
  - A retry with the same key returns the first note. The same key with another note is 409 "Idempotency key already used for a different note".
  - The note shows when it was written on the device (`clientAt`) when that is plausible: no more than two minutes ahead (clamped to now) and no more than seven days old. Otherwise it shows when it reached the server.
  - A note is never refused for its clock, since that would lose what was written. The audit (`note.created`) marks it with `recordedOffline` and `clientAt`.
  - Responses and job details never include a note's key or fingerprint. Job details (office and field) list notes newest first with their author (`author: { id, name }`).
- **Job files:** `POST /api/v1/jobs/:id/attachments` takes an optional `idempotencyKey`.
  - A retry with the same key returns the same attachment: a fresh `uploadUrl` while it is `PENDING` (the earlier upload was interrupted), or `status: "READY"` with no `uploadUrl` once it has completed.
  - The same key with another file name, size, type or job is 409 "Idempotency key already used for a different upload".
  - `POST /attachments/:id/complete` marks a file ready, and audits `attachment.uploaded`, once even when two tabs or devices complete it at the same moment.
- **Checklist images and signatures:** `POST /api/v1/checklist-instances/:id/assets` takes an optional `idempotencyKey`, with the same replay rules (`checklist-assets/:id/complete` returns a ready asset unchanged).
- **Checklist answers:** `POST /api/v1/checklist-instances/:id/save` also takes an optional `clientAt` (audited with `checklist.saved`).
  - The version check still applies. A save made offline on a checklist that someone else saved meanwhile is 409 "Checklist changed; refresh before saving", rather than overwriting their answers.

## Web: opening offline (`apps/web/public/sw.js`)

- **Registration:** a service worker, registered once a person is signed in.
- **Strategy:** network first for page loads, Next.js assets and API reads (GET `/api/v1/*`).
  - Online, answers are used and kept. When the browser has no room for the copy, the answer is still used.
  - When there is no response, or the server is unreachable (502-504, or the proxy's plain-text 500 for an API read), the last kept copy is served. A page load falls back to any kept page, since every page is the same app.
- **Never kept:** sign-in and sign-out, public pages (`/api/v1/public/*`), the client portal and the health check.
- **Clearing:** kept data (`open-fieldwork-data-v1`) is deleted at sign-in and sign-out.
- **Freshness:** `/sw.js` is served with `Cache-Control: no-cache, no-store, must-revalidate`, so a new version takes over at once.
- **Connectivity messages:** the worker tells open pages `{ type: 'open-fieldwork-connectivity', state: 'offline' | 'online' }` when it falls back to its copy and when the network works again.
- **Open pages:** a page keeps what it shows when it cannot load it again because of the connection (`useResource` in `apps/web/lib/hooks.ts`). This also covers the first page opened on a device, which loads before the worker runs and so has no kept copy.

## Web: the sync queue

Code: `apps/web/lib/sync-store.ts` (keeping and sending), `apps/web/lib/sync-queue.ts` (its rules), `apps/web/lib/offline-files.ts` and `apps/web/components/sync-queue.tsx` (what the person sees).

The page has one store per person, shared by all screens and kept while the person moves between pages. Every change starts from the stored queue, so a change made on another page or in another tab is never overwritten.

- **What can be kept:** timer starts, switches and stops; job notes, job files, checklist images and signatures, and checklist answers.
- **When a change is kept:**
  - while the device is offline, or while earlier changes still wait;
  - when its send fails for lack of a connection (an upload interrupted part-way is kept too);
  - when the session has ended (401);
  - when it refers to something still waiting on the device (answers that include an image saved offline).
- **Storage:** the queue is kept in browser `localStorage`, keyed per signed-in user (`open-fieldwork.sync-queue.v1.<userId>`). Files and images are kept in IndexedDB (`open-fieldwork-offline`) under the change's id until they upload. If the browser cannot keep a file or a change, the person is told and nothing is kept.
- **What a kept change carries:**
  - Its own idempotency key. A change sent while online and then kept keeps the key it was sent with.
  - `clientAt` (when it was saved), for timers, notes and checklist answers.
- **Local records:** things created on the device get a local id (`local-<uuid>`): a timer started offline, or a checklist image. A later change that refers to it waits for it, and is then sent with the server's id. The server ids stay known after the queue empties, because an open form may still refer to them.
- **Uploads:** a kept file or image syncs in three steps: it asks for an upload address under its key, sends the file to storage, then completes it.
  - Asking again after an interruption returns the same file, and a finished one is not sent twice.
  - A lost connection is tried again later. An expired address or a storage error is tried up to four times; after that the change fails.
- **Checklist answers:**
  - **Opening:** a checklist opens with the answers last saved on this device if they have not synced yet.
  - **Versions:** a save made on top of another waiting save carries the next version, so both are kept in the checklist's history.
  - **Conflicts:** if someone else saved meanwhile, the save fails ("Checklist changed ..."). The checklist then loads and shows their answers, and says so. **Review my answers** puts the person's own answers back in the form, on top of the latest version, to combine and save; the failed saves leave the queue. If the person was still editing, their form stays as it is, and **Review my answers** lets them save it on top of the latest version. The other person's answers stay in Saved history.
  - **After syncing:** the open checklist reloads the latest saved version, unless it has unsaved edits.
- **Syncing:**
  - Changes sync in order, one at a time.
  - Triggers: on load, when the browser reports `online`, when the worker reports the network back, and every 15 seconds while changes wait or the device is offline (`GET /api/v1/health`).
  - Only one tab of the browser syncs a person's queue at a time (a Web Lock). Other tabs follow the queue through storage events. Idempotency keys keep a second sender harmless where locks are unavailable.
  - Before sending, the app checks that the browser is still signed in as the person who made the changes (`GET /api/v1/auth/me`). Changes are never sent under someone else's sign-in.
  - The page gets a "N changes synced." notice and refreshes.
- **Results:**
  - Synced: the change leaves the queue (and its kept file is deleted).
  - No connection or API unreachable: it stays pending for the next try.
  - Session ended (401), or someone else signed in: all changes stay pending, in order. The banner asks to sign in; they sync after the person signs in again.
  - Refused (any other error): it is marked failed with the server's message, and changes that depend on it fail with it ("Waits for a change that could not sync.").
- **Display:**
  - The banner shows "Offline for N min · M changes waiting to sync", "Syncing M changes…" or "M changes could not sync". The header reads "Offline". When the session has ended it reads "Your session has ended. Sign in to sync M changes kept on this device." and opens the dialog for signing in again, over the page; the changes sync right after.
  - The banner opens the **Sync queue**: each change with "Waiting to sync until online", "Syncing…" or "Could not sync: <reason>", plus Try again (failed) and Discard (with a confirmation).
- **Where waiting changes show:**
  - **Timers:** the timer card applies the person's unsynced starts, switches and stops to the server's timer. A timer started offline runs from its tap time, marked "Waiting to sync".
  - **Notes and files:** they show first on the job, as "You · <date> at <time> · Waiting to sync until online" and "<file> · <size> · Waiting to sync until online".
  - **Checklists:** images show from the device. The checklist says that a save of these answers is on this device, and its row on the job reads "Answers on this device waiting to sync" (or "could not sync").
- **Signing out:** with unsynced changes it asks first ("Signing out discards ..."), then discards them, their files and the kept data. Changes and files of other people who use the same browser stay for their next sign-in.
  - Signing out needs a connection, because the server ends the session. Without one, the dialog says so and nothing is discarded.
  - When the session has already ended, signing out only clears the device.

## Not supported

- Other changes made offline (they still need a connection), including job task checklist items, signatures collected on the job's signature card and expenses.
- Background sync while Open Fieldwork is closed.
- Images from storage (job files, saved checklist images) are not kept for offline viewing: their download addresses are kept, but the files are not.
