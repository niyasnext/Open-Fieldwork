/** What is wrong with the two dates of a list's period, or an empty text. Both empty means all dates. */
export function dateRangeProblem({ from, to }: { from: string; to: string }): string {
  if (!from && !to) return '';
  if (!from || !to) return 'Choose both dates.';
  // While a year is typed, the field reports years such as 0002.
  if ([from, to].some((day) => day < '1900-01-01' || day > '2200-12-31')) return 'Choose a year from 1900 to 2200.';
  return to < from ? 'The last date must be on or after the first.' : '';
}
