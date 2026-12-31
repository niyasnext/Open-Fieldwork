'use client';

import { useState } from 'react';
import { AlertTriangle, Download, FileUp } from 'lucide-react';
import { money, save } from '@/lib/api';
import { readSpreadsheet, type Spreadsheet } from '@/lib/client-import';
import {
  catalogSampleCsv,
  catalogStatusLabels,
  changeList,
  importAction,
  type CatalogImportPreview,
  type CatalogImportResult,
} from '@/lib/catalog-transfer';
import { Button, ErrorMessage, Modal } from './ui';

const pageSize = 50;
const download = (blob: Blob, name: string) => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
};

/** Download the catalog as CSV in the import format. */
export async function exportCatalog() {
  const response = await fetch('/api/v1/products/export.csv', { credentials: 'same-origin' });
  if (!response.ok) throw new Error('The catalog could not be exported.');
  download(await response.blob(), 'products-and-services.csv');
}

/** Import products and services from CSV; re-importing can update existing items of the same name. */
export function CatalogImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [sheet, setSheet] = useState<Spreadsheet | null>(null);
  const [fileName, setFileName] = useState('');
  const [updateExisting, setUpdateExisting] = useState(false);
  const [preview, setPreview] = useState<CatalogImportPreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);

  async function check(next: Spreadsheet, update: boolean) {
    setError('');
    setBusy(true);
    try {
      setPreview(
        await save<CatalogImportPreview>('products/import/preview', {
          headers: next.headers,
          rows: next.rows,
          updateExisting: update,
        }),
      );
      setPage(0);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The file could not be checked.');
    } finally {
      setBusy(false);
    }
  }
  async function choose(file: File | undefined) {
    if (!file) return;
    const { sheet: read, problem } = readSpreadsheet(file.name, await file.text(), file.size);
    if (problem || !read) {
      setError(problem ?? 'The file could not be read.');
      return;
    }
    setFileName(file.name);
    setSheet(read);
    void check(read, updateExisting);
  }
  async function run() {
    if (!sheet || !preview) return;
    setError('');
    setBusy(true);
    try {
      const done = await save<CatalogImportResult>('products/import', {
        headers: sheet.headers,
        rows: sheet.rows,
        updateExisting,
        previewToken: preview.previewToken,
      });
      onDone(
        `Catalog imported: ${done.created} new, ${done.updated} updated${done.unchanged ? `, ${done.unchanged} already the same` : ''}${done.skipped ? `, ${done.skipped} existing not updated` : ''}.`,
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The import failed; nothing was changed.');
    } finally {
      setBusy(false);
    }
  }
  const action = preview ? importAction(preview.summary) : null;
  const blocked = !preview || !!preview.problems.length || !!preview.summary.invalid || !action;
  const shown = preview?.items.slice(page * pageSize, page * pageSize + pageSize) ?? [];
  const pages = preview ? Math.max(1, Math.ceil(preview.items.length / pageSize)) : 1;
  return (
    <Modal
      title="Import products and services"
      subtitle={
        fileName ||
        'A CSV file with the headings Name, Description, Unit Price, Unit Cost, Taxable, Category and Active, and optionally Bookable, Duration mins, Quantity enabled, Minimum quantity and Maximum quantity.'
      }
      onClose={onClose}
      wide
    >
      {error && <ErrorMessage message={error} />}
      <div className="import-upload">
        <label className="import-drop">
          <FileUp size={24} />
          <strong>{sheet ? 'Choose another file' : 'Choose a CSV file'}</strong>
          <span>
            Up to 2.5 MB. Prices are plain numbers like 1250.50 (no currency symbol). Taxable blank means taxable;
            Category blank means Product. Columns left out of the file and blank online booking cells keep the item's
            values.
          </span>
          <input
            type="file"
            accept=".csv,.tsv,.txt,text/csv"
            onChange={(event) => void choose(event.target.files?.[0])}
          />
        </label>
        <label className="inline-checkbox">
          <input
            type="checkbox"
            checked={updateExisting}
            onChange={(event) => {
              setUpdateExisting(event.target.checked);
              if (sheet) void check(sheet, event.target.checked);
            }}
          />
          Update existing items (overwrite items with the same name)
        </label>
        {!sheet && (
          <Button
            variant="secondary"
            onClick={() =>
              download(new Blob([catalogSampleCsv], { type: 'text/csv' }), 'products-and-services-sample.csv')
            }
          >
            <Download size={15} />
            Download a sample file
          </Button>
        )}
      </div>
      {preview && (
        <>
          <div className="import-summary">
            <div>
              <small>Rows</small>
              <strong>{preview.summary.rows}</strong>
            </div>
            <div className={preview.summary.invalid ? 'invalid' : ''}>
              <small>Invalid</small>
              <strong>{preview.summary.invalid}</strong>
            </div>
            <div>
              <small>New</small>
              <strong>{preview.summary.new}</strong>
            </div>
            <div>
              <small>Updates</small>
              <strong>{preview.summary.update}</strong>
            </div>
            <div>
              <small>Unchanged</small>
              <strong>{preview.summary.unchanged}</strong>
            </div>
            {!!preview.summary.skipped && (
              <div>
                <small>Exists, not updated</small>
                <strong>{preview.summary.skipped}</strong>
              </div>
            )}
          </div>
          {preview.problems.map((problem) => (
            <ErrorMessage key={problem} message={problem} />
          ))}
          {!!preview.ignored.length && <p className="muted">Not imported: {preview.ignored.join(', ')}.</p>}
          {!!preview.summary.skipped && (
            <p className="muted">
              {preview.summary.skipped} {preview.summary.skipped === 1 ? 'item is' : 'items are'} already in the catalog
              with other values. Tick Update existing items to overwrite them.
            </p>
          )}
          {!!preview.items.length && (
            <div className="table-scroll">
              <table className="import-review">
                <thead>
                  <tr>
                    <th scope="col">Row</th>
                    <th scope="col">Item</th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((item) => (
                    <tr key={item.line} className={item.status === 'INVALID' ? 'invalid-row' : undefined}>
                      <td>{item.line}</td>
                      <td>
                        <strong>{item.name ?? '—'}</strong>
                        {item.unitPriceCents !== null && (
                          <small className="cell-note">
                            {money(item.unitPriceCents)}
                            {item.changes.includes('unitPriceCents') && ` (now ${money(item.currentUnitPriceCents)})`}
                          </small>
                        )}
                      </td>
                      <td>
                        <span className={`import-status ${item.status === 'INVALID' ? 'invalid' : ''}`}>
                          {catalogStatusLabels[item.status]}
                        </span>
                        {!!item.changes.length && item.status !== 'UNCHANGED' && (
                          <small className="cell-note">Changes: {changeList(item.changes)}</small>
                        )}
                        {item.errors.map((message) => (
                          <small key={message} className="import-error">
                            <AlertTriangle size={11} />
                            {message}
                          </small>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="directory-pagination">
              <Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span>
                Page {page + 1} of {pages}
              </span>
              <Button variant="secondary" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      )}
      <div className="form-footer">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={busy} disabled={blocked} onClick={() => void run()}>
          {!preview
            ? 'Import'
            : preview.summary.invalid || preview.problems.length
              ? 'Fix the invalid rows first'
              : (action ?? 'Nothing to import')}
        </Button>
      </div>
    </Modal>
  );
}
