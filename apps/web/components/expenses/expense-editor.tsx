'use client';

import { useState } from 'react';
import { companyDateKey, save, type User } from '@/lib/api';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import { expenseAmountCents, expenseAmountInput } from '@/lib/expense-presentation';
import type { ExpenseOptions, ExpenseRecord } from '@/lib/expense-types';
import { ErrorMessage, Field, Form, Loading, Modal, Select, value } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';

export function ExpenseEditor({
  expense,
  adjustmentOf,
  initialJobId = '',
  user,
  onClose,
  onSaved,
}: {
  expense?: ExpenseRecord;
  adjustmentOf?: ExpenseRecord;
  initialJobId?: string;
  user: User;
  onClose: () => void;
  onSaved: (expense: ExpenseRecord) => void;
}) {
  const [jobId, setJobId] = useState(expense?.jobId || initialJobId),
    [jobSearch, setJobSearch] = useState('');
  const search = useDebouncedValue(jobSearch);
  const options = useResource<ExpenseOptions>(
    `expense-options?${new URLSearchParams({ q: search, ...(jobId ? { jobId } : {}) })}`,
  );
  const keyFor = useRequestKey();
  const [recipientId, setRecipientId] = useState(expense?.reimbursableToId || '');
  const codeId = expense?.accountingCodeId;
  const title = adjustmentOf ? 'Add a linked adjustment' : expense ? 'Correct expense' : 'Add expense';
  return (
    <Modal
      title={title}
      subtitle={
        adjustmentOf
          ? 'Keep the paid expense intact and record a separate cost correction.'
          : 'Record a company cost and who, if anyone, should be reimbursed.'
      }
      onClose={onClose}
      wide
    >
      {options.loading && !options.data ? (
        <Loading />
      ) : (
        <Form
          onCancel={onClose}
          submitLabel={adjustmentOf ? 'Create adjustment' : expense ? 'Save correction' : 'Create expense'}
          onSubmit={async (data) => {
            if (options.loading || options.error || !options.data)
              throw new Error('Wait for the available jobs, recipients and accounting codes to load.');
            const amountCents = expenseAmountCents(value(data, 'amount'));
            if (Math.abs(amountCents) > 100000000)
              throw new Error('The amount must be between -1,000,000.00 and 1,000,000.00.');
            if (amountCents < 0 && recipientId)
              throw new Error('Credits cannot be reimbursed. Choose “No reimbursement” before saving.');
            const body = {
              name: value(data, 'name'),
              description: value(data, 'description'),
              amountCents,
              expenseDate: value(data, 'expenseDate'),
              jobId: jobId || null,
              accountingCodeId: value(data, 'accountingCodeId') || null,
              reimbursableToId: recipientId || null,
              ...(adjustmentOf ? { adjustmentReason: value(data, 'adjustmentReason') } : {}),
            };
            const result = await save<ExpenseRecord>(
              expense
                ? `expenses/${expense.id}`
                : adjustmentOf
                  ? `expenses/${adjustmentOf.id}/adjustments`
                  : 'expenses',
              expense ? { ...body, version: expense.version } : { ...body, idempotencyKey: keyFor(body) },
              expense ? 'PATCH' : 'POST',
            );
            onSaved(result);
          }}
        >
          {options.error && <ErrorMessage message={options.error} retry={options.reload} />}
          {adjustmentOf && (
            <p className="expense-notice warning">
              The original amount and reimbursement remain unchanged. This adjustment changes costs separately; it does
              not reverse a payment or deduct wages. Choose its job, code and recipient explicitly.
            </p>
          )}
          <Field label="Expense name" required>
            <input
              name="name"
              required
              maxLength={200}
              defaultValue={expense?.name || ''}
              placeholder="e.g. Replacement irrigation fittings"
            />
          </Field>
          <Field label="Details">
            <textarea name="description" rows={3} maxLength={5000} defaultValue={expense?.description || ''} />
          </Field>
          <div className="form-row">
            <Field label="Amount" required hint="Use a negative amount for a credit or refund. Zero is not allowed.">
              <input
                name="amount"
                inputMode="decimal"
                required
                defaultValue={expense ? expenseAmountInput(expense.amountCents) : ''}
                placeholder="0.00"
              />
            </Field>
            <Field label="Expense date" required hint="Business date, independent of when the entry was created.">
              <input
                name="expenseDate"
                type="date"
                required
                min="1900-01-01"
                max="2200-12-31"
                defaultValue={expense?.expenseDate || companyDateKey(new Date())}
              />
            </Field>
          </div>
          <p className="expense-notice">
            {expense?.costBasis === 'UNKNOWN'
              ? 'It is not known whether this older amount includes tax. That stays as it is.'
              : 'The whole amount counts as cost.'}
          </p>
          <div className="expense-job-choice">
            <Field label="Find a job">
              <input
                value={jobSearch}
                onChange={(event) => setJobSearch(event.target.value)}
                placeholder="Search job title or client…"
              />
            </Field>
            <Field label="Link to job">
              <Select value={jobId} onChange={(event) => setJobId(event.target.value)}>
                <option value="">General company expense</option>
                {options.data?.jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    #{job.number} · {job.title} · {job.clientName}
                    {job.status && job.status !== 'ACTIVE' ? ` · ${job.status.toLowerCase()}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {options.data?.jobsHasMore && (
            <p className="expense-help">More jobs match. Refine the search to find a specific job.</p>
          )}
          <div className="form-row">
            <Field label="Accounting code">
              <Select name="accountingCodeId" defaultValue={codeId || ''}>
                <option value="">No accounting code</option>
                {codeId && !options.data?.codes.some((code) => code.id === codeId) && (
                  <option value={codeId}>{expense?.accountingCodeLabel} · Historical code</option>
                )}
                {options.data?.codes.map((code) => (
                  <option key={code.id} value={code.id}>
                    {code.label}
                    {!code.active ? ' · Archived' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Reimburse to"
              hint={
                user.role === 'FIELD'
                  ? 'You can claim reimbursement for yourself.'
                  : 'The recipient can differ from the person entering this expense.'
              }
            >
              <Select value={recipientId} onChange={(event) => setRecipientId(event.target.value)}>
                <option value="">No reimbursement</option>
                {expense?.reimbursableTo &&
                  !options.data?.users.some((person) => person.id === expense.reimbursableToId) && (
                    <option value={expense.reimbursableToId!}>
                      {expense.reimbursableTo.name} · Historical recipient
                    </option>
                  )}
                {options.data?.users.map((person) => (
                  <option
                    key={person.id}
                    value={person.id}
                    disabled={!person.active && person.id !== expense?.reimbursableToId}
                  >
                    {person.name}
                    {!person.active ? ' · Inactive' : ''}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {recipientId && (
            <p className="expense-help">
              The full positive amount becomes a pending reimbursement. Saving does not mark it paid or transfer money.
            </p>
          )}
          {adjustmentOf && (
            <Field label="Reason for adjustment" required>
              <textarea name="adjustmentReason" rows={3} required maxLength={1000} />
            </Field>
          )}
        </Form>
      )}
    </Modal>
  );
}
