// What the catalog import dialog shows. Pure helpers.
export type CatalogImportItem = {
  line: number;
  status: 'NEW' | 'UPDATE' | 'UNCHANGED' | 'SKIPPED' | 'INVALID';
  name: string | null;
  errors: string[];
  changes: string[];
  /** The price read from the file (null for an invalid row), and the price of the item it matches. */
  unitPriceCents: number | null;
  currentUnitPriceCents: number | null;
};
export type CatalogImportPreview = {
  summary: { rows: number; invalid: number; new: number; update: number; unchanged: number; skipped: number };
  problems: string[];
  ignored: string[];
  items: CatalogImportItem[];
  previewToken: string;
};
export type CatalogImportResult = { created: number; updated: number; unchanged: number; skipped: number };

export const catalogStatusLabels: Record<CatalogImportItem['status'], string> = {
  NEW: 'New item',
  UPDATE: 'Updates the existing item',
  UNCHANGED: 'Already the same',
  SKIPPED: 'Exists; not updated',
  INVALID: 'Invalid',
};
const fieldLabels: Record<string, string> = {
  description: 'description',
  type: 'category',
  unitPriceCents: 'unit price',
  unitCostCents: 'unit cost',
  taxable: 'taxable',
  active: 'active',
  bookable: 'bookable',
  bookingMinutes: 'duration',
  allowQuantity: 'quantity enabled',
  minQuantity: 'minimum quantity',
  maxQuantity: 'maximum quantity',
};
export const changeList = (changes: string[]) => changes.map((field) => fieldLabels[field] ?? field).join(', ');

/** What the import button will do, or null when nothing would change. */
export function importAction(summary: CatalogImportPreview['summary']) {
  const parts = [
    summary.new ? `${summary.new} new ${summary.new === 1 ? 'item' : 'items'}` : '',
    summary.update ? `${summary.update} ${summary.update === 1 ? 'update' : 'updates'}` : '',
  ].filter(Boolean);
  return parts.length ? `Import ${parts.join(' and ')}` : null;
}

/** Sample file: the headings and a bookable service and a product. */
export const catalogSampleCsv =
  [
    'Name,Description,Unit Price,Unit Cost,Taxable,Category,Active,Bookable,Duration mins,Quantity enabled,Minimum quantity,Maximum quantity',
    'Lawn mowing,Front and back lawns,45.00,12.00,TRUE,Service,TRUE,TRUE,60,FALSE,1,1',
    'Mulch (bag),Hardwood mulch,8.50,5.25,TRUE,Product,TRUE,FALSE,,TRUE,1,10',
  ].join('\r\n') + '\r\n';
