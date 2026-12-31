'use client';
import { RemoveFileButton } from './file-removal';
import { useState } from 'react';
import { CloudOff, Download, LoaderCircle, Paperclip, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { attachmentAccept, attachmentHint, attachmentProblem, uploadType } from '@/lib/file-types';
import { api, date, save, time, type User, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { itemStatus } from '@/lib/sync-queue';
import type { NoteFile } from '@/lib/notes';
import { AttachToNote, NoteFiles } from './note-files';
import { useSync } from './sync-queue';
import { Button, Empty, ErrorMessage, Field, Form, Modal, SectionTitle, value } from './ui';
import { MentionReceipt, MentionTextarea } from './mention-textarea';
import { mentionsInText, type Mentionable, type NoteMentionRow } from '@/lib/note-mentions';

export type JobOperationsData = Omit<Work, 'notes'> & {
  checklistItems?: { id: string; label: string; required: boolean; completed: boolean }[];
  notes?: JobNoteRow[];
};
/** `linked`: whether the note also shows on the job's invoices. */
type JobNoteRow = {
  id: string;
  body: string;
  createdAt: string;
  editedAt?: string | null;
  author?: User | null;
  user?: User;
  attachments?: NoteFile[];
  mentions?: NoteMentionRow[];
  linked?: boolean;
  linkedTo?: string[];
};
/** A file size people can read: bytes under 1 KB, then KB, then MB. */
const fileSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const offlineSaved = (what: string) => `${what} saved on this device. It will sync when you are back online.`;

export function JobOperations({
  job,
  refresh,
  notify,
  canManage,
  canUpload = true,
}: {
  canManage: boolean;
  canUpload?: boolean;
  job: Work;
  refresh: number;
  notify: (message: string) => void;
}) {
  const [modal, setModal] = useState<'checklist' | 'note' | null>(null);
  const [error, setError] = useState('');
  const [noteError, setNoteError] = useState('');
  const sync = useSync();
  const detail = job as unknown as JobOperationsData;
  const checklist = detail.checklistItems || [];
  const notes = Array.isArray(detail.notes) ? detail.notes : [];
  // Notes written on this device show first, "Waiting to sync until online", until they sync.
  const waitingNotes = sync.queue.filter((item) => item.kind === 'note.create' && item.jobId === job.id);
  const jobLabel = job.number ? `job #${job.number}` : job.title;
  async function toggle(id: string, completed: boolean) {
    setError('');
    try {
      await save(`checklist/${id}`, { completed }, 'PATCH');
      notify(completed ? 'Job task completed.' : 'Job task reopened.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to update checklist.');
    }
  }
  async function addNote(
    body: string,
    mentions: { mentionUserIds: string[]; mentionAdmins: boolean },
    linked: boolean,
  ) {
    // The people mentioned go with the note (an offline note mentions them when it syncs), and whether it shows on invoices.
    const extra = {
      ...(mentions.mentionUserIds.length ? { mentionUserIds: mentions.mentionUserIds } : {}),
      ...(mentions.mentionAdmins ? { mentionAdmins: true } : {}),
      ...(linked ? {} : { linked: false }),
    };
    const result = await sync.submit({
      kind: 'note.create',
      label: `Note on ${jobLabel}`,
      path: `jobs/${encodeURIComponent(job.id)}/notes`,
      body: { body, ...extra },
      jobId: job.id,
      preview: body,
    });
    setModal(null);
    notify(result.queued ? offlineSaved('Note') : 'Note saved.');
  }
  return (
    <>
      <section className="card">
        <SectionTitle
          title="Job task checklist"
          description={`${checklist.filter((item) => item.completed).length} of ${checklist.length} items completed`}
          action={
            canManage && (
              <Button variant="ghost" onClick={() => setModal('checklist')}>
                <Plus size={15} />
                Add item
              </Button>
            )
          }
        />
        {error && <ErrorMessage message={error} />}
        {checklist.length ? (
          <div className="job-checklist">
            {checklist.map((item) => (
              <label key={item.id}>
                <input
                  type="checkbox"
                  checked={item.completed}
                  onChange={(event) => void toggle(item.id, event.target.checked)}
                />
                <span className={item.completed ? 'checked' : ''}>{item.label}</span>
                {item.required && <small>Required</small>}
              </label>
            ))}
          </div>
        ) : (
          <Empty title="No tasks yet" text="Add the steps your team should complete on this job." />
        )}
      </section>
      <section className="card">
        <SectionTitle
          title="Internal notes"
          description="Only your team sees these."
          action={
            canUpload && (
              <Button variant="ghost" onClick={() => setModal('note')}>
                <Plus size={15} />
                Add note
              </Button>
            )
          }
        />
        {noteError && <ErrorMessage message={noteError} />}
        {notes.length || waitingNotes.length ? (
          <div className="job-notes">
            {[...waitingNotes].reverse().map((item) => (
              <div key={item.id} className={`waiting-sync ${item.state}`}>
                <p>{item.preview}</p>
                <small>
                  <CloudOff size={12} /> You · {date(item.createdAt)} at {time(item.createdAt)} ·{' '}
                  {itemStatus(item, sync.online)}
                </small>
              </div>
            ))}
            {notes.map((note) => (
              <JobNote
                key={note.id}
                note={note}
                canManage={canManage}
                online={sync.online}
                notify={notify}
                onError={setNoteError}
              />
            ))}
          </div>
        ) : (
          <Empty title="No notes yet" text="Details, updates or what you saw on site." />
        )}
      </section>
      <Attachments
        jobId={job.id}
        jobLabel={jobLabel}
        refresh={refresh}
        notify={notify}
        canUpload={canUpload}
        canRemove={canManage}
      />
      {modal && (
        <Modal
          title={modal === 'checklist' ? 'Add job task' : 'Add an internal note'}
          subtitle={
            modal === 'note' && !sync.online
              ? 'You are offline. The note is saved on this device and syncs when you are back online; others see it then.'
              : undefined
          }
          onClose={() => setModal(null)}
        >
          <Form
            onCancel={() => setModal(null)}
            submitLabel={modal === 'checklist' ? 'Add item' : 'Save note'}
            onSubmit={async (data) => {
              if (modal === 'note') {
                if (!value(data, 'body')) throw new Error('Write a note first.');
                await addNote(
                  value(data, 'body'),
                  JSON.parse(String(data.get('mentions') || '{"mentionUserIds":[],"mentionAdmins":false}')),
                  !data.has('linkChoice') || data.get('linked') === 'on',
                );
                return;
              }
              await save(`jobs/${job.id}/checklist`, {
                label: value(data, 'label'),
                required: data.get('required') === 'on',
              });
              setModal(null);
              notify('Job task added.');
            }}
          >
            {modal === 'checklist' ? (
              <>
                <Field label="Task" required>
                  <input name="label" required placeholder="e.g. Take photos of completed work" />
                </Field>
                <label className="inline-checkbox">
                  <input type="checkbox" name="required" />
                  Mark as required (completion warning)
                </label>
              </>
            ) : (
              <JobNoteBody jobId={job.id} online={sync.online} canLink={canManage} />
            )}
          </Form>
        </Modal>
      )}
    </>
  );
}

/** The job note text with @mentions; the text and the people still named in it are posted with the form. */
function JobNoteBody({ jobId, online, canLink }: { jobId: string; online: boolean; canLink: boolean }) {
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<Mentionable[]>([]);
  return (
    <>
      <Field label="Note" required>
        {online ? (
          <MentionTextarea
            kind="JOB"
            recordId={jobId}
            label="Note"
            rows={5}
            value={text}
            onChange={setText}
            chosen={chosen}
            onChoose={setChosen}
            placeholder="What should your team know? Type @ to mention a teammate."
          />
        ) : (
          <textarea
            aria-label="Note"
            rows={5}
            maxLength={10000}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="What should your team know?"
          />
        )}
        <input type="hidden" name="body" value={text} />
        <input type="hidden" name="mentions" value={JSON.stringify(mentionsInText(text, chosen))} />
      </Field>
      {/* A job note also shows on the job's invoices unless this is unticked. */}
      {canLink && (
        <>
          <input type="hidden" name="linkChoice" value="1" />
          <label className="inline-checkbox">
            <input type="checkbox" name="linked" defaultChecked />
            Show on this job's invoices
          </label>
        </>
      )}
    </>
  );
}

function Attachments({
  jobId,
  jobLabel,
  refresh,
  notify,
  canUpload,
  canRemove,
}: {
  jobId: string;
  jobLabel: string;
  refresh: number;
  notify: (message: string) => void;
  canUpload: boolean;
  /** Office users who edit the job. */ canRemove?: boolean;
}) {
  const resource = useResource<
    { id: string; fileName: string; size: number; contentType: string; createdAt: string }[]
  >(`jobs/${jobId}/attachments`, refresh);
  const sync = useSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Files kept on this device wait to upload; an upload interrupted by a lost connection is kept too.
  const waitingFiles = sync.queue.filter((item) => item.kind === 'file.upload' && item.jobId === jobId);
  async function upload(file?: File) {
    if (!file) return;
    setError('');
    // The supported attachment types, up to 500 MB; the type comes from the extension.
    const problem = attachmentProblem(file);
    if (problem) {
      setError(problem);
      return;
    }
    const contentType = uploadType(file)!;
    setBusy(true);
    try {
      const result = await sync.submit({
        kind: 'file.upload',
        label: `File ${file.name} on ${jobLabel}`,
        path: `jobs/${encodeURIComponent(jobId)}/attachments`,
        body: { fileName: file.name, size: file.size, contentType },
        jobId,
        file,
      });
      notify(result.queued ? offlineSaved('File') : 'File uploaded.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to upload file.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card">
      <SectionTitle
        title="Files & photos"
        description={attachmentHint}
        action={
          canUpload && (
            <label className={`button secondary upload-button ${busy ? 'disabled' : ''}`}>
              {busy ? <LoaderCircle size={15} className="spin" /> : <Upload size={15} />}
              {busy ? 'Uploading…' : 'Upload file'}
              <input
                type="file"
                accept={attachmentAccept}
                disabled={busy}
                onChange={(event) => {
                  void upload(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
          )
        }
      />
      {error && <ErrorMessage message={error} />}
      {waitingFiles.length > 0 && (
        <div className="attachment-list">
          {waitingFiles.map((item) => (
            <div key={item.id} className={`waiting-sync ${item.state}`}>
              <span className="square-icon">
                <CloudOff size={17} />
              </span>
              <div>
                <strong>{item.file?.name}</strong>
                <small>
                  {fileSize(item.file?.size || 0)} · {itemStatus(item, sync.online)}
                </small>
              </div>
            </div>
          ))}
        </div>
      )}
      {resource.error ? (
        sync.online ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : (
          !waitingFiles.length && <p className="muted">Files load when you are back online.</p>
        )
      ) : resource.data?.length ? (
        <div className="attachment-list">
          {resource.data.map((file) => (
            <div key={file.id}>
              <span className="square-icon">
                <Paperclip size={17} />
              </span>
              <div>
                <strong>{file.fileName}</strong>
                <small>
                  {fileSize(file.size)} · {date(file.createdAt)}
                </small>
              </div>
              <Button
                variant="ghost"
                onClick={async () => {
                  setError('');
                  try {
                    const download = await api<{ url: string }>(`attachments/${file.id}/download`);
                    window.open(download.url, '_blank', 'noopener,noreferrer');
                  } catch (error) {
                    setError(error instanceof Error ? error.message : 'Unable to download.');
                  }
                }}
              >
                <Download size={16} />
                <span className="sr-only">Download {file.fileName}</span>
              </Button>
              {canRemove && (
                <RemoveFileButton
                  compact
                  path={`jobs/${encodeURIComponent(jobId)}/attachments/${encodeURIComponent(file.id)}`}
                  fileName={file.fileName}
                  onRemoved={() => {
                    notify('File removed. It is kept in the record.');
                    void resource.reload();
                  }}
                />
              )}
            </div>
          ))}
        </div>
      ) : (
        !waitingFiles.length && (
          <Empty title="No files yet" text="Add job photos, plans, and documents for your team." />
        )
      )}
    </section>
  );
}

/**
 * A job note. Office users who can edit the job edit it inline (recording when), attach files or delete it (hidden
 * everywhere, kept for the record); changes need a connection. Everyone else reads it.
 */
function JobNote({
  note,
  canManage,
  online,
  notify,
  onError,
}: {
  note: JobNoteRow;
  canManage: boolean;
  online: boolean;
  notify: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(note.body);
  const linked = note.linked !== false,
    [linkDraft, setLinkDraft] = useState(linked);
  const [confirming, setConfirming] = useState(false),
    [busy, setBusy] = useState(false);
  async function run(action: () => Promise<unknown>, message: string) {
    onError('');
    setBusy(true);
    try {
      await action();
      setEditing(false);
      setConfirming(false);
      notify(message);
    } catch (failure) {
      onError(failure instanceof Error ? failure.message : 'Unable to change the note.');
    } finally {
      setBusy(false);
    }
  }
  const saveEdit = () => {
    const body = draft.trim();
    if (!body) {
      onError('Write a note first.');
      return;
    }
    const changes = { ...(body !== note.body ? { body } : {}), ...(linkDraft !== linked ? { linked: linkDraft } : {}) };
    if (!Object.keys(changes).length) {
      setEditing(false);
      return;
    }
    void run(() => save(`notes/${note.id}`, changes, 'PATCH'), 'Note updated.');
  };
  return (
    <div>
      {editing ? (
        <div className="note-composer">
          <textarea
            aria-label="Edit note"
            rows={3}
            maxLength={10000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <label className="inline-checkbox">
            <input type="checkbox" checked={linkDraft} onChange={(event) => setLinkDraft(event.target.checked)} />
            Show on this job's invoices
          </label>
          <div className="note-composer-actions">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setDraft(note.body);
                setLinkDraft(linked);
              }}
            >
              Cancel
            </Button>
            <Button busy={busy} onClick={saveEdit}>
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p>{note.body}</p>
      )}
      <NoteFiles
        files={note.attachments ?? []}
        remove={canManage && !editing ? { noteId: note.id, notify, onError, disabled: !online } : undefined}
        exportTo={{ noteId: note.id, onError, disabled: !online }}
      />
      <small>
        {note.author?.name || note.user?.name || 'Team member'} · {date(note.createdAt)} at {time(note.createdAt)}
        {note.editedAt ? ` · Edited ${date(note.editedAt)}` : ''}
        {linked ? '' : ' · Not shown on invoices'}
        {canManage && !editing && (
          <span className="job-note-actions">
            <AttachToNote noteId={note.id} existing={note.attachments?.length ?? 0} notify={notify} onError={onError} />
            <button
              type="button"
              className="icon-button"
              disabled={busy || !online}
              title={online ? undefined : 'Editing a note needs a connection'}
              aria-label="Edit note"
              onClick={() => {
                setDraft(note.body);
                setLinkDraft(linked);
                setEditing(true);
              }}
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={busy || !online}
              title={online ? undefined : 'Deleting a note needs a connection'}
              aria-label="Delete note"
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={14} />
            </button>
          </span>
        )}
      </small>
      <MentionReceipt mentions={note.mentions} />
      {confirming && (
        <div className="note-confirm" role="alert">
          <span>Delete this note? It is hidden from everyone and kept in the activity record.</span>
          <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button
            variant="danger"
            busy={busy}
            onClick={() => void run(() => save(`notes/${note.id}`, {}, 'DELETE'), 'Note deleted.')}
          >
            Delete note
          </Button>
        </div>
      )}
    </div>
  );
}
