'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileDown, History, Plus, Receipt, Settings2, Wallet } from 'lucide-react';
import { companyDateKey, money } from '@/lib/api';
import { useCreateForm, useDebouncedValue, useResource } from '@/lib/hooks';
import { dateLabel, shiftDate } from '@/lib/time-presentation';
import type { ExpenseOptions, ExpensePage, ExpenseRecord } from '@/lib/expense-types';
import { Button, Empty, ErrorMessage, Field, Loading, SearchField, Select } from '../ui';
import type { PageProps } from '../workspace';
import { can, ownExpensesOnly } from '@/lib/permissions';
import { ChecklistFileDownload } from '../checklists/file-download';
import { ExpenseEditor } from './expense-editor';
import { ExpenseStatus, CostBasis } from './expense-status';
import { ExpenseDetail } from './expense-detail';
import { ExpenseCodesDialog } from './expense-codes';
import { PayrollDialog } from './payroll-dialog';
import { PayrollHistoryDialog } from './payroll-history';

export function Expenses(props: PageProps & { id?: string }) {
  // An office user without expenses is told why instead of seeing a page whose every request fails.
  if (props.user.role === 'OFFICE' && !can(props.user, { expenses: 'OWN' }))
    return (
      <section className="card">
        <Empty
          title="Expenses are not part of your permissions"
          text="An administrator can turn on expenses for you in Team."
        />
      </section>
    );
  return props.id ? <ExpenseDetail key={props.id} {...props} id={props.id} /> : <ExpenseDirectory {...props} />;
}

