# Job follow-ups

A job follow-up is an email to the client when a job is closed or sent by a person, optionally with one survey question the client answers from 0 to 10. It goes out through the configured mail mode ([mail-delivery.md](mail-delivery.md)).

## Settings (administrators; office users read them)

- `GET /job-follow-up-settings` returns `{auto, survey, question, canManage}`; `PUT` (administrators) takes any of `auto`, `survey` and `question` (one line, 1–200 characters) and records `company.job_follow_ups_updated` with before and after.
- Defaults: automatic follow-ups **off**, the survey **on**, the question "How likely are you to recommend us to a friend or colleague?".
- The message is the `JOB_FOLLOW_UP` email template (client_name, company_name, job_number, job_title; built-in "Thank you from {{company_name}}" / "Hi {{client_name}}, Thank you for choosing {{company_name}} for job #{{job_number}}. We would love to hear how it went."), edited in Email templates ([email-templates.md](email-templates.md)).

## Sending

- **Automatic:** closing a job (`POST /jobs/:id/complete`, the only way a job closes) queues a follow-up when the company turned automatic follow-ups on and someone can receive it. It asks the survey question when the setting says so. Closing a reopened job sends another. Recorded as `job.follow_up_queued` for the person who closed the job, with `automatic: true`.
- **By hand:** `POST /jobs/:id/follow-ups` `{survey, message?, copyToSender?, recipients?, attachmentIds?}` (office users who may view the job and have Client communications) queues one; `message` is the message changed for this email, else the template is filled when it is sent. Recorded as `job.follow_up_queued`.
- **Recipients,** as appointment reminders choose them: the client's own address and the active contacts covering the job's property, each unless they turned "Job follow-ups" off on the client or contact. They are worked out again when the email goes out; if nobody is left the email is not sent (`FOLLOW_UP_NO_RECIPIENT`). Sending by hand with nobody to receive it answers 409 with the reason; no automatic follow-up is queued then.
- **Choosing recipients and a copy:** `copyToSender` sends a blind copy to the person sending it. `recipients` leaves out some recipients or adds other addresses for that follow-up; a follow-up nobody may receive is still refused. See [email-recipients.md](email-recipients.md).
- `GET /jobs/:id/follow-ups` lists the job's follow-ups (newest first, up to 50: when, automatic or who sent it, whether it asked the survey and the answer, and the email's status), who would receive one now, why nobody can, and the survey defaults.

## The survey

- A follow-up that asks the question keeps it as asked. When the email is sent, Open Fieldwork makes a 256-bit random link token, keeps only its SHA-256 hash (renewed if a failed email is retried) and puts `<web>/feedback/<token>` in the email under the question: "Choose a score from 0 to 10: …" (emails are plain text, so the scale is on the page, not in the email).
- `GET /public/job-follow-ups/:token` (no sign-in) shows the company name and the question, or the answer already given. `POST` `{score (0–10), comment? (up to 2,000 characters)}` records the answer once (409 after that) as `job.follow_up_answered` with no actor. A link works for 60 days (410 after) and answers 404 when unknown. Each sender may make 20 answers and 120 lookups in ten minutes.
- The job page shows the last survey answer.
- **Notice of feedback:** an answer queues `job.follow_up_answered` ("Feedback on job #N from <client>: <score>/10", with the comment) to the person chosen for job replies, else the company email when replies go there, else every administrator; follow-up emails carry the Jobs Reply-To (see [email-templates.md](email-templates.md#email-replies-and-notifications)).

## Records and data

- `JobFollowUp` (migration 089): the job, the outbox email, automatic or the sender, whether it asked the survey and the question, the link hash and expiry, and the score, comment and time of the answer. SQL keeps it in its company (job, email and sender), keeps what was sent, lets the link be renewed only until it is answered, keeps an answer as given and never deletes a follow-up. A job with a follow-up cannot be deleted (see [job-statuses.md](job-statuses.md)).
- `Client.jobFollowUpsEnabled` and `ClientContact.jobFollowUpsEnabled` (default on) are set on the client and contact forms ("Allow job follow-ups after the work"). The client import and export carry the setting ([client-import.md](client-import.md)).
- The client's Communication tab and the communications report list the email as "Job follow-up", linked to the job; a copy of the email can be viewed ([sent-emails.md](sent-emails.md)).
- Guard: `tests/migrations/job-follow-ups.mjs`; suite: `tests/integration/job-follow-ups.test.mjs`.

## Report

The report **Job follow-ups** (`GET /reports/job-follow-ups`, office users with Reports) lists the follow-ups that asked the survey question (a job appears only when its follow-up had the survey on), newest first, by when they were queued (company-local dates; This week to a custom range): the client, the job, the question, the score, the feedback, when it was answered, who sent it (or "Automatically, when the job closed") and the email's status. Totals: surveys sent, answered (and the share) and the average score to one decimal. `GET /reports/job-follow-ups/csv` exports every column.

## Attachments

The manual dialog can attach files. It offers the files of the notes the sender sees on the job, its own and those linked to jobs (a client note linked to jobs counts; one linked only to quotes does not), within 10 MB together and at most ten, as quote and invoice emails do. "Select a file" keeps a file from the computer on an internal note of the job ("Files added for the job follow-up email") and ticks it.

- `GET /email-attachments?kind=JOB&id=` (Client communications and a job the person may view) lists them; `pdfBytes` is null, as a follow-up has no PDF.
- `POST /jobs/:id/follow-ups` takes `attachmentIds`; a file not offered for the job is 400. The files become client-facing when queued, are read when the email is sent (a file removed from its note since then is left out), and the message ends "2 files are attached." after the survey link. The activity entry lists them. Automatic follow-ups carry no files.
- Web: Send job follow-up has the Attachments box (no PDF row) between the survey choice and "Send me a copy".
- Tests: `tests/integration/job-follow-up-files.test.mjs`.

## Not supported

- Follow-ups by text message.
- More than one survey question, or another scale.
