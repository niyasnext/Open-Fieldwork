// What the portal offers, and how a client approves a quote.
export type ClientHubSettings = {
  portalQuotesInvoicesMenu?: boolean;
  portalRequireSignature?: boolean;
  portalChangeRequests?: boolean;
  portalAppointmentTimes?: boolean;
};
export const clientHubFlags: { key: keyof ClientHubSettings; label: string; hint: string }[] = [
  {
    key: 'portalQuotesInvoicesMenu',
    label: 'Menu visibility',
    hint: 'Show the Quotes and Invoices tabs in client hub.',
  },
  {
    key: 'portalRequireSignature',
    label: 'Require client signatures',
    hint: 'Clients sign, by typing their name or drawing, when they approve a quote.',
  },
  {
    key: 'portalChangeRequests',
    label: 'Clients can request changes',
    hint: 'Add the Request changes button to quotes in client hub.',
  },
  {
    key: 'portalAppointmentTimes',
    label: 'Show scheduled time for appointments',
    hint: 'Add the scheduled time to the appointments in client hub.',
  },
];
/** A setting that was never saved is on, as Open Fieldwork's portal behaved before these settings. */
export const hubOn = (settings: ClientHubSettings | null | undefined, key: keyof ClientHubSettings) =>
  settings?.[key] !== false;
/** The tabs client hub shows. */
export const portalTabs = (settings: ClientHubSettings | null | undefined) => [
  'overview',
  ...(hubOn(settings, 'portalQuotesInvoicesMenu') ? ['quotes', 'invoices'] : []),
  'requests',
];
/** The approval request body, or why it cannot be sent. */
export function approvalBody(required: boolean, mode: 'type' | 'draw', name: string, drawn: string | null) {
  const signer = name.trim();
  if (!required) return { body: signer ? { name: signer } : {} } as const;
  if (!signer) return { error: 'Type your full name.' } as const;
  if (mode === 'draw' && !drawn)
    return { error: 'Draw your signature and choose Use drawing, or choose to type your name.' } as const;
  return { body: { name: signer, ...(mode === 'draw' && drawn ? { signature: drawn } : {}) } } as const;
}
/** The refusal of an answer to a quote that was sent again after the page showed it. */
export function isQuoteUpdated(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { status, body } = error as { status?: unknown; body?: unknown };
  return status === 409 && !!body && typeof body === 'object' && (body as { code?: unknown }).code === 'QUOTE_UPDATED';
}
/** Client hub lists open visits soonest first, so the next appointment leads, then the rest most recent first. */
export function portalVisitOrder<T extends { startAt?: string | null; status: string }>(visits: T[]) {
  const open = (visit: T) => visit.status === 'SCHEDULED' || visit.status === 'IN_PROGRESS';
  const at = (visit: T) => (visit.startAt ? Date.parse(visit.startAt) : 0);
  return [...visits].sort((a, b) =>
    open(a) !== open(b) ? (open(a) ? -1 : 1) : open(a) ? at(a) - at(b) : at(b) - at(a),
  );
}
