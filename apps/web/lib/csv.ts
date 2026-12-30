/** Excel reads a file as UTF-8 only if it starts with this byte order mark. */
const BYTE_ORDER_MARK = '\uFEFF';
/** Text that a spreadsheet would run as a formula. */
const formula = /^[\s\u0000-\u001f]*[=+@-]/;
const plainNumber = /^-?\d+(\.\d+)?$/;

function cell(value: string | number) {
  const text = String(value);
  const safe = formula.test(text) && !plainNumber.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

/**
 * Rows as a CSV file to download and open in a spreadsheet, for lists that are already in the browser. The rules are
 * those of the API's files (apps/api/src/common/csv.ts): a plain number such as -25.5 stays a number, and any other
 * text that could start a formula gets an apostrophe in front.
 */
export function csvFile(rows: readonly (readonly (string | number)[])[]): string {
  return BYTE_ORDER_MARK + rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
