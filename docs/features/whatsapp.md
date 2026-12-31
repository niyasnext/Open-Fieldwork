# Manual WhatsApp click-to-chat

Staff can open WhatsApp from Open Fieldwork with a ready-made message for a client, quote, job, visit, assessment or invoice, and send it themselves.

**Rule:** opening WhatsApp is never a sent or delivered status. Open Fieldwork sends nothing and records only that WhatsApp was opened.

## Not supported

Everything automated: the WhatsApp Cloud API, business onboarding, templates, webhooks, delivery tracking, retries, metering and a two-way inbox, as well as automated SMS.

## Route

`POST /whatsapp/messages {kind, id}` (strict). `kind` is `CLIENT`, `QUOTE`, `JOB`, `VISIT`, `ASSESSMENT` or `INVOICE`.

The answer is `{phone, text, url, status: "OPENED"}`:

- `phone`: the client's number in E.164 form;
- `text`: the message;
- `url`: WhatsApp's documented click-to-chat address, `https://wa.me/<digits>?text=<message>`.

The web opens `url` in a new tab, where WhatsApp shows the message to review and send.

## Who may use it

The same people who may see the record:

- **Clients:** office staff and administrators. Without the client list on the menu, only the clients of their assigned work.
- **Quotes and invoices:** viewing quotes or invoices.
- **Jobs:** the job access rule, which covers field users on jobs with their visits.
- **Visits:** viewing jobs; field users and own-schedule users, their assigned visits only.
- **Assessments:** viewing requests; own-schedule users, their assigned assessments only.

A user with "View client name and address only" is refused (403 "View full client and property info permission required"), since a phone number is a contact detail. Another company's record is 404, and no session is 401.

## The number

The client's phone, read as follows:

- `+…` or `00…` is already international. A `(0)` in it, as in `+44 (0)20 …`, is dropped.
- A local number is read with the company's country: a trunk `0` is dropped, and a North American number may already start with its `1`. A longer number that starts with the country code, such as `91 90000 00001` in India, is refused with the advice to store it with its `+`, so the code is never added twice.
- The countries with a known calling code are listed in `callingCodes` (`apps/api/src/communications/whatsapp-policy.ts`). A company in a country not listed keeps numbers with their `+` code.
- The result must be 8 to 15 digits, not starting with 0.

Otherwise the answer is 409 `WHATSAPP_NUMBER`, with an explanation and an example (`+44 7700 900123`) for each case: no number, not a phone number, no country code to read it with, or incomplete. Nothing is recorded when WhatsApp is not opened.

## The message

Short and plain, and the staff member can change it in WhatsApp before sending:

- **Client:** "Hello Alex, this is Example Gardens."
- **Quote:** "… about your quote #12 (Gutters)."
- **Job:** "… about your job #4 (Hedges)."
- **Invoice:** "… about your invoice #7 (Spring clean)."
- **Visit:** "… Your visit for Lawn care is booked for Monday, 5 March 2046 at 10:00 (Europe/London) at 12 Example Road, Exampletown."
- **Assessment:** the same, for the assessment; an anytime appointment names its day.

The greeting uses the client's first name, or their name. For a quote or invoice the client can see in the client hub (a sent quote; an issued, not voided, invoice), the message ends "You can view it in our client hub: <sign-in page>". That page is the company's public [client hub sign-in page](client-hub-sign-in.md), where clients ask for a link by email. No portal token is ever put in a message.

## Record

The audit entry `whatsapp.opened` is written on the record, with `{kind, clientId, phone: "…4567"}`: the last four digits only, never the whole number. The activity feed shows "opened WhatsApp for a client" with the client's name, under Clients. No outbox event, email or text is created.

## Web

A "WhatsApp" button on:

- the client page, beside Email;
- quote, job and invoice pages;
- each dated visit on a job;
- assessment details.

It shows for administrators and office staff (not with name and address only) and, on jobs and visits, for field users. The tab opens first and is then pointed at WhatsApp, so the browser does not block it as a pop-up. The notice says WhatsApp was opened and that Open Fieldwork does not know whether the message was sent. A refusal shows its explanation in a small dialog.

## Tests

- `apps/api/src/communications/whatsapp-policy.test.ts`: numbers, messages, the link and the four-digit hint.
- `apps/web/tests/whatsapp.test.cjs`: who sees the button, and the notice.
- `tests/integration/whatsapp.test.mjs`: a client, quote and invoice hub links, jobs, visits and assessments by role, the explanations, refusals and the feed. It also checks that no outbox event or sent or delivered record is ever created.
- The authorization sweeps cover the route.
