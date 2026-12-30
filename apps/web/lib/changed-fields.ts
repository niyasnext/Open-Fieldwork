/** A value as text, with the keys of objects in a fixed order. A missing, null and empty value read the same. */
const comparable = (value: unknown) =>
  value === undefined || value === ''
    ? 'null'
    : JSON.stringify(value, (_key, inner: unknown) =>
        inner && typeof inner === 'object' && !Array.isArray(inner)
          ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
          : inner,
      );
/**
 * The fields of a form that differ from the record it was opened with, so that saving one field cannot undo what
 * someone else changed in another.
 */
export function changedFields<T extends object>(body: T, opened: object): Partial<T> {
  return Object.fromEntries(
    Object.entries(body).filter(
      ([key, value]) => comparable(value) !== comparable((opened as Record<string, unknown>)[key]),
    ),
  ) as Partial<T>;
}
