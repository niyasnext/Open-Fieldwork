# Payment terms

Payment terms set an invoice's due date when it is sent. Companies choose default terms for residential and commercial clients, can define their own terms, and can override the term per client.

## Terms

| Term                                  | Due day (company-local)                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------- |
| Due upon receipt                      | the day the invoice is sent                                                        |
| Net 7, Net 15, Net 30, Net 45, Net 60 | that many days after it                                                            |
| End of the month                      | the last day of that month                                                         |
| End of next month                     | the last day of the next month                                                     |
| The company's own terms               | a name (1-60 characters, unique ignoring case, not a built-in name) and 0-365 days |

The built-in terms cannot be changed or removed. Term keys are `DUE_ON_RECEIPT`, `NET_7`...`NET_60`, `END_OF_MONTH`, `END_OF_NEXT_MONTH` or `custom:<id>`.

## Data

- **`InvoicingSettings`:** `residentialTermKey` (default `DUE_ON_RECEIPT`) and `commercialTermKey` (default `NET_30`).
- **`PaymentTerm`:** the company's own terms. A unique index on the company and the lower-cased name prevents repeats.
- **`Client.paymentTermKey`:** the client's own term; null follows the default for its kind. A client is commercial when its company name is the primary name.
- **`Invoice.paymentTermName`:** the name of the term that set the due date.
- **Constraints:** check constraints keep keys and names well formed.

## Due dates

When an invoice is sent (`POST /invoices/:id/issue`, batch delivery) or marked as sent without a due date, it is given one:

- the day from the client's term, counted from the company-local sending day;
- stored at local noon, as a due date chosen in the app is;
- with the term's name kept on the invoice.

A due date set on the draft is kept, and no term name is recorded. Clearing it while the invoice is a draft (an empty **Due date** in the editor, or `dueAt: null` in `PATCH /invoices/:id`) removes it, so the term applies again; an update without `dueAt` keeps it. Overdue status, projected income, reminders and statements read the due date.

**Reminders:** because every newly sent invoice has a due date, invoice payment reminders ([reminders.md](reminders.md)) apply to all of them.

## Routes

- **`GET /payment-terms`** (office users and administrators): `{ terms, residentialTermKey, commercialTermKey }`. Field users get 403.
- **`PUT /payment-terms/defaults {residentialTermKey, commercialTermKey}`** (administrators): an unknown key, or another company's term, is 400.
- **`POST /payment-terms {name, days}`** (administrators): a repeated or built-in name is 409.
- **`DELETE /payment-terms/:id`** (administrators): 409 while the term is a default or a client's term; 404 for another company's term.
- **Clients:** `POST`/`PATCH /clients` take `paymentTermKey` (null clears it), which must be a term of the company.
- **Audit:** `payment_terms.defaults_updated`, `payment_term.created`, `payment_term.deleted`.

## Web

- **Settings, Payment terms** (administrators): **Default residential term** and **Default commercial term**, saved on change ("Default payment terms saved."). Below them, a Term name / Number of days table marks the defaults and gives the company's own terms a remove button ("Remove Net 10?" ... "Invoices already sent keep their due dates and term names.").
- **Add term:** asks for a name and the number of days ("Enter a whole number of days from 0 to 365.").
- **Client form:** **Payment terms** ("Company default: Residential (Due upon receipt)" or a term; "Sets the due date when an invoice is sent without one.").
- **Client profile:** Contact information shows "Payment terms" (for example "Residential default (Due upon receipt)").
- **Invoice page:** "Payment due" adds the term name, as in "Oct 28, 2026 · Net 10".

## Not supported

- A term chosen on the invoice itself.
- Terms in the client import and export.
- Terms on quotes.

A client merge keeps the primary client's term ([client-merge.md](client-merge.md)).
