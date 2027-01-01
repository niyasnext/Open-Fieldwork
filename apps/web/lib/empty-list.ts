// What an empty list says. Pure and unit-tested.
type WorkKind = 'requests' | 'quotes' | 'jobs' | 'invoices';

const firstStep: Record<WorkKind, string> = {
  requests: 'What clients ask for appears here. You can also add a request yourself.',
  quotes: 'Create a quote with your prices and send it to a client for approval.',
  jobs: 'Create a job to plan its visits and invoice the work.',
  invoices: 'Create an invoice here, or from a job when the work is done.',
};

/** An empty list of requests, quotes, jobs or invoices: what is missing, and what this person can do about it. */
export function emptyWork(
  kind: WorkKind,
  { filtered, creates, field }: { filtered: boolean; creates: boolean; field: boolean },
): { title: string; text: string } {
  if (filtered) return { title: `No matching ${kind}`, text: 'Try another search or status filter.' };
  const text = field ? 'Jobs you are assigned to appear here.' : `Your company’s ${kind} appear here.`;
  return { title: `No ${kind} yet`, text: creates ? firstStep[kind] : text };
}

/** An empty client list. */
export function emptyClients({ filtered, archived, edits }: { filtered: boolean; archived: boolean; edits: boolean }): {
  title: string;
  text: string;
} {
  if (filtered) return { title: 'No clients match your filters', text: 'Try another search or filter.' };
  if (archived) return { title: 'No archived clients', text: 'Clients you archive appear here with their history.' };
  return {
    title: 'No clients yet',
    text: edits ? 'Add a client, then create their requests, quotes and jobs.' : 'Your company’s clients appear here.',
  };
}
