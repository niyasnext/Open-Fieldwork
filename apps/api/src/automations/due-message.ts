import { billingRecipientsForProperties } from '../crm/contact-policy';
import { reminderDocument, type Tx } from '../reminders/reminder-hooks';
import { eligibleReminderRecipients } from '../reminders/reminder-policy';

/**
 * Who a rule's due-date message about an invoice reaches now, or the reason it is not sent. Like an invoice reminder,
 * it goes only for an open invoice and only to people who accept invoice reminders. An invoice nobody can be emailed
 * about at all has no recipients and no reason: sending it reports the missing address.
 */
export async function dueMessageAudience(
  tx: Tx,
  companyId: string,
  invoiceId: string,
): Promise<{ to: string[]; stopped: 'FOLLOW_UP_CLOSED' | 'INVOICE_NOT_OPEN' | 'REMINDERS_TURNED_OFF' | null }> {
  const invoice = await reminderDocument(tx, companyId, 'INVOICE', invoiceId);
  if (!invoice) return { to: [], stopped: null };
  if (invoice.followUpClosed) return { to: [], stopped: 'FOLLOW_UP_CLOSED' };
  if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status)) return { to: [], stopped: 'INVOICE_NOT_OPEN' };
  const recipients = billingRecipientsForProperties(invoice.client, invoice.propertyScope);
  const to = eligibleReminderRecipients(recipients, invoice.client, 'INVOICE', invoice.propertyScope).map(
    (recipient) => recipient.email,
  );
  return { to, stopped: recipients.length && !to.length ? 'REMINDERS_TURNED_OFF' : null };
}
