/** The staff actions each quote state offers. The API and database enforce the same matrix. */
export type QuoteActionPermissions = { edit: boolean; archive: boolean; convert: boolean };

export function quoteActions(status: string, can: QuoteActionPermissions) {
  return {
    send: can.edit && (status === 'DRAFT' || status === 'CHANGES_REQUESTED'),
    // The email again while the quote awaits a response.
    resend: can.edit && status === 'AWAITING_RESPONSE',
    approve: can.edit && status === 'AWAITING_RESPONSE',
    requestChanges: can.edit && status === 'AWAITING_RESPONSE',
    convert: can.edit && can.convert && status === 'APPROVED',
    // Archiving needs the Delete level for quotes; converted and archived quotes are final.
    archive: can.edit && can.archive && status !== 'ARCHIVED' && status !== 'CONVERTED',
    edit: can.edit && (status === 'DRAFT' || status === 'CHANGES_REQUESTED' || status === 'APPROVED'),
  };
}

/** Confirmation copy for archiving; deposits already recorded stay with the client as credit. */
export function archiveQuoteCopy(heldDeposits: number) {
  return `Archive this quote. It stays in your records, but it can no longer be edited, sent, approved or turned into a job, and the client no longer sees it in the client portal. Pending quote follow-ups stop.${heldDeposits ? ` ${heldDeposits === 1 ? 'The deposit' : `The ${heldDeposits} deposits`} recorded for it stay${heldDeposits === 1 ? 's' : ''} with the client as credit for future invoices.` : ''} Archiving cannot be undone.`;
}

/** What the copy keeps and leaves out. */
export const similarQuoteCopy =
  'Copies the title, line items (with their optional choices), client message, client view settings, disclaimer, deposit, discount and tax into a new draft. The description, salesperson, due date, approval and deposits received are not copied.';
/** "Quote #12 created from quote #7." after Create similar. */
export const similarNotice = (
  noun: 'job' | 'quote',
  created: { number?: number | string | null },
  source: { number?: number | string | null },
) => `${noun === 'job' ? 'Job' : 'Quote'} #${created.number} created from ${noun} #${source.number}.`;
export const archivedQuoteNote =
  'This quote is archived. It stays in your records, but it can no longer be edited, sent, approved or turned into a job, and the client no longer sees it in the client portal.';

/** Success messages for the quote state actions on the quote page. */
export function quoteActionNotice(label: string): string | null {
  return (
    (
      {
        'Mark as sent': 'Quote marked as sent.',
        'Resend quote': 'Quote sent again. Follow-ups start over from today.',
        'Record approval': 'Approval recorded.',
        'Request changes': 'Quote marked as changes requested.',
        'Archive quote': 'Quote archived.',
        'Convert to quote': 'Quote created.',
        'Convert to job': 'Job created.',
      } as Record<string, string>
    )[label] ?? null
  );
}
