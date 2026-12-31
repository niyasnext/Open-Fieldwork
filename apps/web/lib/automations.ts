// How rules read and what the builder sends. Pure helpers; the API validates and runs.
export type Entity = 'QUOTE' | 'INVOICE';
export type Condition =
  | { type: 'STATUS'; op: 'IS' | 'IS_NOT'; value: string }
  | { type: 'CLIENT_TAG'; op: 'INCLUDES' | 'EXCLUDES'; tagId: string }
  | { type: 'LINE_ITEM'; op: 'INCLUDES' | 'EXCLUDES'; productId: string; productName?: string };
export type Rule = {
  id: string;
  title: string;
  entity: Entity;
  event: 'SENT' | 'APPROVED' | 'DUE' | 'PAID';
  timing: 'DAYS_AFTER' | 'MORNING' | 'EVENING';
  days: number | null;
  conditions: Condition[];
  action: 'NOTIFY' | 'ADD_TAG' | 'ARCHIVE_QUOTE';
  actionTagId: string | null;
  actionTag?: { id: string; name: string } | null;
  subject: string | null;
  message: string | null;
  active: boolean;
  activatedAt: string;
  label: string;
  runs: { done: number; skipped: number; failed: number; lastRunAt: string | null };
};
export type Options = {
  tags: { id: string; name: string }[];
  products: { id: string; name: string }[];
  quoteStatuses: string[];
  invoiceStatuses: string[];
  maxDays: number;
};
export type Run = {
  id: string;
  outcome: 'DONE' | 'SKIPPED' | 'FAILED';
  detail: string | null;
  triggerAt: string;
  ranAt: string;
  record: { id: string; number: number; title: string; clientName: string } | null;
};
export type Draft = {
  title: string;
  trigger: string;
  timing: Rule['timing'];
  days: string;
  conditions: Condition[];
  action: Rule['action'];
  tagId: string;
  subject: string;
  message: string;
};

export const triggers: [string, string][] = [
  ['QUOTE:SENT', 'Quotes are sent'],
  ['QUOTE:APPROVED', 'Quotes are approved'],
  ['INVOICE:DUE', 'Invoices are due'],
  ['INVOICE:PAID', 'Invoices are paid'],
];
export const timings: [Rule['timing'], string][] = [
  ['DAYS_AFTER', 'Days after'],
  ['MORNING', 'That morning (8:00)'],
  ['EVENING', 'That evening (19:00)'],
];
const statusNames: Record<string, string> = {
  AWAITING_RESPONSE: 'Awaiting response',
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved',
  CONVERTED: 'Converted',
  ARCHIVED: 'Archived',
  DUE: 'Due',
  PAID: 'Paid',
};
export const statusLabel = (value: string) => statusNames[value] ?? value;
const outcomes: Record<string, string> = { DONE: 'Done', SKIPPED: 'Skipped', FAILED: 'Failed' };
const details: Record<string, string> = {
  CONDITIONS_NOT_MET: 'Conditions not met',
  FOLLOW_UP_CLOSED: 'Collection follow-up is closed',
  INVOICE_NOT_OPEN: 'The invoice is not open',
  REMINDERS_TURNED_OFF: 'The client turned invoice reminders off',
  ALREADY_TAGGED: 'Client already tagged',
  TAG_ARCHIVED: 'The tag is archived',
  NOT_ARCHIVABLE: 'The quote could no longer be archived',
};
export const runLabel = (run: Pick<Run, 'outcome' | 'detail'>) =>
  [outcomes[run.outcome] ?? run.outcome, run.detail ? (details[run.detail] ?? run.detail) : null]
    .filter(Boolean)
    .join(' · ');

/** "Status is Awaiting response", "Client tag is not VIP", "Line items include Lawn fertiliser". */
export function conditionText(condition: Condition, options: Pick<Options, 'tags' | 'products'>) {
  if (condition.type === 'STATUS')
    return `Status ${condition.op === 'IS' ? 'is' : 'is not'} ${statusLabel(condition.value)}`;
  if (condition.type === 'CLIENT_TAG')
    return `Client tag ${condition.op === 'INCLUDES' ? 'is' : 'is not'} ${options.tags.find((tag) => tag.id === condition.tagId)?.name ?? 'an archived tag'}`;
  return `Line items ${condition.op === 'INCLUDES' ? 'include' : 'do not include'} ${condition.productName ?? options.products.find((product) => product.id === condition.productId)?.name ?? 'a removed product'}`;
}
export function actionText(rule: Pick<Rule, 'action' | 'subject' | 'actionTag' | 'entity'>) {
  if (rule.action === 'NOTIFY') return `Email the client: “${rule.subject}”`;
  if (rule.action === 'ADD_TAG') return `Tag the client ${rule.actionTag?.name ?? ''}`.trim();
  return 'Archive the quote';
}
export const runsText = (runs: Rule['runs']) =>
  [runs.done && `${runs.done} done`, runs.skipped && `${runs.skipped} skipped`, runs.failed && `${runs.failed} failed`]
    .filter(Boolean)
    .join(' · ') || 'Not run yet';

export const emptyDraft = (): Draft => ({
  title: '',
  trigger: 'QUOTE:SENT',
  timing: 'DAYS_AFTER',
  days: '7',
  conditions: [],
  action: 'NOTIFY',
  tagId: '',
  subject: '',
  message: '',
});
export function draftOf(rule: Rule): Draft {
  return {
    title: rule.title,
    trigger: `${rule.entity}:${rule.event}`,
    timing: rule.timing,
    days: rule.days ? String(rule.days) : '7',
    conditions: rule.conditions.map(({ ...condition }) => {
      if (condition.type === 'LINE_ITEM') delete condition.productName;
      return condition;
    }),
    action: rule.action,
    tagId: rule.actionTagId ?? '',
    subject: rule.subject ?? '',
    message: rule.message ?? '',
  };
}
/** A new condition row of a type, with the first sensible value. */
export function newCondition(type: Condition['type'], entity: Entity, options: Options): Condition {
  if (type === 'STATUS')
    return { type, op: 'IS', value: (entity === 'QUOTE' ? options.quoteStatuses : options.invoiceStatuses)[0] };
  if (type === 'CLIENT_TAG') return { type, op: 'INCLUDES', tagId: options.tags[0]?.id ?? '' };
  return { type, op: 'INCLUDES', productId: options.products[0]?.id ?? '' };
}
/** The API body from the builder; status conditions that do not fit the entity are left for the API to refuse. */
export function ruleBody(draft: Draft) {
  const [entity, event] = draft.trigger.split(':') as [Entity, Rule['event']];
  const action =
    draft.action === 'NOTIFY'
      ? { type: 'NOTIFY', subject: draft.subject.trim(), message: draft.message.trim() }
      : draft.action === 'ADD_TAG'
        ? { type: 'ADD_TAG', tagId: draft.tagId }
        : { type: 'ARCHIVE_QUOTE' };
  return {
    title: draft.title.trim(),
    entity,
    event,
    timing: draft.timing,
    days: draft.timing === 'DAYS_AFTER' ? Number(draft.days) : null,
    conditions: draft.conditions,
    action,
  };
}
