'use client';

import { RemoveFileButton } from './file-removal';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, ExternalLink, Grid2x2, List, Upload } from 'lucide-react';
import { api, date, reachServer, save, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  addedOptions,
  chosenSummary,
  downloadName,
  downloadRequest,
  fileKey,
  fileSize,
  fileType,
  filterFiles,
  filtering,
  MAX_DOWNLOAD_FILES,
  noFilters,
  previewPath,
  propertyOptions,
  savePath,
  sourceHref,
  sourceLabel,
  sourceOptions,
  stepFile,
  typeOptions,
  uploadProblem,
  type ClientFile,
  type ClientFiles as ClientFileList,
  type FileFilters,
  removalPath,
} from '@/lib/client-files';
import { attachmentAccept, previewKind, uploadType } from '@/lib/file-types';
import { FileIcon, FilePreview } from './file-preview';
import { Button, Empty, ErrorMessage, Loading, Modal, SearchField, SectionTitle, Select } from './ui';

const PAGE = 24;
const when = (value: string) => `${date(value)} · ${time(value)}`;

/** A short-lived private address for the file, asked for when it is needed. */
function useFileUrl(file: ClientFile | null, wanted: boolean) {
  const [url, setUrl] = useState<{ id: string; url: string } | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    if (!file || !wanted) return;
    let cancelled = false;
    void api<{ url: string }>(previewPath(file))
      .then((result) => {
        if (!cancelled) {
          setUrl({ id: file.id, url: result.url });
          setFailed('');
        }
      })
      .catch((error) => {
        if (!cancelled) setFailed(error instanceof Error ? error.message : 'Unable to open this file.');
      });
    return () => {
      cancelled = true;
    };
  }, [file, wanted]);
  return { url: url && file && url.id === file.id ? url.url : null, failed };
}

