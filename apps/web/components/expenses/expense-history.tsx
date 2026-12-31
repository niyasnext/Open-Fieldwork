'use client';

import { date, humanize, money, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { dateLabel } from '@/lib/time-presentation';
import type { ExpenseHistory, ExpenseRecord } from '@/lib/expense-types';
import { Empty, ErrorMessage, Loading, Modal } from '../ui';

const fields: { key: keyof ExpenseRecord; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'description', label: 'Details' },
  { key: 'amountCents', label: 'Recorded cost' },
  { key: 'expenseDate', label: 'Business date' },
  { key: 'costBasis', label: 'Cost basis' },
  { key: 'jobId', label: 'Job' },
  { key: 'createdById', label: 'Created by' },
  { key: 'reimbursableToId', label: 'Reimburse to' },
  { key: 'reimbursementStatus', label: 'Reimbursement status' },
  { key: 'accountingCodeLabel', label: 'Code snapshot' },
  { key: 'paidAt', label: 'Marked paid' },
  { key: 'deletedAt', label: 'Deleted' },
  { key: 'receiptCount', label: 'Receipt count' },
  { key: 'originalExpenseId', label: 'Original expense' },
  { key: 'adjustmentReason', label: 'Adjustment reason' },
];
function displayed(snapshot: Partial<ExpenseRecord> | null, key: keyof ExpenseRecord) {
  const input = snapshot?.[key];
  if (input === null || input === undefined || input === '') return '—';
  if (key === 'amountCents') return money(Number(input));
  if (key === 'expenseDate') return dateLabel(String(input), { year: 'numeric' });
  if (key === 'paidAt' || key === 'deletedAt') return `${date(String(input))} ${time(String(input))}`;
  if (key === 'jobId') return snapshot?.job ? `#${snapshot.job.number} · ${snapshot.job.title}` : String(input);
  if (key === 'createdById') return snapshot?.createdBy?.name || String(input);
  if (key === 'reimbursableToId') return snapshot?.reimbursableTo?.name || String(input);
  if (key === 'costBasis') return input === 'UNKNOWN' ? 'Historical basis unknown' : 'As entered · no tax assumption';
  if (key === 'reimbursementStatus') return humanize(String(input));
  return String(input);
}
export function ExpenseHistoryDialog({ expense, onClose }: { expense: ExpenseRecord; onClose: () => void }) {
  const resource = useResource<ExpenseHistory>(`expenses/${expense.id}/history`);
  return (
    <Modal title="Expense history" subtitle={expense.name || expense.description} onClose={onClose} wide>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !resource.data?.items.length ? (
        <Empty title="No change history available" text="This expense is older than the change history." />
      ) : (
        <div className="expense-history">
          {resource.data.items.map((item) => (
            <section key={item.id}>
              <div>
                <strong>{humanize(item.action.replace(/^expense\./, '').replaceAll('.', ' '))}</strong>
                <small>
                  {item.actor?.name || 'Historical actor unknown'} · {date(item.createdAt)} {time(item.createdAt)}
                </small>
              </div>
              {item.reason && <p>{item.reason}</p>}
              {item.receipt && (
                <p className="expense-history-receipt">
                  Receipt: {item.receipt.fileName}
                  {item.receipt.sha256 && <small>Verified file fingerprint: {item.receipt.sha256}</small>}
                </p>
              )}
              <dl>
                {fields
                  .filter(
                    (field) => JSON.stringify(item.before?.[field.key]) !== JSON.stringify(item.after?.[field.key]),
                  )
                  .map((field) => (
                    <div key={field.key}>
                      <dt>{field.label}</dt>
                      <dd>
                        <span>{displayed(item.before, field.key)}</span>
                        <span aria-label="changed to">→</span>
                        <strong>{displayed(item.after, field.key)}</strong>
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
