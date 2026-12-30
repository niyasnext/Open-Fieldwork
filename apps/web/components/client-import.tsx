'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, Download, FileUp, Pencil } from 'lucide-react';
import { money, save } from '@/lib/api';
import {
  columnSamples,
  filterItems,
  propertyLabels,
  readSpreadsheet,
  reviewFilters,
  sampleCsv,
  statusLabels,
  suggestMapping,
  summaryLine,
  targetGroups,
  targetLabel,
  type ImportItem,
  type ImportPreview,
  type ImportResult,
  type ImportTarget,
  type ReviewFilter,
  type Spreadsheet,
} from '@/lib/client-import';
import { Button, ErrorMessage, Modal, Select } from './ui';

type Step = 'upload' | 'map' | 'review' | 'done';
const pageSize = 50;

/** Clients → Import clients, for administrators. */
export function ClientImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [sheet, setSheet] = useState<Spreadsheet | null>(null);
  const [mapping, setMapping] = useState<ImportTarget[]>([]);
  const [notes, setNotes] = useState<(string | null)[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [skipInvalid, setSkipInvalid] = useState(false);

  async function choose(file: File | undefined) {
    if (!file) return;
    setError('');
    const { sheet: read, problem } = readSpreadsheet(file.name, await file.text(), file.size);
    if (problem || !read) {
      setError(problem ?? 'The file could not be read.');
      return;
    }
    const suggested = suggestMapping(read.headers);
    setFileName(file.name);
    setSheet(read);
    setMapping(suggested.map((item) => item.target));
    setNotes(suggested.map((item) => item.note));
    setStep('map');
  }
  async function review(next = sheet) {
    if (!next) return;
    setError('');
    setBusy(true);
    try {
      setPreview(
        await save<ImportPreview>('client-imports/preview', { headers: next.headers, rows: next.rows, mapping }),
      );
      setSkipInvalid(false);
      setStep('review');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The file could not be checked.');
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    if (!sheet || !preview) return;
    setError('');
    setBusy(true);
    try {
      const done = await save<ImportResult>('client-imports', {
        headers: sheet.headers,
        rows: sheet.rows,
        mapping,
        previewToken: preview.previewToken,
        ...(skipInvalid ? { skipInvalid: true } : {}),
      });
      setResult(done);
      setStep('done');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The import failed; nothing was imported.');
    } finally {
      setBusy(false);
    }
  }
  const sample = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([sampleCsv], { type: 'text/csv' }));
    link.download = 'open-fieldwork-client-import-sample.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const finish = () => {
    if (result)
      onDone(
        `Imported ${summaryLine({ newClients: result.clients, newProperties: result.properties, existingClients: result.existingClients })}.`,
      );
    else onClose();
  };

  const titles: Record<Step, string> = {
    upload: 'Import clients',
    map: 'Match your columns',
    review: 'Review the import',
    done: 'Import complete',
  };
  return (
    <Modal
      title={titles[step]}
      subtitle={step === 'upload' ? 'Add many clients at once from a CSV, TSV or PSV spreadsheet.' : fileName}
      onClose={step === 'done' ? finish : onClose}
      wide
    >
      <ol className="import-steps" aria-label="Import steps">
        {(['upload', 'map', 'review', 'done'] as Step[]).map((item, index) => (
          <li key={item} className={item === step ? 'current' : ''} aria-current={item === step ? 'step' : undefined}>
            {index + 1}. {['Upload', 'Match columns', 'Review', 'Done'][index]}
          </li>
        ))}
      </ol>
      {error && <ErrorMessage message={error} />}
      {step === 'upload' && (
        <div className="import-upload">
          <label className="import-drop">
            <FileUp size={26} />
            <strong>Choose a spreadsheet</strong>
            <span>CSV, TSV or PSV, up to 2.5 MB (about 5,000 rows). The first row holds the column headings.</span>
            <input
              type="file"
              accept=".csv,.tsv,.psv,.txt,text/csv,text/tab-separated-values"
              onChange={(event) => void choose(event.target.files?.[0])}
            />
          </label>
          <ul className="import-tips">
            <li>
              One row per client. For a client with several properties, repeat the client on one row per property with
              the same name and email (or phone).
            </li>
            <li>
              Rows for a client already in Open Fieldwork (same name and email or phone) add only the new properties;
              the client is not changed.
            </li>
            <li>A row without a street creates no property. Lead sources must already exist; new tags are created.</li>
          </ul>
          <Button variant="secondary" onClick={sample}>
            <Download size={15} />
            Download a sample file
          </Button>
        </div>
      )}
      {step === 'map' && sheet && (
        <>
          <p className="muted">
            Open Fieldwork matched the headings it recognised. Check each column and choose another field, add it as a
            client text field, or ignore it. {sheet.rows.length.toLocaleString('en-US')} rows.
          </p>
          <div className="table-scroll">
            <table className="import-mapping">
              <thead>
                <tr>
                  <th scope="col">Column heading</th>
                  <th scope="col">Sample values</th>
                  <th scope="col">Import as</th>
                </tr>
              </thead>
              <tbody>
                {sheet.headers.map((header, index) => (
                  <tr key={index}>
                    <td>
                      <strong>{header || `Column ${index + 1}`}</strong>
                    </td>
                    <td className="import-samples">
                      {columnSamples(sheet, index).join(' · ') || <span className="muted">Empty</span>}
                    </td>
                    <td>
                      <Select
                        aria-label={`Import ${header || `column ${index + 1}`} as`}
                        value={mapping[index]}
                        onChange={(event) => {
                          const next = [...mapping];
                          next[index] = event.target.value as ImportTarget;
                          setMapping(next);
                        }}
                      >
                        <option value="ignore">{targetLabel('ignore')}</option>
                        {targetGroups.map((group) => (
                          <optgroup key={group.label} label={group.label}>
                            {group.targets.map(([target, label]) => (
                              <option
                                key={target}
                                value={target}
                                disabled={target !== mapping[index] && mapping.includes(target)}
                              >
                                {label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                        <option value="customField" disabled={!header.trim()}>
                          {targetLabel('customField')}
                        </option>
                      </Select>
                      {notes[index] && mapping[index] === 'ignore' && (
                        <small className="cell-note">{notes[index]}</small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="form-footer">
            <Button
              variant="secondary"
              onClick={() => {
                setStep('upload');
                setError('');
              }}
            >
              <ArrowLeft size={15} />
              Choose another file
            </Button>
            <Button busy={busy} onClick={() => void review()}>
              Continue
            </Button>
          </div>
        </>
      )}
      {step === 'review' && sheet && preview && (
        <ImportReview
          sheet={sheet}
          preview={preview}
          busy={busy}
          skipInvalid={skipInvalid}
          setSkipInvalid={setSkipInvalid}
          onBack={() => {
            setStep('map');
            setError('');
          }}
          onEdit={(line, cells) => {
            const rows = [...sheet.rows];
            rows[line - 2] = cells;
            const next = { ...sheet, rows };
            setSheet(next);
            void review(next);
          }}
          onImport={() => void run()}
        />
      )}
      {step === 'done' && result && (
        <div className="import-result" role="status">
          <Check size={22} />
          <p>
            <strong>
              Imported{' '}
              {summaryLine({
                newClients: result.clients,
                newProperties: result.properties,
                existingClients: result.existingClients,
              })}
              .
            </strong>
          </p>
          <ul>
            <li>
              {result.importedRows.toLocaleString('en-US')} of {result.rows.toLocaleString('en-US')} rows imported
              {result.skippedRows
                ? `; ${result.skippedRows.toLocaleString('en-US')} invalid ${result.skippedRows === 1 ? 'row' : 'rows'} skipped`
                : ''}
              .
            </li>
            {!!result.duplicateProperties && (
              <li>
                {result.duplicateProperties === 1
                  ? '1 repeated property was'
                  : `${result.duplicateProperties.toLocaleString('en-US')} repeated properties were`}{' '}
                not added again.
              </li>
            )}
            {!!result.tags && <li>{result.tags === 1 ? '1 new tag' : `${result.tags} new tags`} created.</li>}
            {!!result.customFields && (
              <li>
                {result.customFields === 1
                  ? '1 new client text field'
                  : `${result.customFields} new client text fields`}{' '}
                created.
              </li>
            )}
          </ul>
          <div className="form-footer">
            <Button onClick={finish}>Done</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ImportReview({
  sheet,
  preview,
  busy,
  skipInvalid,
  setSkipInvalid,
  onBack,
  onEdit,
  onImport,
}: {
  sheet: Spreadsheet;
  preview: ImportPreview;
  busy: boolean;
  skipInvalid: boolean;
  setSkipInvalid: (value: boolean) => void;
  onBack: () => void;
  onEdit: (line: number, cells: string[]) => void;
  onImport: () => void;
}) {
  const { summary } = preview;
  const [chosen, setFilter] = useState<ReviewFilter>(summary.invalid ? 'invalid' : 'all');
  // Once every row is fixed, the Invalid view falls back to all rows.
  const filter: ReviewFilter = chosen === 'invalid' && !summary.invalid ? 'all' : chosen;
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<ImportItem | null>(null);
  const items = useMemo(() => filterItems(preview.items, filter), [preview.items, filter]);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const shown = items.slice(page * pageSize, page * pageSize + pageSize);
  const blocked =
    !!preview.columnErrors.length ||
    (!!summary.invalid && !skipInvalid) ||
    (!summary.newClients && !summary.newProperties) ||
    summary.valid === 0;
  return (
    <>
      <div className="import-summary">
        <div>
          <small>Rows</small>
          <strong>{summary.rows.toLocaleString('en-US')}</strong>
        </div>
        <div className={summary.invalid ? 'invalid' : ''}>
          <small>Invalid</small>
          <strong>{summary.invalid.toLocaleString('en-US')}</strong>
        </div>
        <div>
          <small>New clients</small>
          <strong>{summary.newClients.toLocaleString('en-US')}</strong>
        </div>
        <div>
          <small>New properties</small>
          <strong>{summary.newProperties.toLocaleString('en-US')}</strong>
        </div>
        <div>
          <small>Already in Open Fieldwork</small>
          <strong>{summary.existingClients.toLocaleString('en-US')}</strong>
        </div>
        {!!summary.openingBalances && (
          <div>
            <small>Opening balances</small>
            <strong>{summary.openingBalances.toLocaleString('en-US')}</strong>
            <small className="cell-note">
              {money(summary.openingBalanceCents ?? 0)} owed, set as each new client's initial balance
            </small>
          </div>
        )}
      </div>
      {preview.columnErrors.map((issue) => (
        <ErrorMessage key={issue.column} message={`${issue.column}: ${issue.message}`} />
      ))}
      {(!!summary.newTags.length || !!summary.newCustomFields.length) && (
        <p className="muted">
          {summary.newTags.length ? `New tags: ${summary.newTags.join(', ')}. ` : ''}
          {summary.newCustomFields.length ? `New client text fields: ${summary.newCustomFields.join(', ')}.` : ''}
        </p>
      )}
      <div className="import-filter">
        <label>
          Show
          <Select
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value as ReviewFilter);
              setPage(0);
            }}
          >
            {reviewFilters.map(([value, label]) => (
              <option key={value} value={value}>
                {label} ({filterItems(preview.items, value).length})
              </option>
            ))}
          </Select>
        </label>
      </div>
      {editing ? (
        <RowEditor
          sheet={sheet}
          item={editing}
          onCancel={() => setEditing(null)}
          onSave={(cells) => {
            setEditing(null);
            onEdit(editing.line, cells);
          }}
        />
      ) : (
        <>
          <div className="table-scroll">
            <table className="import-review">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Client</th>
                  <th scope="col">Property</th>
                  <th scope="col">Result</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {shown.map((item) => (
                  <tr key={item.line} className={item.status === 'INVALID' ? 'invalid-row' : undefined}>
                    <td>{item.line}</td>
                    <td>
                      <strong>{item.name ?? '—'}</strong>
                      {(item.email || item.phone) && (
                        <small className="cell-note">{[item.email, item.phone].filter(Boolean).join(' · ')}</small>
                      )}
                    </td>
                    <td>
                      {item.address ?? <span className="muted">No property</span>}
                      {item.address && item.status !== 'INVALID' && (
                        <small className="cell-note">{propertyLabels[item.property]}</small>
                      )}
                    </td>
                    <td>
                      <span className={`import-status ${item.status.toLowerCase()}`}>{statusLabels[item.status]}</span>
                      {item.errors.map((issue, index) => (
                        <small key={`e${index}`} className="import-error">
                          <AlertTriangle size={11} />
                          {issue.column ? `${issue.column}: ` : ''}
                          {issue.message}
                        </small>
                      ))}
                      {item.warnings.map((warning, index) => (
                        <small key={`w${index}`} className="cell-note">
                          {warning}
                        </small>
                      ))}
                    </td>
                    <td>
                      <Button variant="ghost" aria-label={`Edit row ${item.line}`} onClick={() => setEditing(item)}>
                        <Pencil size={13} />
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!shown.length && <p className="muted">No rows match this filter.</p>}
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
      {!!summary.invalid && (
        <label className="inline-checkbox">
          <input type="checkbox" checked={skipInvalid} onChange={(event) => setSkipInvalid(event.target.checked)} />
          Import only the valid rows ({summary.invalid.toLocaleString('en-US')} invalid{' '}
          {summary.invalid === 1 ? 'row is' : 'rows are'} skipped)
        </label>
      )}
      <div className="form-footer">
        <Button variant="secondary" onClick={onBack}>
          <ArrowLeft size={15} />
          Back to columns
        </Button>
        <Button busy={busy} disabled={blocked || !!editing} onClick={onImport}>
          {!summary.newClients && !summary.newProperties ? 'Nothing new to import' : `Import ${summaryLine(summary)}`}
        </Button>
      </div>
    </>
  );
}

/** Fix a row's cells, then the import is checked again. */
function RowEditor({
  sheet,
  item,
  onCancel,
  onSave,
}: {
  sheet: Spreadsheet;
  item: ImportItem;
  onCancel: () => void;
  onSave: (cells: string[]) => void;
}) {
  const [cells, setCells] = useState(sheet.rows[item.line - 2]);
  return (
    <form
      className="import-row-editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(cells);
      }}
    >
      <h3>Row {item.line}</h3>
      {item.errors.map((issue, index) => (
        <p key={index} className="import-error">
          <AlertTriangle size={12} />
          {issue.column ? `${issue.column}: ` : ''}
          {issue.message}
        </p>
      ))}
      <div className="import-row-fields">
        {sheet.headers.map((header, index) => (
          <label key={index}>
            {header || `Column ${index + 1}`}
            <input
              value={cells[index] ?? ''}
              onChange={(event) => {
                const next = [...cells];
                next[index] = event.target.value;
                setCells(next);
              }}
            />
          </label>
        ))}
      </div>
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save and check again</Button>
      </div>
    </form>
  );
}