/** An image thumbnail loads once it scrolls into view; a PDF shows its icon. */
export function FileThumb({ file }: { file: ClientFile }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const image = fileType(file) === 'IMAGE';
  useEffect(() => {
    if (!image || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [image]);
  const { url } = useFileUrl(file, image && visible);
  return (
    <span ref={ref} className={`file-thumb ${image ? 'image' : 'document'}`}>
      {image ? (
        url ? (
          <img src={url} alt="" loading="lazy" />
        ) : null
      ) : (
        <FileIcon contentType={file.contentType} size={30} />
      )}
    </span>
  );
}

/**
 * Every file of the client in one read-only gallery, from the client itself, its jobs and the images answering its
 * checklists. Office users can add files to the client.
 */
export function ClientFilesCard({
  clientId,
  clientName,
  canUpload,
  refresh,
  notify,
}: {
  clientId: string;
  clientName: string;
  canUpload: boolean;
  refresh: number;
  notify: (message: string) => void;
}) {
  const resource = useResource<ClientFileList>(`clients/${clientId}/files`, refresh);
  const [filters, setFilters] = useState<FileFilters>(noFilters);
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const all = useMemo(() => resource.data?.items ?? [], [resource.data]);
  const files = useMemo(() => filterFiles(all, filters, new Date()), [all, filters]);
  const properties = useMemo(() => propertyOptions(all), [all]);
  const change = (patch: Partial<FileFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setShown(PAGE);
  };
  const current = open ? (files.find((file) => file.id === open) ?? null) : null;
  // Several files are chosen and saved together as one ZIP.
  const [chosen, setChosen] = useState<string[]>([]),
    [downloading, setDownloading] = useState(false);
  const toggle = (file: ClientFile) =>
    setChosen((keys) =>
      keys.includes(fileKey(file)) ? keys.filter((key) => key !== fileKey(file)) : [...keys, fileKey(file)],
    );
  const chosenListed = chosen.filter((key) => all.some((file) => fileKey(file) === key));
  async function downloadChosen() {
    setError('');
    const request = downloadRequest(all, chosenListed);
    if (!('body' in request)) {
      setError(request.error ?? 'Choose at least one file.');
      return;
    }
    setDownloading(true);
    try {
      const response = await reachServer(`/api/v1/clients/${encodeURIComponent(clientId)}/files/download`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/zip' },
        body: JSON.stringify(request.body),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string | string[] } | null;
        throw new Error(
          Array.isArray(body?.message)
            ? body.message.join('. ')
            : body?.message || `Download failed (${response.status}).`,
        );
      }
      if (!response.headers.get('Content-Type')?.includes('application/zip'))
        throw new Error('The server did not return the expected file.');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = downloadName(response.headers.get('Content-Disposition'));
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(
        chosenListed.length === 1
          ? 'Downloading 1 file as a ZIP.'
          : `Downloading ${chosenListed.length} files as a ZIP.`,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  }

  async function upload(chosen: File[]) {
    setError('');
    const problem = chosen.map(uploadProblem).find(Boolean);
    if (problem) {
      setError(problem);
      return;
    }
    setUploading(true);
    let added = 0;
    try {
      for (const file of chosen) {
        // The type comes from the extension, the same one the upload address was signed for.
        const contentType = uploadType(file) ?? file.type;
        const intent = await save<{ id: string; uploadUrl: string }>(`clients/${clientId}/attachments`, {
          fileName: file.name.slice(0, 200),
          contentType,
          size: file.size,
        });
        const put = await reachServer(intent.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: file,
        });
        if (!put.ok) throw new Error(`${file.name} could not be uploaded. Try again.`);
        await save(`attachments/${intent.id}/complete`, {});
        added++;
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to upload the file.');
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
      if (added) notify(added === 1 ? 'File added to the client.' : `${added} files added to the client.`);
    }
  }

  return (
    <section className="card client-files">
      <SectionTitle
        title="Files and media"
        description="Files on this client, their jobs, their notes and their checklist images, newest first."
        action={
          canUpload && (
            <>
              <input
                ref={input}
                type="file"
                multiple
                hidden
                accept={attachmentAccept}
                onChange={(event) => void upload([...(event.target.files ?? [])])}
              />
              <Button variant="secondary" busy={uploading} onClick={() => input.current?.click()}>
                <Upload size={15} />
                Add files
              </Button>
            </>
          )
        }
      />
      {error && <ErrorMessage message={error} />}
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !all.length ? (
        <Empty
          title="No files yet"
          text={
            canUpload
              ? 'Add plans, photos and documents for this client. Files on their jobs and checklist images appear here too.'
              : 'Files on this client, their jobs and their checklist images will appear here.'
          }
        />
      ) : (
        <>
          <div className="files-toolbar">
            <h3>
              All files{' '}
              <span className="count">
                {filtering(filters) ? `${files.length} of ${all.length}` : all.length}
                {resource.data?.hasMore ? '+' : ''}
              </span>
            </h3>
            <div className="files-selection" role="group" aria-label="Download several files">
              {chosenListed.length ? (
                <>
                  <span role="status">{chosenSummary(all, chosenListed)}</span>
                  <Button busy={downloading} onClick={() => void downloadChosen()}>
                    <Download size={15} />
                    Download ZIP
                  </Button>
                  <Button variant="ghost" disabled={downloading} onClick={() => setChosen([])}>
                    Clear
                  </Button>
                </>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => setChosen(files.slice(0, Math.min(shown, MAX_DOWNLOAD_FILES)).map(fileKey))}
                >
                  Select shown{files.length > MAX_DOWNLOAD_FILES ? ` (first ${MAX_DOWNLOAD_FILES})` : ''}
                </Button>
              )}
            </div>
            <div className="view-toggle" role="group" aria-label="File view">
              <button
                type="button"
                aria-pressed={view === 'grid'}
                aria-label="Grid view"
                onClick={() => setView('grid')}
              >
                <Grid2x2 size={15} />
              </button>
              <button
                type="button"
                aria-pressed={view === 'list'}
                aria-label="List view"
                onClick={() => setView('list')}
              >
                <List size={15} />
              </button>
            </div>
          </div>
          <div className="files-filters">
            <SearchField value={filters.search} onChange={(search) => change({ search })} placeholder="Search files" />
            <Select
              aria-label="Source"
              value={filters.source}
              onChange={(event) => change({ source: event.target.value as FileFilters['source'] })}
            >
              {sourceOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <Select
              aria-label="File type"
              value={filters.type}
              onChange={(event) => change({ type: event.target.value as FileFilters['type'] })}
            >
              {typeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {properties.length > 0 && (
              <Select
                aria-label="Property"
                value={filters.propertyId}
                onChange={(event) => change({ propertyId: event.target.value })}
              >
                <option value="">All properties</option>
                {properties.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name || property.address}
                  </option>
                ))}
              </Select>
            )}
            <Select
              aria-label="Added"
              value={filters.added}
              onChange={(event) => change({ added: event.target.value as FileFilters['added'] })}
            >
              {addedOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {filtering(filters) && (
              <Button variant="ghost" onClick={() => change(noFilters)}>
                Clear filters
              </Button>
            )}
          </div>
          {!files.length ? (
            <Empty title="No files match" text="Try another search or filter." />
          ) : view === 'grid' ? (
            <div className="files-grid">
              {files.slice(0, shown).map((file) => (
                <div
                  key={fileKey(file)}
                  className={`file-tile-wrap${chosen.includes(fileKey(file)) ? ' is-chosen' : ''}`}
                >
                  <label className="file-pick">
                    <input
                      type="checkbox"
                      checked={chosen.includes(fileKey(file))}
                      onChange={() => toggle(file)}
                      aria-label={`Select ${file.fileName}`}
                    />
                  </label>
                  <button
                    type="button"
                    className="file-tile"
                    onClick={() => setOpen(file.id)}
                    aria-label={`Open ${file.fileName}`}
                  >
                    <FileThumb file={file} />
                    <strong>{file.fileName}</strong>
                    <small>{sourceLabel(file)}</small>
                    <small>{date(file.addedAt)}</small>
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="table-scroll">
              <table className="files-table">
                <thead>
                  <tr>
                    <th scope="col" className="file-pick-cell">
                      <span className="sr-only">Select</span>
                    </th>
                    <th scope="col">Name</th>
                    <th scope="col">Source</th>
                    <th scope="col">Property</th>
                    <th scope="col">Added</th>
                    <th scope="col">Added by</th>
                    <th scope="col" className="numeric">
                      Size
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {files.slice(0, shown).map((file) => (
                    <tr key={fileKey(file)}>
                      <td className="file-pick-cell">
                        <input
                          type="checkbox"
                          checked={chosen.includes(fileKey(file))}
                          onChange={() => toggle(file)}
                          aria-label={`Select ${file.fileName}`}
                        />
                      </td>
                      <td>
                        <button type="button" className="link-button" onClick={() => setOpen(file.id)}>
                          {file.fileName}
                        </button>
                      </td>
                      <td>{sourceLabel(file)}</td>
                      <td>{file.property ? file.property.name || file.property.address : '—'}</td>
                      <td>{when(file.addedAt)}</td>
                      <td>{file.addedBy ?? '—'}</td>
                      <td className="numeric">{fileSize(file.size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {files.length > shown && (
            <div className="files-more">
              <Button variant="secondary" onClick={() => setShown((count) => count + PAGE)}>
                Show more
              </Button>
            </div>
          )}
          {resource.data?.hasMore && <p className="muted files-note">Showing the newest 500 files.</p>}
        </>
      )}
      {current && (
        <FileViewer
          file={current}
          files={files}
          clientName={clientName}
          removePath={canUpload ? removalPath(current, clientId) : null}
          onRemoved={() => {
            setOpen(null);
            notify('File removed. It is kept in the record.');
            resource.reload();
          }}
          onStep={(step) => setOpen(stepFile(files, current.id, step)?.id ?? null)}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  );
}

/** The larger view: the image or an inline PDF, where and when it was added and by whom, and download. */
function FileViewer({
  file,
  files,
  clientName,
  removePath,
  onRemoved,
  onStep,
  onClose,
}: {
  file: ClientFile;
  files: ClientFile[];
  clientName: string;
  removePath?: string | null;
  onRemoved?: () => void;
  onStep: (step: 1 | -1) => void;
  onClose: () => void;
}) {
  const { url, failed } = useFileUrl(file, true);
  const [error, setError] = useState('');
  const href = sourceHref(file);
  async function download() {
    setError('');
    try {
      window.location.assign((await api<{ url: string }>(savePath(file))).url);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to download.');
    }
  }
  return (
    <Modal title={file.fileName} subtitle={sourceLabel(file)} onClose={onClose} wide>
      <div className="file-viewer">
        <div className="file-preview">
          {failed ? (
            <ErrorMessage message={failed} />
          ) : !url ? (
            <Loading />
          ) : (
            <FilePreview url={url} fileName={file.fileName} contentType={file.contentType} />
          )}
        </div>
        <dl className="file-meta">
          <div>
            <dt>Client</dt>
            <dd>{clientName}</dd>
          </div>
          <div>
            <dt>Source</dt>
            <dd>{href ? <Link href={href}>{sourceLabel(file)}</Link> : sourceLabel(file)}</dd>
          </div>
          <div>
            <dt>Added</dt>
            <dd>
              {when(file.addedAt)}
              {file.property ? ` · ${file.property.address}` : ''}
            </dd>
          </div>
          <div>
            <dt>Added by</dt>
            <dd>{file.addedBy ?? 'Unknown'}</dd>
          </div>
          <div>
            <dt>Size</dt>
            <dd>{fileSize(file.size)}</dd>
          </div>
        </dl>
      </div>
      {error && <ErrorMessage message={error} />}
      <div className="form-footer file-viewer-footer">
        {files.length > 1 && (
          <span className="file-steps">
            <Button variant="ghost" aria-label="Previous file" onClick={() => onStep(-1)}>
              <ChevronLeft size={16} />
            </Button>
            <small>
              {files.findIndex((item) => item.id === file.id) + 1} of {files.length}
            </small>
            <Button variant="ghost" aria-label="Next file" onClick={() => onStep(1)}>
              <ChevronRight size={16} />
            </Button>
          </span>
        )}
        {url && previewKind(file.contentType) && (
          <a className="button secondary" href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={15} />
            Open in new tab
          </a>
        )}
        {removePath && onRemoved && (
          <RemoveFileButton path={removePath} fileName={file.fileName} onRemoved={onRemoved} />
        )}
        <Button onClick={() => void download()}>
          <Download size={15} />
          Download
        </Button>
      </div>
    </Modal>
  );
}
