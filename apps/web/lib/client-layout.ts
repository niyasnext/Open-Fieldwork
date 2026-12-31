// Customize view. Pure helpers; the order is kept per
// user in this browser.
export type ClientSection =
  'billing' | 'properties' | 'contacts' | 'notes' | 'schedule' | 'treatments' | 'customFields' | 'work';
/** The usual order: what is going on with the client first, then money, then details. */
export const clientSections: { key: ClientSection; label: string }[] = [
  { key: 'work', label: 'Client work history' },
  { key: 'schedule', label: 'Client schedule' },
  { key: 'billing', label: 'Billing and credit' },
  { key: 'properties', label: 'Service properties' },
  { key: 'contacts', label: 'Additional contacts' },
  { key: 'notes', label: 'Notes' },
  { key: 'treatments', label: 'Chemical treatments' },
  { key: 'customFields', label: 'Custom fields' },
];
export const defaultClientLayout = clientSections.map((section) => section.key);
export const clientLayoutKey = (userId: string) => `open-fieldwork.clientLayout.${userId}`;

/** A saved order, cleaned: unknown or repeated sections dropped, and any section not in it added at the end. */
export function clientLayout(saved: unknown): ClientSection[] {
  const known = new Set<string>(defaultClientLayout);
  const kept = Array.isArray(saved)
    ? Array.from(new Set(saved.filter((key): key is ClientSection => typeof key === 'string' && known.has(key))))
    : [];
  return [...kept, ...defaultClientLayout.filter((key) => !kept.includes(key))];
}
/** Move a section one place up (-1) or down (1); at either end it stays. */
export function moveSection(order: ClientSection[], key: ClientSection, step: -1 | 1) {
  const index = order.indexOf(key),
    target = index + step;
  if (index < 0 || target < 0 || target >= order.length) return order;
  const next = [...order];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
export const isDefaultLayout = (order: ClientSection[]) => order.join() === defaultClientLayout.join();