function ExpenseDirectory({ refresh, notify, user }: PageProps) {
  const today = companyDateKey(new Date());
  const [search, setSearch] = useState(''),
    [status, setStatus] = useState(''),
    [scope, setScope] = useState('ALL');
  const [creatorId, setCreatorId] = useState(''),
    [jobId, setJobId] = useState(''),
    [codeId, setCodeId] = useState('');
  const [deleted, setDeleted] = useState('exclude'),
    [sort, setSort] = useState('DATE_DESC'),
    [offset, setOffset] = useState(0);
  const [from, setFrom] = useState(shiftDate(today, -30)),
    [to, setTo] = useState(today);
  const [range, setRange] = useState({ from: shiftDate(today, -30), to: today }),
    [rangeError, setRangeError] = useState('');
  const [dialog, setDialog] = useState<'codes' | 'payroll' | 'history' | null>(null);
  const [create, setCreate] = useCreateForm();
  const debounced = useDebouncedValue(search),
    router = useRouter();
  const options = useResource<ExpenseOptions>('expense-options', refresh);
  const query = new URLSearchParams({
    scope,
    deleted,
    sort,
    ...(debounced ? { q: debounced } : {}),
    ...(status ? { status } : {}),
    ...(creatorId ? { createdById: creatorId } : {}),
    ...(jobId ? { jobId } : {}),
    ...(codeId ? { accountingCodeId: codeId } : {}),
    ...(range.from && range.to ? range : {}),
  });
  const resource = useResource<ExpensePage>(`expenses?${query}&limit=25&offset=${offset}`, refresh);
  useEffect(() => {
    if (resource.data && offset >= resource.data.total && offset > 0)
      setOffset(Math.floor(Math.max(0, resource.data.total - 1) / 25) * 25);
  }, [resource.data, offset]);
  const page = resource.data;
  function filter(setter: (value: string) => void, next: string) {
    setter(next);
    setOffset(0);
  }
  return (
    <div className="expense-workspace">
      <div className="expense-toolbar">
        <div className="expense-heading-note">
          <Receipt size={19} />
          <span>
            {ownExpensesOnly(user)
              ? 'Your submitted costs and reimbursement claims.'
              : 'Company costs, credits and team reimbursements.'}
          </span>
        </div>
        <div className="action-group">
          {user.role === 'ADMIN' && (
            <>
              <Button variant="secondary" onClick={() => setDialog('codes')}>
                <Settings2 size={15} />
                Accounting codes
              </Button>
              <Button variant="secondary" onClick={() => setDialog('history')}>
                <History size={15} />
                Payment history
              </Button>
              <Button variant="secondary" onClick={() => setDialog('payroll')}>
                <Wallet size={15} />
                Confirm reimbursements
              </Button>
            </>
          )}
          <Button onClick={() => setCreate(true)}>
            <Plus size={16} />
            Add expense
          </Button>
        </div>
      </div>
      {page && (
        <div className={`expense-summary-grid ${resource.loading ? 'updating' : ''}`} aria-busy={resource.loading}>
          {[
            {
              label: 'Recorded cost',
              amount: page.totals.amountCents,
              detail: `${page.totals.count} ${page.totals.count === 1 ? 'record' : 'records'} · credits included`,
            },
            {
              label: 'General costs',
              amount: page.totals.generalExpenseCents,
              detail: `Job-linked costs: ${money(page.totals.jobExpenseCents)}`,
            },
            {
              label: 'Pending reimbursement',
              amount: page.totals.pendingReimbursementCents,
              detail: 'Positive claims awaiting payment recording',
            },
            {
              label: 'Reimbursed',
              amount: page.totals.paidReimbursementCents,
              detail: 'Already part of recorded cost',
            },
          ].map((metric) => (
            <div className="metric-card" key={metric.label}>
              <div className="metric-top">
                <span>{metric.label}</span>
              </div>
              <strong>{money(metric.amount)}</strong>
              <div className="metric-bottom">
                <small>{metric.detail}</small>
              </div>
            </div>
          ))}
        </div>
      )}
      <section className="card table-card expense-directory">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <h2>
              Expenses <span className="count">{page?.total ?? '—'}</span>
            </h2>
            <SearchField
              value={search}
              onChange={(value) => filter(setSearch, value)}
              placeholder="Search expense, details, code or client…"
            />
          </div>
          {range.from && range.to ? (
            <ChecklistFileDownload
              path={`expense-reports/csv?${query}`}
              fileName="open-fieldwork-expenses.csv"
              label="Export CSV"
              type="text/csv"
              disabled={resource.loading || !!resource.error}
            />
          ) : (
            <span className="expense-help">
              <FileDown size={14} />
              Choose dates to export.
            </span>
          )}
        </div>
        <div className="expense-filters">
          <form
            className="expense-date-filter"
            onSubmit={(event) => {
              event.preventDefault();
              if (!!from !== !!to) {
                setRangeError('Choose both dates, or clear both for all dates.');
                return;
              }
              if (from && to < from) {
                setRangeError('The through date must be on or after the from date.');
                return;
              }
              setRangeError('');
              setRange({ from, to });
              setOffset(0);
            }}
          >
            <Field label="From">
              <input
                type="date"
                min="1900-01-01"
                max="2200-12-31"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
              />
            </Field>
            <Field label="Through">
              <input
                type="date"
                min="1900-01-01"
                max="2200-12-31"
                value={to}
                onChange={(event) => setTo(event.target.value)}
              />
            </Field>
            <Button variant="secondary" type="submit">
              Apply dates
            </Button>
          </form>
          <div className="expense-filter-selects">
            <Select
              aria-label="Expense reimbursement status"
              value={status}
              onChange={(event) => filter(setStatus, event.target.value)}
            >
              <option value="">All reimbursement states</option>
              <option value="PENDING">Awaiting reimbursement</option>
              <option value="PAID">Reimbursed</option>
              <option value="NOT_REQUIRED">No reimbursement</option>
            </Select>
            <Select
              aria-label="Expense scope"
              value={scope}
              onChange={(event) => {
                filter(setScope, event.target.value);
                if (event.target.value === 'GENERAL') setJobId('');
              }}
            >
              <option value="ALL">General and job expenses</option>
              <option value="GENERAL">General expenses</option>
              <option value="JOB">Job expenses</option>
            </Select>
            <Select
              aria-label="Filter expense job"
              value={jobId}
              disabled={scope === 'GENERAL'}
              onChange={(event) => filter(setJobId, event.target.value)}
            >
              <option value="">All jobs</option>
              {options.data?.jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  #{job.number} · {job.title}
                </option>
              ))}
            </Select>
            {user.role !== 'FIELD' && (
              <Select
                aria-label="Expense creator"
                value={creatorId}
                onChange={(event) => filter(setCreatorId, event.target.value)}
              >
                <option value="">All creators</option>
                {options.data?.users.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </Select>
            )}
            <Select
              aria-label="Expense accounting code"
              value={codeId}
              onChange={(event) => filter(setCodeId, event.target.value)}
            >
              <option value="">All accounting codes</option>
              {options.data?.codes.map((code) => (
                <option key={code.id} value={code.id}>
                  {code.label}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Expense record visibility"
              value={deleted}
              onChange={(event) => filter(setDeleted, event.target.value)}
            >
              <option value="exclude">Current records</option>
              <option value="include">Include deleted</option>
              <option value="only">Deleted records only</option>
            </Select>
            <Select aria-label="Sort expenses" value={sort} onChange={(event) => filter(setSort, event.target.value)}>
              <option value="DATE_DESC">Newest expense date</option>
              <option value="DATE_ASC">Oldest expense date</option>
              <option value="AMOUNT_DESC">Highest amount</option>
              <option value="NAME_ASC">Name A–Z</option>
            </Select>
          </div>
          <p className="expense-help">
            Totals cover all matching expenses, without deleted ones. The through date is included. CSV exports support
            up to 366 days and 10,000 rows. The job chooser lists up to 50 active jobs; search by job or client name
            above for historical work.
          </p>
          {rangeError && <ErrorMessage message={rangeError} />}
          {options.error && <ErrorMessage message={`Filter choices: ${options.error}`} retry={options.reload} />}
        </div>
        {resource.loading ? (
          <Loading />
        ) : resource.error ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : !page?.items.length ? (
          <Empty title="No expenses match these filters" text="Adjust the dates or filters, or record a new expense." />
        ) : (
          <ExpenseTable expenses={page.items} />
        )}
        <div className="table-footer expense-pagination">
          <span>
            {page?.total ? `${offset + 1}–${offset + page.items.length} of ${page.total} expenses` : '0 expenses'}
            {resource.loading && ' · Updating…'}
          </span>
          <div>
            <Button
              variant="ghost"
              disabled={!offset || resource.loading}
              onClick={() => setOffset((current) => Math.max(0, current - 25))}
            >
              <ChevronLeft size={14} />
              Previous
            </Button>
            <Button
              variant="ghost"
              disabled={!page?.hasMore || resource.loading}
              onClick={() => setOffset((current) => current + 25)}
            >
              Next
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      </section>
      {create && (
        <ExpenseEditor
          user={user}
          onClose={() => setCreate(false)}
          onSaved={(expense) => {
            setCreate(false);
            notify('Expense recorded.');
            router.push(`/expenses/${expense.id}`);
          }}
        />
      )}
      {dialog === 'codes' && <ExpenseCodesDialog onClose={() => setDialog(null)} onChanged={notify} />}
      {dialog === 'payroll' && (
        <PayrollDialog
          users={options.data?.users || []}
          initialIncludeTime={false}
          throughDate={today}
          onClose={() => setDialog(null)}
          onSaved={(message) => {
            setDialog(null);
            notify(message);
          }}
        />
      )}
      {dialog === 'history' && (
        <PayrollHistoryDialog users={options.data?.users || []} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

export function ExpenseTable({ expenses }: { expenses: ExpenseRecord[] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Expense</th>
            <th scope="col">Date / creator</th>
            <th scope="col">Job / accounting code</th>
            <th scope="col">Reimbursement</th>
            <th scope="col" className="numeric">
              Recorded cost
            </th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          {expenses.map((expense) => (
            <tr key={expense.id}>
              <td>
                <Link className="record-link" href={`/expenses/${expense.id}`}>
                  <strong>{expense.name || expense.description || 'Historical expense'}</strong>
                  <small>
                    {expense.name ? expense.description : 'Original description retained'}
                    {expense.originalExpenseId && ' · Linked adjustment'}
                  </small>
                </Link>
              </td>
              <td>
                {dateLabel(expense.expenseDate, { year: 'numeric' })}
                <small className="cell-note">{expense.createdBy?.name || 'Historical creator unknown'}</small>
              </td>
              <td>
                <span>{expense.job ? `#${expense.job.number} · ${expense.job.title}` : 'General company expense'}</span>
                <small className="cell-note">{expense.accountingCodeLabel || 'No accounting code'}</small>
              </td>
              <td>
                <ExpenseStatus expense={expense} />
                {expense.reimbursableTo && <small className="cell-note">{expense.reimbursableTo.name}</small>}
              </td>
              <td className={`numeric strong ${expense.amountCents < 0 ? 'negative' : ''}`}>
                {money(expense.amountCents)}
                <small className="cell-note">
                  <CostBasis basis={expense.costBasis} />
                </small>
              </td>
              <td>
                <Link
                  className="icon-link"
                  href={`/expenses/${expense.id}`}
                  aria-label={`Open ${expense.name || 'expense'}`}
                >
                  <ChevronRight size={17} />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
