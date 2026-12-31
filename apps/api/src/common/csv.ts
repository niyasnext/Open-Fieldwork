/** Excel reads a file as UTF-8 only if it starts with this byte order mark. */
const BYTE_ORDER_MARK = '\uFEFF';
/** Text that a spreadsheet would run as a formula. */
const formula = /^[\s\u0000-\u001f]*[=+@-]/;
const plainNumber = /^-?\d+(\.\d+)?$/;

type Rows = readonly (readonly unknown[])[];

function cell(value: unknown, keepNumbers: boolean) {
  const text =
    value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const safe = formula.test(text) && !(keepNumbers && plainNumber.test(text)) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

/**
 * One cell of a CSV file. A plain number (such as -25.00) is data, not a formula; anything else that could start a
 * formula gets an apostrophe in front, so that opening the file never runs what somebody typed into a name or a note.
 */
export const csvCell = (value: unknown) => cell(value, true);
/** A cell read back from such a file, without the apostrophe that kept it from being a formula. */
export const unguard = (value: string) => (value[0] === "'" && formula.test(value.slice(1)) ? value.slice(1) : value);

/** Rows as CSV lines without the byte order mark, as the products and services export has always been. */
export function csvLines(rows: Rows, keepNumbers = true): string {
  return rows.map((row) => row.map((value) => cell(value, keepNumbers)).join(',')).join('\r\n') + '\r\n';
}

/**
 * Rows as a CSV file to download and open in a spreadsheet. `negativeNumbersAsText` puts the apostrophe before negative
 * numbers too; only the expense export does that, and people may rely on it.
 */
export function csvFile(rows: Rows, { negativeNumbersAsText = false } = {}): string {
  return BYTE_ORDER_MARK + csvLines(rows, !negativeNumbersAsText);
}
