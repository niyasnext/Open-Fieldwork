# Expenses, receipts and reimbursements

Staff record job and general expenses with private receipts, mark them reimbursable to an employee, and settle reimbursements together with time in a payroll batch. All routes use `/api/v1`. Code: `apps/api/src/expenses/`; the SQL rules are in migration 007.

## Records and permissions

**Amounts** are signed, nonzero integer cents within ±100,000,000. The whole entered amount counts as cost (`costBasis: 'AS_ENTERED'`), with no assumption about tax. A negative amount is a credit: it reduces cost and cannot be reimbursable. A reimbursement is always the full amount of its expense.

**Who sees and changes what:**

- **Office users** follow the expenses level in [permissions.md](permissions.md): none, their own, or everyone's.
- **Field users, and office users limited to their own expenses,** see the expenses they recorded that are either not reimbursable or reimbursable to themselves. They cannot make an expense reimbursable to someone else. If an expense they recorded becomes reimbursable to someone else, they no longer see it.
- **Field users** record general expenses and expenses on jobs assigned to them. They can still read their own expenses after losing the assignment, but need a current assignment to edit one linked to a job.
- **Administrators** also manage accounting codes, create adjustments and confirm payroll.

A new job link needs an active job; an unpaid expense keeps its link when the job closes. Recording an expense never reopens a job or reactivates a client.

```ts
type Person = { id: string; name: string; active: boolean };
type Expense = {
  id: string;
  version: number;
  name: string | null;
  description: string;
  amountCents: number;
  expenseDate: string;
  incurredAt: string;
  costBasis: 'AS_ENTERED' | 'UNKNOWN';
  source: 'MANUAL' | 'LEGACY' | 'ADJUSTMENT';
  jobId: string | null;
  job: { id: string; number: number; title: string; clientName: string } | null;
  createdById: string | null;
  createdBy: Person | null;
  reimbursableToId: string | null;
  reimbursableTo: Person | null;
  reimbursementStatus: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
  accountingCodeId: string | null;
  accountingCodeLabel: string | null;
  paidAt: string | null;
  paidById: string | null;
  payrollBatchId: string | null;
  originalExpenseId: string | null;
  adjustmentReason: string | null;
  deletedAt: string | null;
  deletedById: string | null;
  createdAt: string;
  updatedAt: string;
  receiptCount: number;
  permissions: { canEdit: boolean; canDelete: boolean; canAdjust: boolean; canManageReceipts: boolean };
};
type ExpenseInput = {
  name: string;
  description?: string;
  amountCents: number;
  expenseDate: string;
  jobId?: string | null;
  accountingCodeId?: string | null;
  reimbursableToId?: string | null;
  idempotencyKey: string;
};
type Code = { id: string; label: string; active: boolean; version: number; createdAt: string; updatedAt: string };
type Totals = {
  count: number;
  amountCents: number;
  jobExpenseCents: number;
  generalExpenseCents: number;
  pendingReimbursementCents: number;
  paidReimbursementCents: number;
};
type Page = { items: Expense[]; total: number; limit: number; offset: number; hasMore: boolean; totals: Totals };
```

