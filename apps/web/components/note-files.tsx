'use client';

import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Mail, Paperclip, X } from 'lucide-react';
import { api, date, reachServer, save } from '@/lib/api';
import { fileSize } from '@/lib/client-files';
import {
  canExportFiles,
  exportedMessage,
  isImage,
  NOTE_FILE_LIMIT,
  noteFilePath,
  noteFilesProblem,
  type NoteFile,
} from '@/lib/notes';
import { attachmentAccept, previewKind, uploadType } from '@/lib/file-types';
import { FileIcon, FilePreview } from './file-preview';
import { Button, ErrorMessage, Loading, Modal } from './ui';

/**
 * Upload files to a note, one after another (a short-lived private upload address, then completion). Returns how many
 * arrived (and their ids) and, if one failed, why; the ones before it stay on the note.
 */
export async function uploadNoteFiles(noteId: string, files: File[]) {
  let added = 0;
  const ids: string[] = [];
  try {
    for (const file of files) {
      // The type comes from the extension, the same one the upload address was signed for.
      const contentType = uploadType(file) ?? file.type;
      const intent = await save<{ id: string; uploadUrl: string }>(`notes/${encodeURIComponent(noteId)}/attachments`, {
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
      ids.push(intent.id);
      added++;
    }
    return { added, ids, error: '' };
  } catch (failure) {
    return {
      added,
      ids,
      error: failure instanceof Error ? failure.message : 'A file could not be uploaded. Try again.',
    };
  }
}

/** A short-lived private address for the file, asked for when it is needed. */
function useNoteFileUrl(file: NoteFile | null, wanted: boolean) {
  const [url, setUrl] = useState<{ id: string; url: string } | null>(null);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    if (!file || !wanted) return;
    let cancelled = false;
    void api<{ url: string }>(noteFilePath(file, true))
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
function Thumb({ file }: { file: NoteFile }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const image = isImage(file);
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
  const { url } = useNoteFileUrl(file, image && visible);
  return (
    <span ref={ref} className={`note-file-thumb ${image ? 'image' : 'document'}`}>
      {image ? (
        url ? (
          <img src={url} alt="" loading="lazy" />
        ) : null
      ) : (
        <FileIcon contentType={file.contentType} size={18} />
      )}
    </span>
  );
}

type NoteFileAction = {
  noteId: string;
  notify: (message: string) => void;
  onError: (message: string) => void;
  disabled?: boolean;
};
/** Exporting changes nothing on the page, so it says where the ZIP is going in place instead of a toast that reloads it. */
type NoteExport = { noteId: string; onError: (message: string) => void; disabled?: boolean };

/**
 * The files on a note, as small tiles; each opens a larger view. With `remove` (people who can edit the note), each
 * tile can be taken off the note after a confirmation: hidden everywhere, kept for the record. With `exportTo`
 * (people who can open the files), a note with five or more files offers Export files: a ZIP of them is emailed to
 * the person's own sign-in address.
 */
export function NoteFiles({
  files,
  remove,
  exportTo,
}: {
  files: NoteFile[];
  remove?: NoteFileAction;
  exportTo?: NoteExport;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<NoteFile | null>(null),
    [busy, setBusy] = useState(false),
    [exported, setExported] = useState('');
  if (!files.length) return null;
  const current = files.find((file) => file.id === open) ?? null;
  async function removeFile(file: NoteFile) {
    if (!remove) return;
    remove.onError('');
    setBusy(true);
    try {
      await save(`notes/${encodeURIComponent(remove.noteId)}/attachments/${encodeURIComponent(file.id)}`, {}, 'DELETE');
      setConfirming(null);
      remove.notify('File removed from the note.');
    } catch (failure) {
      remove.onError(failure instanceof Error ? failure.message : 'Unable to remove the file.');
    } finally {
      setBusy(false);
    }
  }
  async function exportFiles() {
    if (!exportTo) return;
    exportTo.onError('');
    setExported('');
    setBusy(true);
    try {
      setExported(
        exportedMessage(
          await save<{ count: number; to: string }>(`notes/${encodeURIComponent(exportTo.noteId)}/export`, {}),
        ),
      );
    } catch (failure) {
      exportTo.onError(failure instanceof Error ? failure.message : 'Unable to export the files.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <ul className="note-files" aria-label="Attached files">
        {files.map((file) => (
          <li key={file.id}>
            <button
              type="button"
              className="note-file"
              onClick={() => setOpen(file.id)}
              aria-label={`Open ${file.fileName}`}
            >
              <Thumb file={file} />
              <span>
                <strong>{file.fileName}</strong>
                <small>
                  {fileSize(file.size)}
                  {file.sentToClientAt ? ` · sent to the client ${date(file.sentToClientAt)}` : ''}
                </small>
              </span>
            </button>
            {remove && (
              <button
                type="button"
                className="icon-button note-file-remove"
                disabled={busy || remove.disabled}
                aria-label={`Remove ${file.fileName} from the note`}
                onClick={() => setConfirming(file)}
              >
                <X size={12} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {exportTo && canExportFiles(files) && (
        <button
          type="button"
          className="link-button note-files-export"
          disabled={busy || exportTo.disabled}
          onClick={() => void exportFiles()}
        >
          <Mail size={14} />
          Export files
        </button>
      )}
      {exported && (
        <p className="note-files-exported" role="status">
          {exported}
        </p>
      )}
      {confirming && (
        <div className="note-confirm" role="alert">
          <span>
            Remove {confirming.fileName} from this note? It is hidden from everyone and kept in the activity record.
          </span>
          <Button variant="secondary" disabled={busy} onClick={() => setConfirming(null)}>
            Keep
          </Button>
          <Button variant="danger" busy={busy} onClick={() => void removeFile(confirming)}>
            Remove file
          </Button>
        </div>
      )}
      {current && <NoteFileViewer file={current} onClose={() => setOpen(null)} />}
    </>
  );
}

function NoteFileViewer({ file, onClose }: { file: NoteFile; onClose: () => void }) {
  const { url, failed } = useNoteFileUrl(file, true);
  const [error, setError] = useState('');
  async function download() {
    setError('');
    try {
      window.location.assign((await api<{ url: string }>(noteFilePath(file, false))).url);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to download.');
    }
  }
  return (
    <Modal title={file.fileName} subtitle={`Attached to a note · ${fileSize(file.size)}`} onClose={onClose} wide>
      <div className="file-preview note-file-preview">
        {failed ? (
          <ErrorMessage message={failed} />
        ) : !url ? (
          <Loading />
        ) : (
          <FilePreview url={url} fileName={file.fileName} contentType={file.contentType} />
        )}
      </div>
      {error && <ErrorMessage message={error} />}
      <div className="form-footer">
        {url && previewKind(file.contentType) && (
          <a className="button secondary" href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={15} />
            Open in new tab
          </a>
        )}
        <Button onClick={() => void download()}>
          <Download size={15} />
          Download
        </Button>
      </div>
    </Modal>
  );
}

/** Pick files for a note (before or after it is saved): a paperclip button with a hidden file input. */
export function NoteFilePicker({
  existing,
  busy,
  onPick,
  label = 'Attach files',
  iconOnly = false,
}: {
  existing: number;
  busy?: boolean;
  onPick: (files: File[]) => void;
  label?: string;
  iconOnly?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const full = existing >= NOTE_FILE_LIMIT;
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={attachmentAccept}
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          if (input.current) input.current.value = '';
          if (chosen.length) onPick(chosen);
        }}
      />
      {iconOnly ? (
        <button
          type="button"
          className="icon-button"
          disabled={busy || full}
          aria-label={full ? `This note has ${NOTE_FILE_LIMIT} files` : label}
          title={full ? `A note has at most ${NOTE_FILE_LIMIT} files` : label}
          onClick={() => input.current?.click()}
        >
          <Paperclip size={14} />
        </button>
      ) : (
        <Button variant="ghost" disabled={busy || full} onClick={() => input.current?.click()}>
          <Paperclip size={15} />
          {label}
        </Button>
      )}
    </>
  );
}

/** Attach more files to a saved note, from its row; problems go to the row through `onError`. */
export function AttachToNote({
  noteId,
  existing,
  notify,
  onError,
}: {
  noteId: string;
  existing: number;
  notify: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function pick(files: File[]) {
    onError('');
    const problem = noteFilesProblem(files, existing);
    if (problem) {
      onError(problem);
      return;
    }
    setBusy(true);
    const result = await uploadNoteFiles(noteId, files);
    setBusy(false);
    if (result.error) onError(result.error);
    if (result.added)
      notify(result.added === 1 ? 'File attached to the note.' : `${result.added} files attached to the note.`);
  }
  return (
    <NoteFilePicker
      existing={existing}
      busy={busy}
      onPick={(files) => void pick(files)}
      label={busy ? 'Uploading files…' : 'Attach files'}
      iconOnly
    />
  );
}
