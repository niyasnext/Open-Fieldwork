/**
 * A filter for the same text in upper or lower case. Prisma compares it with ILIKE, where `_` and `%` stand for any
 * characters, so they are escaped: the address a_b@example.com is not axb@example.com.
 */
export const sameText = (value: string) => ({
  equals: value.replace(/[\\%_]/g, '\\$&'),
  mode: 'insensitive' as const,
});
