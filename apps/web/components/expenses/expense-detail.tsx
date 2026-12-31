'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FilePenLine, History, Pencil, Trash2, Wallet } from 'lucide-react';
import { date, money, save, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import type { ExpenseOptions, ExpenseRecord } from '@/lib/expense-types';
import { selectedExpense } from '@/lib/expense-presentation';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, value } from '../ui';
import type { PageProps } from '../workspace';
import { ExpenseEditor } from './expense-editor';
import { ExpenseHistoryDialog } from './expense-history';
import { ExpenseReceipts } from './expense-receipts';
import { CostBasis, ExpenseStatus } from './expense-status';
import { PayrollDialog } from './payroll-dialog';
import { PayrollBatchDialog } from './payroll-history';

export function ExpenseDetail({ id, refresh, notify, user }: PageProps & { id: string }) {
  const resource = useResource<ExpenseRecord>(`expenses/${id}`, refresh);
  const options = useResource<ExpenseOptions>(user.role === 'ADMIN' ? 'expense-options' : null, refresh);
  const [dialog, setDialog] = useState<'edit' | 'adjust' | 'history' | 'delete' | 'payroll' | 'batch' | null>(null);
  const [uploading, setUploading] = useState(false),
    router = useRouter();
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  if (!resource.data) return <Empty title="Expense unavailable" />;
  const expense = resource.data;
  const saved = (message: string) => {
    setDialog(null);
    notify(message);
  };
  return (
    <div className="expense-workspace">
      <div className="detail-heading">
        <div>
          <div className="eyebrow">{expense.source === 'ADJUSTMENT' ? 'LINKED ADJUSTMENT' : 'EXPENSE RECORD'}</div>
          <h1>{expense.name || 'Historical expense'}</h1>
          <div className="detail-subtitle">
            <ExpenseStatus expense={expense} />
            <span>{dateLabel(expense.expenseDate, { year: 'numeric' })}</span>
          </div>
        </div>
        <div className="action-group">
          <Button variant="secondary" onClick={() => setDialog('history')}>
            <History size={15} />
            History
          </Button>
          {expense.permissions.canEdit && (
            <Button variant="secondary" disabled={uploading} onClick={() => setDialog('edit')}>
              <Pencil size={15} />
              Correct expense
            </Button>
          )}
          {expense.permissions.canAdjust && (
            <Button variant="secondary" disabled={uploading} onClick={() => setDialog('adjust')}>
              <FilePenLine size={15} />
              Add adjustment
            </Button>
          )}
          {expense.permissions.canDelete && (
            <Button variant="ghost" disabled={uploading} onClick={() => setDialog('delete')}>
              <Trash2 size={15} />
              Delete
            </Button>
          )}
        </div>
      </div>
      {expense.deletedAt && (
        <p className="expense-notice warning">
          This expense was deleted on {date(expense.deletedAt)}. It is excluded from operational costs; its record and
          history remain available.
        </p>
      )}
      {expense.reimbursementStatus === 'PAID' && (
        <p className="expense-notice">
          This expense was marked reimbursed on {date(expense.paidAt)}. Its fields and receipts are immutable. An
          administrator can add a separate adjustment without changing the payment record.
        </p>
      )}
      {expense.originalExpenseId && (
        <p className="expense-notice">
          Adjustment to <Link href={`/expenses/${expense.originalExpenseId}`}>the original paid expense</Link>.{' '}
          {expense.adjustmentReason}
        </p>
      )}
      <div className="detail-grid">
        <div className="detail-main">
          <section className="card expense-record-card">
            <SectionTitle title="Expense details" />
            <div className="expense-record-total">
              <div>
                <span>Recorded cost</span>
                <strong className={expense.amountCents < 0 ? 'negative' : ''}>{money(expense.amountCents)}</strong>
              </div>
              <CostBasis basis={expense.costBasis} />
            </div>
            <p className="expense-help">
              {expense.costBasis === 'UNKNOWN'
                ? 'This historical amount has no documented tax basis. It has not been reinterpreted.'
                : 'The complete entered amount is recorded as cost. Tax inclusion or exclusion is not assumed.'}
            </p>
            <dl className="expense-facts">
              <div>
                <dt>Details</dt>
                <dd>{expense.description || 'No additional details'}</dd>
              </div>
              <div>
                <dt>Business date</dt>
                <dd>{dateLabel(expense.expenseDate, { year: 'numeric' })}</dd>
              </div>
              <div>
                <dt>Job</dt>
                <dd>
                  {expense.job ? (
                    <Link href={`/jobs/${expense.jobId}`}>
                      #{expense.job.number} · {expense.job.title}
                      <small>{expense.job.clientName}</small>
                    </Link>
                  ) : (
                    'General company expense'
                  )}
                </dd>
              </div>
              <div>
                <dt>Accounting code</dt>
                <dd>
                  {expense.accountingCodeLabel || 'No code selected'}
                  {expense.accountingCodeLabel && <small>Label retained when this expense was assigned</small>}
                </dd>
              </div>
              <div>
                <dt>Created by</dt>
                <dd>
                  {expense.createdBy?.name || 'Historical creator unknown'}
                  <small>
                    {date(expense.createdAt)} at {time(expense.createdAt)}
                  </small>
                </dd>
              </div>
              <div>
                <dt>Revision</dt>
                <dd>
                  {expense.version}
                  <small>
                    Last updated {date(expense.updatedAt)} at {time(expense.updatedAt)}
                  </small>
                </dd>
              </div>
            </dl>
          </section>
          <ExpenseReceipts expense={expense} onChanged={notify} onBusy={setUploading} onReload={resource.reload} />
          {!!expense.adjustments?.length && (
            <section className="card">
              <SectionTitle
                title="Linked adjustments"
                description="Each adjustment is a separate cost entry. The original payment is retained."
              />
              <div className="expense-adjustments">
                {expense.adjustments.map((item) => (
                  <Link key={item.id} href={`/expenses/${item.id}`}>
                    <div>
                      <strong>{item.name || 'Adjustment'}</strong>
                      <small>
                        {dateLabel(item.expenseDate, { year: 'numeric' })} · {item.adjustmentReason}
                      </small>
                    </div>
                    <strong>{money(item.amountCents)}</strong>
                    <ExpenseStatus expense={item} />
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
        <aside className="detail-sidebar">
          <section className="card expense-reimbursement">
            <span className="square-icon">
              <Wallet size={24} />
            </span>
            <h2>Employee reimbursement</h2>
            <ExpenseStatus expense={expense} />
            {expense.reimbursableTo ? (
              <>
                <strong>{expense.reimbursableTo.name}</strong>
                <p>{money(expense.amountCents)} · full recorded amount</p>
              </>
            ) : (
              <p>No employee reimbursement is attached to this expense.</p>
            )}
            <p>
              Reimbursement records payment made outside Open Fieldwork. It adds no extra cost and transfers no funds.
            </p>
            {user.role === 'ADMIN' && expense.reimbursementStatus === 'PENDING' && !expense.deletedAt && (
              <Button disabled={uploading} onClick={() => setDialog('payroll')}>
                Record reimbursement
              </Button>
            )}
            {user.role === 'ADMIN' && expense.payrollBatchId && (
              <Button variant="secondary" onClick={() => setDialog('batch')}>
                View payment record
              </Button>
            )}
          </section>
        </aside>
      </div>
      {dialog === 'edit' && (
        <ExpenseEditor
          expense={expense}
          user={user}
          onClose={() => setDialog(null)}
          onSaved={() => saved('Expense corrected. Its history is retained.')}
        />
      )}
      {dialog === 'adjust' && (
        <ExpenseEditor
          adjustmentOf={expense}
          user={user}
          onClose={() => setDialog(null)}
          onSaved={(item) => {
            saved('Linked adjustment recorded. The original payment is unchanged.');
            router.push(`/expenses/${item.id}`);
          }}
        />
      )}
      {dialog === 'history' && <ExpenseHistoryDialog expense={expense} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <Modal title="Delete expense" subtitle={expense.name || expense.description} onClose={() => setDialog(null)}>
          <Form
            onCancel={() => setDialog(null)}
            submitLabel="Delete expense"
            onSubmit={async (data) => {
              await save(
                `expenses/${expense.id}`,
                { version: expense.version, reason: value(data, 'reason') },
                'DELETE',
              );
              saved('Expense deleted from operational totals. History is retained.');
            }}
          >
            <p className="expense-notice warning">
              Remove {money(expense.amountCents)} from operational totals? This retains the expense and receipt history.
              A paid expense cannot be deleted.
            </p>
            <Field label="Reason for deletion" required>
              <textarea name="reason" rows={3} required maxLength={1000} />
            </Field>
          </Form>
        </Modal>
      )}
      {dialog === 'payroll' && (
        <PayrollDialog
          users={options.data?.users || (expense.reimbursableTo ? [expense.reimbursableTo] : [])}
          selectedUserId={expense.reimbursableToId || ''}
          initialExpenses={[selectedExpense(expense)]}
          initialIncludeTime={false}
          throughDate={expense.expenseDate}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
      {dialog === 'batch' && expense.payrollBatchId && (
        <PayrollBatchDialog
          id={expense.payrollBatchId}
          users={options.data?.users || []}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
