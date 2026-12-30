/** The zones the browser knows. Older browsers have no such list; the field then stays a plain text field. */
export function browserTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [];
  }
}

/**
 * The choices for the company time zone, sorted by name. UTC is added because browsers leave it out of their list, and
 * so is the stored zone: it may be an older name ("Asia/Calcutta") that the server accepts but this browser does not list.
 */
export function timeZoneOptions(stored?: string | null, known: string[] = browserTimeZones()): string[] {
  if (!known.length) return stored ? [stored] : [];
  return [...new Set([...known, 'UTC', ...(stored ? [stored] : [])])].sort((a, b) => a.localeCompare(b, 'en'));
}
