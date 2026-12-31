'use client';
import { ClipboardList } from 'lucide-react';
import Link from 'next/link';
import type { InvoicingReminder } from '@/lib/invoicing-types';
import { invoicingReason, reminderInvoiceLinks } from '@/lib/invoicing-presentation';

export function InternalInvoicingNotice() {
  return (
    <p className="invoicing-notice">
      <ClipboardList size={17} />
      <span>
        Internal reminders help your team prepare invoices. They do not send client messages, issue invoices, or collect
        payments.
      </span>
    </p>
  );
}
export function InvoicingStatus({ reminder }: { reminder: InvoicingReminder }) {
  const status = reminder.state === 'OPEN' ? reminder.dueClass : reminder.state;
  const labels: Record<string, string> = {
    FUTURE: 'Upcoming',
    DUE: 'Due today',
    OVERDUE: 'Overdue',
    INVOICED: 'Invoice created',
    DISMISSED: 'Dismissed',
    CANCELED: 'Cancelled',
    OPEN: 'Open',
  };
  return (
    <span
      className={`badge ${status === 'INVOICED' ? 'green' : status === 'OVERDUE' ? 'red' : status === 'DUE' ? 'amber' : 'gray'}`}
    >
      {labels[status || 'OPEN'] || status}
    </span>
  );
}
export function InvoicingReasons({ reasons }: { reasons: string[] }) {
  return reasons.length ? (
    <ul className="invoicing-reasons">
      {[...new Set(reasons)].map((reason) => (
        <li key={reason}>{invoicingReason(reason)}</li>
      ))}
    </ul>
  ) : null;
}

export function ReminderInvoiceLinks({
  reminder,
  compact = false,
  onNavigate,
}: {
  reminder: Pick<InvoicingReminder, 'invoices' | 'invoiceId'>;
  compact?: boolean;
  onNavigate?: () => void;
}) {
  const invoices = reminderInvoiceLinks(reminder);
  if (!invoices.length) return null;
  const links = (
    <div className="invoicing-linked-invoices">
      {invoices.map((invoice) => (
        <Link key={invoice.id} href={`/invoices/${encodeURIComponent(invoice.id)}`} onClick={onNavigate}>
          {invoice.number == null ? 'View invoice' : `View invoice #${invoice.number}`}
        </Link>
      ))}
    </div>
  );
  return compact && invoices.length > 1 ? (
    <details className="invoicing-invoice-detail">
      <summary>{invoices.length} linked invoices</summary>
      {links}
    </details>
  ) : (
    links
  );
}
