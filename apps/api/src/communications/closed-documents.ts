import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma';

type Db = PrismaService | Prisma.TransactionClient;

/** Why a queued quote or invoice email no longer goes out, and the words for the person who retries it. */
export const closedDocumentMessages = {
  QUOTE_ARCHIVED: 'This quote is archived, so its email is not sent',
  INVOICE_VOIDED: 'This invoice was voided, so its email is not sent',
  INVOICE_WRITTEN_OFF: 'This invoice was written off as bad debt, so its email is not sent',
} as const;
export type ClosedDocument = keyof typeof closedDocumentMessages;

/** Whether the quote or invoice of an email was closed after the email was queued. Other emails: null. */
export async function closedDocument(
  db: Db,
  event: { type: string; companyId: string; payload: Prisma.JsonValue },
): Promise<ClosedDocument | null> {
  const payload = (event.payload ?? {}) as { quoteId?: unknown; invoiceId?: unknown };
  if (event.type === 'quote.send_requested' && typeof payload.quoteId === 'string') {
    const quote = await db.quote.findFirst({
      where: { id: payload.quoteId, companyId: event.companyId },
      select: { status: true },
    });
    return quote?.status === 'ARCHIVED' ? 'QUOTE_ARCHIVED' : null;
  }
  if (event.type === 'invoice.send_requested' && typeof payload.invoiceId === 'string') {
    const invoice = await db.invoice.findFirst({
      where: { id: payload.invoiceId, companyId: event.companyId },
      select: { status: true },
    });
    return invoice?.status === 'VOID'
      ? 'INVOICE_VOIDED'
      : invoice?.status === 'BAD_DEBT'
        ? 'INVOICE_WRITTEN_OFF'
        : null;
  }
  return null;
}
