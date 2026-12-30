'use client';

import Link from 'next/link';
import { useState } from 'react';
import { date, money, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel, durationLabel } from '@/lib/time-presentation';
import type { ExpensePerson, PayrollBatch, PayrollPage } from '@/lib/expense-types';
import { Button, Empty, ErrorMessage, Loading, Modal, Select } from '../ui';

export function PayrollHistoryDialog({ users, onClose }: { users: ExpensePerson[]; onClose: () => void }) {
  const [userId, setUserId] = useState(''),
    [offset, setOffset] = useState(0),
    [opened, setOpened] = useState<string | null>(null);
  const resource = useResource<PayrollPage>(
    `payroll-batches?${new URLSearchParams({ limit: '20', offset: String(offset), ...(userId ? { userId } : {}) })}`,
  );
  return (
    <Modal
      title="Payment history"
      subtitle="Immutable records of payroll and reimbursement confirmed outside Open Fieldwork."
      onClose={onClose}
      wide
    >
      <div className="expense-code-toolbar">
        <Select
          aria-label="Filter payment history by employee"
          value={userId}
          onChange={(event) => {
            setUserId(event.target.value);
            setOffset(0);
          }}
        >
          <option value="">All employees</option>
          {users.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !resource.data?.items.length ? (
        <Empty
          title="No payment confirmations yet"
          text="Earlier time payments may predate batch history and are not assigned invented payment records."
        />
      ) : (
        <div className="table-scroll expense-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Confirmed</th>
                <th scope="col">Time</th>
                <th scope="col" className="numeric">
                  Expenses
                </th>
                <th scope="col">Recorded by</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {resource.data.items.map((batch) => (
                <tr key={batch.id}>
                  <td>
                    {date(batch.createdAt)}
                    <small className="cell-note">{time(batch.createdAt)}</small>
                  </td>
                  <td>{batch.includeTime ? durationLabel(batch.payableSeconds) : 'Expenses only'}</td>
                  <td className="numeric">{money(batch.expenseCents)}</td>
                  <td>{batch.actor?.name || 'Administrator'}</td>
                  <td>
                    <Button variant="ghost" onClick={() => setOpened(batch.id)}>
                      View record
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="expense-pagination">
        <span>{resource.data?.total || 0} payment records</span>
        <div>
          <Button
            variant="ghost"
            disabled={!offset || resource.loading}
            onClick={() => setOffset((current) => Math.max(0, current - 20))}
          >
            Previous
          </Button>
          <Button
            variant="ghost"
            disabled={!resource.data?.hasMore || resource.loading}
            onClick={() => setOffset((current) => current + 20)}
          >
            Next
          </Button>
        </div>
      </div>
      {opened && <PayrollBatchDialog id={opened} users={users} onClose={() => setOpened(null)} />}
    </Modal>
  );
}

export function PayrollBatchDialog({
  id,
  users,
  onClose,
}: {
  id: string;
  users: ExpensePerson[];
  onClose: () => void;
}) {
  const resource = useResource<PayrollBatch>(`payroll-batches/${id}`);
  const name = (id: string) => users.find((person) => person.id === id)?.name || `Employee ${id}`;
  const batch = resource.data;
  return (
    <Modal
      title="Payment confirmation record"
      subtitle="This records an external payment. No money was transferred by Open Fieldwork."
      onClose={onClose}
      wide
    >
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        batch && (
          <div className="expense-batch-detail">
            <p className="expense-notice">
              Confirmed by {batch.actor.name} on {date(batch.createdAt)} at {time(batch.createdAt)}.{' '}
              {batch.includeTime
                ? `Time ending through ${dateLabel(batch.throughDate, { year: 'numeric' })} was included.`
                : 'No time entries were approved or marked paid in this expense-only confirmation.'}
            </p>
            <div className="expense-batch-totals">
              <div>
                <small>Payable time recorded</small>
                <strong>{durationLabel(batch.payableSeconds)}</strong>
              </div>
              <div>
                <small>Expense reimbursement</small>
                <strong>{money(batch.expenseCents)}</strong>
              </div>
            </div>
            <p className="expense-help">
              Time labor-cost snapshot: {money(batch.timeCostCents)}. This is a job-cost figure, not a net wage
              calculation.
            </p>
            <h3>Expenses · {batch.expenses.length}</h3>
            {batch.expenses.length ? (
              <div className="table-scroll expense-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Expense</th>
                      <th scope="col">Recipient</th>
                      <th scope="col" className="numeric">
                        Recorded payment
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {batch.expenses.map((expense) => (
                      <tr key={expense.id}>
                        <td>
                          <Link href={`/expenses/${expense.id}`}>
                            View expense<small className="cell-note">Revision {expense.version}</small>
                          </Link>
                        </td>
                        <td>{name(expense.userId)}</td>
                        <td className="numeric">{money(expense.amountCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="expense-help">No expenses included.</p>
            )}
            <h3>Time entries · {batch.timeEntries.length}</h3>
            {batch.timeEntries.length ? (
              <div className="table-scroll expense-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Employee</th>
                      <th scope="col">Recorded duration</th>
                      <th scope="col">Payable</th>
                      <th scope="col" className="numeric">
                        Labor cost snapshot
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {batch.timeEntries.map((entry) => (
                      <tr key={entry.id}>
                        <td>{name(entry.userId)}</td>
                        <td>{durationLabel(entry.durationSeconds)}</td>
                        <td>{entry.payable ? 'Yes' : 'No'}</td>
                        <td className="numeric">{money(entry.costCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="expense-help">No time entries included.</p>
            )}
          </div>
        )
      )}
    </Modal>
  );
}
