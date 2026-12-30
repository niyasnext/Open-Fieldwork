'use client';

import { useRef, useState } from 'react';
import { History, RefreshCw } from 'lucide-react';
import { companyDateKey, getTimeZone, money, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { payrollSelection, selectedExpense } from '@/lib/expense-presentation';
import { dateLabel } from '@/lib/time-presentation';
import type { ExpenseOptions, ExpensePage, ExpensePerson, PayrollResult, SelectedExpense } from '@/lib/expense-types';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, Select, value } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';
import { PayrollHistoryDialog } from './payroll-history';

export function PayrollDialog({
  users,
  selectedUserId = '',
  throughDate,
  initialIncludeTime = true,
  initialExpenses = [],
  onClose,
  onSaved,
}: {
  users: ExpensePerson[];
  selectedUserId?: string;
  throughDate: string;
  initialIncludeTime?: boolean;
  initialExpenses?: SelectedExpense[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [selectedUsers, setSelectedUsers] = useState<string[]>(() => [
    ...new Set([...(selectedUserId ? [selectedUserId] : []), ...initialExpenses.map((expense) => expense.userId)]),
  ]);
  const [expenses, setExpenses] = useState<SelectedExpense[]>(initialExpenses);
  const [includeTime, setIncludeTime] = useState(initialIncludeTime),
    [recipient, setRecipient] = useState(selectedUserId || initialExpenses[0]?.userId || '');
  const [offset, setOffset] = useState(0),
    [history, setHistory] = useState(false);
  const submitting = useRef(false),
    keyFor = useRequestKey();
  const options = useResource<ExpenseOptions>('expense-options');
  const people = [
    ...new Map(
      [
        ...initialExpenses.map((expense) => ({ id: expense.userId, name: expense.userName, active: false })),
        ...users,
        ...(options.data?.users || []),
      ].map((person) => [person.id, person]),
    ).values(),
  ];
  const visibleRecipient = selectedUsers.includes(recipient) ? recipient : selectedUsers[0] || '';
  const pending = useResource<ExpensePage>(
    visibleRecipient
      ? `expenses?status=PENDING&reimbursableToId=${encodeURIComponent(visibleRecipient)}&limit=25&offset=${offset}&sort=DATE_ASC`
      : null,
  );
  const selectionTotal = expenses.reduce((total, expense) => total + expense.amountCents, 0);
  const close = () => {
    if (!submitting.current) onClose();
  };
  function changeUser(id: string, checked: boolean) {
    setSelectedUsers((current) => (checked ? [...current, id] : current.filter((value) => value !== id)));
    if (!checked) setExpenses((current) => current.filter((expense) => expense.userId !== id));
    setOffset(0);
  }
  return (
    <Modal
      title="Confirm external payment"
      subtitle="Record payroll or reimbursements already paid outside Open Fieldwork. No funds are transferred."
      onClose={close}
      wide
    >
      <Form
        onCancel={close}
        submitLabel="Record payment"
        onSubmit={async (data) => {
          const body = payrollSelection(selectedUsers, expenses, includeTime, value(data, 'throughDate'));
          submitting.current = true;
          try {
            const result = await save<PayrollResult>('timesheets/confirm-payroll', {
              ...body,
              idempotencyKey: keyFor(body),
            });
            onSaved(
              `${result.updatedCount} time ${result.updatedCount === 1 ? 'entry' : 'entries'} and ${result.paidExpenseCount} ${result.paidExpenseCount === 1 ? 'expense' : 'expenses'} (${money(result.paidExpenseCents)}) marked paid. No money was transferred.`,
            );
          } catch (error) {
            void pending.reload();
            throw error;
          } finally {
            submitting.current = false;
          }
        }}
      >
        <div className="time-review-people expense-payment-people">
          <div>
            <strong>Payment recipients</strong>
            <Button type="button" variant="ghost" onClick={() => setHistory(true)}>
              <History size={14} />
              Payment history
            </Button>
          </div>
          {!people.length && options.loading ? (
            <Loading />
          ) : (
            people.map((person) => (
              <label key={person.id}>
                <input
                  type="checkbox"
                  checked={selectedUsers.includes(person.id)}
                  onChange={(event) => changeUser(person.id, event.target.checked)}
                />
                <span>
                  {person.name}
                  {!person.active ? ' · Inactive' : ''}
                </span>
              </label>
            ))
          )}
        </div>
        {options.error && (
          <ErrorMessage message={`Employee choices could not refresh: ${options.error}`} retry={options.reload} />
        )}
        <p className="expense-help">
          Removing a recipient also clears their selected expenses. Historical claims can be paid to inactive
          recipients.
        </p>
        <div className="expense-include-time">
          <label className="inline-checkbox">
            <input type="checkbox" checked={includeTime} onChange={(event) => setIncludeTime(event.target.checked)} />
            <strong>Include time entries</strong>
          </label>
          <p>
            {includeTime
              ? 'Eligible stopped entries through the cutoff will be approved and marked paid for every selected employee.'
              : 'Expenses only. No time entries will be approved or marked paid.'}
          </p>
        </div>
        <Field
          label="Time cutoff date"
          required={includeTime}
          hint={
            includeTime
              ? `Includes eligible time ending through this date in ${getTimeZone()}, including earlier weeks. Running and deleted entries are excluded.`
              : 'Not applied to expenses. The date is retained on the confirmation record only.'
          }
        >
          <input
            name="throughDate"
            type="date"
            required
            readOnly={!includeTime}
            defaultValue={throughDate || companyDateKey(new Date())}
          />
        </Field>
        <section className="expense-payment-selection" aria-label="Select pending reimbursements">
          <div className="expense-selection-heading">
            <div>
              <h3>Pending expense reimbursements</h3>
              <p>Select individual claims. Expense dates are independent of the time cutoff.</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              disabled={!visibleRecipient || pending.loading}
              onClick={() => void pending.reload()}
            >
              <RefreshCw size={14} />
              Refresh
            </Button>
          </div>
          <Field label="Show claims for">
            <Select
              value={visibleRecipient}
              disabled={!selectedUsers.length}
              onChange={(event) => {
                setRecipient(event.target.value);
                setOffset(0);
              }}
            >
              <option value="" disabled>
                Select a recipient above
              </option>
              {people
                .filter((person) => selectedUsers.includes(person.id))
                .map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
            </Select>
          </Field>
          {!visibleRecipient ? (
            <Empty
              title="Choose a recipient"
              text="Select one or more employees above to review their pending claims."
            />
          ) : pending.loading ? (
            <Loading />
          ) : pending.error ? (
            <ErrorMessage message={pending.error} retry={pending.reload} />
          ) : !pending.data?.items.length ? (
            <Empty
              title="No pending claims for this recipient"
              text="Time can still be confirmed if you choose to include it."
            />
          ) : (
            <div className="table-scroll expense-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Select</th>
                    <th scope="col">Expense / business date</th>
                    <th scope="col">Job</th>
                    <th scope="col" className="numeric">
                      Reimbursement
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pending.data.items.map((expense) => {
                    const selection = expenses.find((item) => item.id === expense.id),
                      changed = !!selection && selection.version !== expense.version;
                    return (
                      <tr key={expense.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Reimburse ${expense.name || expense.description}`}
                            checked={!!selection}
                            onChange={(event) =>
                              setExpenses((current) =>
                                event.target.checked
                                  ? [...current, selectedExpense(expense)]
                                  : current.filter((item) => item.id !== expense.id),
                              )
                            }
                          />
                        </td>
                        <td>
                          <strong>{expense.name || expense.description || 'Expense'}</strong>
                          <small className="cell-note">
                            {dateLabel(expense.expenseDate, { year: 'numeric' })} · Revision {expense.version}
                          </small>
                          {changed && (
                            <small className="expense-stale">
                              Changed since selection. Uncheck and review before selecting again.
                            </small>
                          )}
                        </td>
                        <td>{expense.job ? `#${expense.job.number} · ${expense.job.title}` : 'General expense'}</td>
                        <td className="numeric">{money(expense.amountCents)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!!visibleRecipient && (
            <div className="expense-pagination">
              <span>{pending.data?.total || 0} pending claims</span>
              <div>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!offset || pending.loading}
                  onClick={() => setOffset((current) => Math.max(0, current - 25))}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={!pending.data?.hasMore || pending.loading}
                  onClick={() => setOffset((current) => current + 25)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </section>
        <div className="expense-selected-summary">
          <div>
            <strong>
              {expenses.length} selected {expenses.length === 1 ? 'expense' : 'expenses'} · {money(selectionTotal)}
            </strong>
            <span>
              {includeTime ? 'Plus eligible time for the selected employees' : 'Expenses only · time excluded'}
            </span>
          </div>
          {!!expenses.length && (
            <Button type="button" variant="ghost" onClick={() => setExpenses([])}>
              Clear expenses
            </Button>
          )}
        </div>
        {!!expenses.length && (
          <ul className="expense-selected-list">
            {expenses.map((expense) => (
              <li key={expense.id}>
                <div>
                  <strong>{expense.name}</strong>
                  <small>
                    {expense.userName} · {money(expense.amountCents)} · Reviewed revision {expense.version}
                  </small>
                </div>
                <button
                  type="button"
                  className="text-link"
                  aria-label={`Deselect ${expense.name}`}
                  onClick={() => setExpenses((current) => current.filter((item) => item.id !== expense.id))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="expense-notice warning">
          Only the selected expense revisions are included. If a claim changes or is paid elsewhere in Open Fieldwork,
          confirmation fails without a partial update. Review and reselect changed claims. This records an external
          payment and does not calculate net wages.
        </p>
        <label className="inline-checkbox">
          <input type="checkbox" required />I confirm the selected expenses{includeTime ? ' and eligible time' : ''}{' '}
          have already been paid outside Open Fieldwork.
        </label>
      </Form>
      {history && <PayrollHistoryDialog users={people} onClose={() => setHistory(false)} />}
    </Modal>
  );
}