- `name` is 1–200 characters, `description` at most 5000, a reason 1–1000 and an idempotency key 8–150.
- `expenseDate` is a real date (`YYYY-MM-DD`, 1900–2200), independent of timestamps. `incurredAt` is set to company-local midnight of the first `expenseDate` and does not change when the date is corrected.
- `name` can be null (see [the `incurredAt` body](#the-incurredat-body)). Setting a name later does not change the description.

## Routes

| Route                            | Input / result                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /expenses`                  | `Page` of the expenses the caller may see. Filters are below.                                                                                                                                                                                                                                                                                                                                                          |
| `POST /expenses`                 | `ExpenseInput` → Expense. The same key, body and user return the first result; the same key with another body is 409.                                                                                                                                                                                                                                                                                                  |
| `GET /expenses/:id`              | Expense plus `receipts:Receipt[]`, `adjustments:Expense[]` (each only if the caller may see it). Deleted expenses stay readable.                                                                                                                                                                                                                                                                                       |
| `PATCH /expenses/:id`            | `{version,name?,description?,amountCents?,expenseDate?,jobId?,accountingCodeId?,reimbursableToId?}` → Expense. Explicit null clears nullable links; omitted values stay unchanged. A paid or deleted expense, or a stale version, is 409.                                                                                                                                                                              |
| `DELETE /expenses/:id`           | `{version,reason}` → Expense. Unpaid expenses only. The row is kept and marked deleted.                                                                                                                                                                                                                                                                                                                                |
| `POST /expenses/:id/adjustments` | Administrators, for a paid expense only. `ExpenseInput & {adjustmentReason:string}` → a new Expense linked to the original, which does not change. The job, code and recipient are not copied from it.                                                                                                                                                                                                                 |
| `GET /expenses/:id/history`      | `{items:[{id,action,createdAt,actor:{id,name}\|null,before:ExpenseSnapshot\|null,after:ExpenseSnapshot\|null,reason:string\|null,receipt?:{id,fileName,sha256:string\|null}}]}`, for anyone who may see the expense. Snapshots hold expense fields and no wages; receipt details hold no storage key or URL.                                                                                                           |
| `GET /expense-options`           | Optional `q` and selected `jobId`; `{jobs:[{id,number,title,clientName,status}],jobsHasMore:boolean,users:Person[],codes:Code[],canManageCodes:boolean,canConfirmPayroll:boolean}`. The job search returns at most 50 active jobs the caller may use; `jobId` also returns a linked job that has closed. Field users get only their assigned jobs. Users limited to their own expenses get only themselves in `users`. |
| `GET /expense-codes`             | `Code[]`; active by default, `includeInactive=true` adds archived ones.                                                                                                                                                                                                                                                                                                                                                |
| `POST /expense-codes`            | Administrators. `{label}` → Code. The label is unique ignoring case, at most 100 characters.                                                                                                                                                                                                                                                                                                                           |
| `PATCH /expense-codes/:id`       | Administrators. `{version,label?,active?}` → Code. Codes are archived, not deleted. Renaming a code does not change `accountingCodeLabel` on expenses that already use it.                                                                                                                                                                                                                                             |
| `GET /expense-reports`           | The same `Page` and filters; `from` and `to` are required.                                                                                                                                                                                                                                                                                                                                                             |
| `GET /expense-reports/csv`       | The same filters, without paging: all matching rows up to 10,000; more is 409. Includes IDs, and cells that could start a formula are escaped, negative amounts too (the other reports leave plain numbers as they are). Downloaded directly, not emailed.                                                                                                                                                             |
| `GET /payroll-batches`           | Administrators. `{items:PayrollBatch[],total,limit,offset,hasMore}` with optional `userId`, `limit` (default 50, at most 100) and `offset`.                                                                                                                                                                                                                                                                            |
| `GET /payroll-batches/:id`       | Administrators. One `PayrollBatch`, which never changes.                                                                                                                                                                                                                                                                                                                                                               |

**Filters** for the list, report and CSV:

- `q` searches the name, description, accounting code, job title and client.
- `from` and `to`: inclusive dates, both or neither on the list, at most 366 days.
- `createdById`, `reimbursableToId`, `jobId` and `accountingCodeId`.
- `status=NOT_REQUIRED|PENDING|PAID`, `scope=ALL|JOB|GENERAL` and `deleted=exclude|include|only` (`exclude` by default).
- `sort=DATE_DESC|DATE_ASC|AMOUNT_DESC|NAME_ASC`, `limit` (default 50, at most 100) and `offset` (default 0, at most 1,000,000).

Totals cover every matching expense that is not deleted, whatever the page; with `deleted=only` they are zero. Filters never show a user more than their own access allows. `amountCents` is signed, and paid reimbursements are not counted as cost a second time.

In the history, a receipt's `sha256` comes from the audit entry, not from the receipt as it is now. An upload request therefore shows `sha256: null`, and the entry for the completed upload shows the fingerprint recorded then.

### The `incurredAt` body

`POST /expenses` also accepts `{jobId, description, amountCents, incurredAt, idempotencyKey?}`. It keeps the timestamp and description, sets `name: null`, and takes the company-local date as `expenseDate`. Without a key, each request creates a new expense, so send a key when a request may be retried. The standard body always needs a key.

`source: 'LEGACY'` and `costBasis: 'UNKNOWN'` mark rows converted by migration 007. The API never creates them.

## Private receipts

```ts
type Receipt = {
  id: string;
  expenseId: string;
  fileName: string;
  contentType: 'image/png' | 'image/jpeg' | 'application/pdf';
  size: number;
  status: 'PENDING' | 'READY';
  createdAt: string;
  completedAt: string | null;
  deletedAt: string | null;
};
```

| Route                                 | Input / result                                                                                                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /expenses/:id/receipts`         | `{version,fileName,contentType,size}` → `{id,uploadUrl,expiresInSeconds:300,expenseVersion}`. At most 10 receipts per expense, not counting deleted ones, each at most 20 MiB. Raises the expense version.                                                   |
| `POST /expense-receipts/:id/complete` | `{}` → `{id,status:'READY',expenseVersion}`. Checks the stored bytes, keeps a private copy that cannot change, and raises the expense version once. Repeating it on a completed receipt changes nothing. Completing one on a paid or deleted expense is 409. |
| `GET /expense-receipts/:id/download`  | `{url,expiresInSeconds:60}`; the stored file, always sent as a download.                                                                                                                                                                                     |
| `DELETE /expense-receipts/:id`        | `{version,reason}` → `{id,deletedAt,expenseVersion}`; only while the expense is unpaid and not deleted. The file and its history are kept.                                                                                                                   |

A receipt belongs to one expense and is uploaded to it; files from jobs, checklists or web addresses cannot be attached. Images are decoded to check that they are real PNG or JPEG files. PDFs are parsed in a worker with fixed limits, and encrypted files, active actions and embedded files are refused. This is not a virus scan. A paid expense and its receipts cannot be changed; record a correction as an adjustment.

With `UPLOAD_CLEANUP=on`, a receipt upload left unfinished for the TTL (a week by default) is removed with its bytes, and a completed receipt does not keep its raw upload ([upload cleanup](upload-cleanup.md)).

**Accepted PDFs.** Streams must state their length directly and be raw, `FlateDecode` or `DCTDecode`. Filter chains, interactive forms, external streams and ambiguous duplicate keys are refused. Limits:

- 200 pages, 10,000 objects, 100,000 visited nodes and a nesting depth of 64;
- 16 MiB per raw or inflated stream and 64 MiB of stream data in all; JPEG data counts at its compressed size;
- 25 million image pixels in all;
- two workers, 16 queued requests, a 10-second deadline and 192 MiB of worker memory.

The checks do not guarantee that a PDF displays correctly.

## Payroll batches

`POST /timesheets/confirm-payroll` (administrators) accepts:

```ts
{userIds:string[];throughDate:string;idempotencyKey:string;includeTime?:boolean;
 expenses?:{id:string;version:number}[]}
```

- **Time:** `includeTime` is true by default. `false` confirms no time at all. The cutoff date (`throughDate`) applies to time only.
- **Expenses:** `expenses` is empty by default and takes at most 500 distinct expenses. Each must be positive, not deleted, pending, at the given version, and reimbursable to one of `userIds`. The employee may be inactive, and the expense may have any date.
- **All or nothing:** approving and paying time, paying expenses and creating the batch happen in one serializable transaction. A stale or already paid selection is 409, and nothing is paid.
- **No money moves:** confirming records a payment made elsewhere.

The response is `{updatedCount,throughDate,userIds,batchId,includeTime,paidExpenseCount,paidExpenseCents,timeEntryIds,expenseIds,timeCostCents,payableSeconds,confirmedAt}`. The same key with the same request returns this result again and changes nothing. `updatedCount` counts time entries only. `timeCostCents` uses the hourly cost stored on each entry; it is not a net wage.

`PayrollBatch` contains `{id,createdAt,actor:{id,name},throughDate,cutoffAt,includeTime,userIds,timeCostCents,payableSeconds,expenseCents,timeEntries:[{id,userId,version,durationSeconds,payable,hourlyCostCents,costCents}],expenses:[{id,userId,version,amountCents}],idempotencyKey}`. A batch cannot be undone. `POST /timesheets/approve` covers time only.

`GET /reports` counts only job-linked expenses in its job costs and `totals.expenseCents`, and reports unlinked ones separately in `totals.generalExpenseCents`. Deleted expenses are left out of reports and job pages.

## Not supported

Partial reimbursement, tax on expenses, reading amounts from a receipt, supplier bills and accounts payable, and sending payroll to another system.
