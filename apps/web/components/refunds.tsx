'use client';

import { useState } from 'react';
import { CreditCard, Undo2 } from 'lucide-react';
import {
  amountField,
  companyDateKey,
  date,
  humanize,
  localInputToIso,
  money,
  save,
  type Payment,
  type Work,
} from '@/lib/api';
import {
  canRefund,
  refundBody,
  refundCopy,
  refundDate,
  refundStatusLabel,
  type RefundablePayment,
} from '@/lib/refunds';
import { paidMethodLabel } from '@/lib/deposit-presentation';
import { Button, Empty, Field, Form, Modal, SectionTitle, Select, value } from './ui';

type InvoicePayment = Payment & RefundablePayment;

/** An invoice's payments, each with its refunds and (with the Payments permission) Record refund. */
export function InvoicePayments({
  invoice,
  canManage,
  onChanged,
}: {
  invoice: Work;
  canManage: boolean;
  onChanged: (message: string) => void;
}) {
  const [refunding, setRefunding] = useState<InvoicePayment | null>(null);
  const payments = (invoice.payments ?? []) as InvoicePayment[];
  return (
    <section className="card">
      <SectionTitle title="Payment history" />
      {payments.length ? (
        <div className="payment-list">
          {payments.map((payment) => (
            <div key={payment.id} className="payment-row">
              <span className="square-icon">
                <CreditCard size={18} />
              </span>
              <div>
                <strong>
                  {paidMethodLabel(payment.method, { online: payment.paidOnline, test: payment.testPayment })}
                  {refundStatusLabel(payment.refundStatus) && (
                    <span className="badge amber refund-badge">{refundStatusLabel(payment.refundStatus)}</span>
                  )}
                </strong>
                <small>
                  {date(payment.createdAt)}
                  {payment.reference && ` · ${payment.reference}`}
                </small>
                {payment.refunds?.map((refund) => (
                  <small key={refund.id} className="refund-line">
                    Refund {money(refund.amountCents)} · {humanize(refund.method)} · {date(refund.refundedAt)}
                    {refund.reference && ` · ${refund.reference}`}
                    {refund.note && ` · ${refund.note}`}
                  </small>
                ))}
              </div>
              <div className="payment-amount">
                <strong>{money(payment.amountCents)}</strong>
                {canManage && canRefund(payment, invoice.status || '') && (
                  <Button variant="ghost" onClick={() => setRefunding(payment)}>
                    <Undo2 size={15} />
                    Record refund
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty title="No payments recorded" text="Payments will appear here as they’re recorded." />
      )}
      {refunding && (
        <RefundDialog
          invoice={invoice}
          payment={refunding}
          onClose={() => setRefunding(null)}
          onDone={(message) => {
            setRefunding(null);
            onChanged(message);
          }}
        />
      )}
    </section>
  );
}

function RefundDialog({
  invoice,
  payment,
  onClose,
  onDone,
}: {
  invoice: Work;
  payment: InvoicePayment;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [key] = useState(() => crypto.randomUUID());
  const refundable = payment.refundableCents ?? payment.amountCents;
  const today = companyDateKey(new Date());
  return (
    <Modal
      title="Record a refund"
      subtitle={`Payment of ${money(payment.amountCents)} received ${date(payment.createdAt)} for invoice #${invoice.number}.`}
      onClose={onClose}
    >
      <p className="confirm-copy">{refundCopy}</p>
      <Form
        submitLabel="Record refund"
        onCancel={onClose}
        onSubmit={async (data) => {
          const body = refundBody(
            {
              amount: Number(value(data, 'amount')),
              method: value(data, 'method'),
              reference: value(data, 'reference'),
              note: value(data, 'note'),
              date: refundDate(value(data, 'date'), today, (day) => localInputToIso(`${day}T12:00:00`)),
              key,
            },
            refundable,
          );
          await save(`invoices/${invoice.id}/payments/${payment.id}/refunds`, body);
          onDone(`Refund of ${money(body.amountCents)} recorded.`);
        }}
      >
        <div className="form-row">
          <Field
            label="Amount refunded"
            required
            hint={`Up to ${money(refundable)}${payment.refundedCents ? ` (${money(payment.refundedCents)} already refunded)` : ''}.`}
          >
            <input
              name="amount"
              type="number"
              required
              min="0.01"
              step="0.01"
              max={refundable / 100}
              defaultValue={amountField(refundable)}
            />
          </Field>
          <Field label="Returned by" required>
            <Select name="method" defaultValue={payment.method}>
              <option value="CASH">Cash</option>
              <option value="CHECK">Check</option>
              <option value="BANK_TRANSFER">Bank transfer</option>
              <option value="CARD">Card (processed externally)</option>
              <option value="OTHER">Other</option>
            </Select>
          </Field>
        </div>
        <div className="form-row">
          <Field label="Date returned" hint="Defaults to today.">
            <input name="date" type="date" max={today} />
          </Field>
          <Field label="Reference">
            <input name="reference" maxLength={300} placeholder="Check number or transfer reference" />
          </Field>
        </div>
        <Field label="Internal note">
          <textarea name="note" maxLength={1000} rows={2} placeholder="Why the money was returned" />
        </Field>
      </Form>
    </Modal>
  );
}
