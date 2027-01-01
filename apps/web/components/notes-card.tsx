'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Link2, Link2Off, Paperclip, Pencil, Pin, PinOff, Trash2, X } from 'lucide-react';
import { date, save, time } from '@/lib/api';
import { fileSize } from '@/lib/client-files';
import { useResource } from '@/lib/hooks';
import {
  downstreamOf,
  linkHint,
  linkSummary,
  noteFilesProblem,
  noteRequest,
  noteSavedMessage,
  noteSourceHref,
  noteSourceLabel,
  placeLabels,
  togglePlace,
  type Note,
  type NoteList,
  type NoteTarget,
} from '@/lib/notes';
import { AttachToNote, NoteFilePicker, NoteFiles, uploadNoteFiles } from './note-files';
import { canAddNote, canChangeNote, canDeleteNote, canReadNotes } from '@/lib/permissions';
import type { User } from '@/lib/api';
import { mentionsInText, mentionsReadEvent, type Mentionable } from '@/lib/note-mentions';
import { MentionReceipt, MentionTextarea } from './mention-textarea';
import { Button, Empty, ErrorMessage, Loading, SectionTitle } from './ui';

const when = (value: string) => `${date(value)} · ${time(value)}`;

/**
 * Internal notes on a client, request, quote, job or invoice. Staff who can edit the record add, edit, link or unlink
 * and delete notes (pinning is for client notes); linked notes from earlier steps of the same work show beneath,
 * read-only. Clients never see notes. On jobs, `linkedOnly` shows just the linked notes, since the job's own notes
 * keep their offline-ready list. Files go with a note when it is saved or later, up to 10.
 */
export function NotesCard({
  kind,
  id,
  user,
  refresh,
  notify,
  linkedOnly = false,
}: {
  kind: NoteTarget;
  id: string;
  user: User;
  refresh: number;
  notify: (message: string) => void;
  linkedOnly?: boolean;
}) {
  // What this user may do with notes here; the API enforces the same rules.
  const readable = canReadNotes(user, kind),
    canEdit = canAddNote(user, kind);
  const resource = useResource<NoteList>(
    readable ? `notes?entityType=${kind}&entityId=${encodeURIComponent(id)}` : null,
    refresh,
  );
  // Opening a mention from the bell while on this page marks it read: show the fresh receipts.
  const { reload } = resource;
  useEffect(() => {
    window.addEventListener(mentionsReadEvent, reload);
    return () => window.removeEventListener(mentionsReadEvent, reload);
  }, [reload]);
  // The card reloads itself after its own changes, also where the page around it does not refresh (the pipeline brief).
  const changed = (message: string) => {
    notify(message);
    void reload();
  };
  const [text, setText] = useState('');
  const [linkedTo, setLinkedTo] = useState<NoteTarget[]>(downstreamOf[kind]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  // The people picked with @; those still named in the text go with the note.
  const [chosen, setChosen] = useState<Mentionable[]>([]);
  const hint = linkHint(kind);
  function choose(chosen: File[]) {
    const problem = noteFilesProblem([...files, ...chosen], 0);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    setFiles((current) => [...current, ...chosen]);
  }
  async function add() {
    setError('');
    const request = noteRequest(kind, id, text, linkedTo);
    if (!('body' in request)) {
      setError(request.error ?? 'Write a note first.');
      return;
    }
    const problem = noteFilesProblem(files, 0);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      const mentions = mentionsInText(text, chosen);
      const note = await save<{ id: string }>('notes', {
        ...request.body,
        ...(mentions.mentionUserIds.length ? { mentionUserIds: mentions.mentionUserIds } : {}),
        ...(mentions.mentionAdmins ? { mentionAdmins: true } : {}),
      });
      const picked = files;
      setText('');
      setLinkedTo(downstreamOf[kind]);
      setFiles([]);
      setChosen([]);
      const uploaded = picked.length ? await uploadNoteFiles(note.id, picked) : { added: 0, error: '' };
      if (uploaded.error) setError(`The note was saved without every file. ${uploaded.error}`);
      changed(noteSavedMessage(uploaded.added, picked.length));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to save the note.');
    } finally {
      setBusy(false);
    }
  }
  const data = resource.data;
  if (!readable) return null;
  if (linkedOnly && data && !data.linked.length) return null;
  return (
    <section className="card notes-card">
      <SectionTitle
        title={linkedOnly ? 'Linked notes' : 'Notes'}
        description={
          linkedOnly
            ? 'Notes from the client and the earlier steps of this work. Clients never see notes.'
            : 'Internal notes for your team. Clients never see them.'
        }
      />
      {!linkedOnly && canEdit && (
        <div className="note-composer">
          <MentionTextarea
            kind={kind}
            recordId={id}
            label="New note"
            value={text}
            onChange={setText}
            chosen={chosen}
            onChoose={setChosen}
            placeholder="Add a note for your team… Type @ to mention a teammate."
          />
          {files.length > 0 && (
            <ul className="note-chosen" aria-label="Files to attach">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`}>
                  <Paperclip size={12} />
                  <span>{file.name}</span>
                  <small>{fileSize(file.size)}</small>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={busy}
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="note-composer-actions">
            {hint && <LinkPlaces kind={kind} places={linkedTo} onChange={setLinkedTo} disabled={busy} />}
            <div className="note-composer-buttons">
              <NoteFilePicker existing={files.length} busy={busy} onPick={choose} />
              <Button busy={busy} onClick={() => void add()}>
                Save note
              </Button>
            </div>
          </div>
        </div>
      )}
      {error && <ErrorMessage message={error} />}
      {resource.loading && !data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        data && (
          <>
            {!linkedOnly &&
              (data.notes.length ? (
                <ul className="note-list">
                  {data.notes.map((note) => (
                    <NoteRow
                      key={note.id}
                      note={note}
                      kind={kind}
                      canEdit={canChangeNote(user, kind, note.authorId)}
                      canDelete={canDeleteNote(user, kind, note.authorId)}
                      notify={changed}
                    />
                  ))}
                </ul>
              ) : (
                <Empty
                  title="No notes yet"
                  text={
                    canEdit
                      ? 'Notes help your team remember details about this work.'
                      : 'Notes your team adds appear here.'
                  }
                />
              ))}
            {!!data.linked.length && (
              <>
                {!linkedOnly && <h3 className="note-heading">Linked from related work</h3>}
                <ul className="note-list linked">
                  {data.linked.map((note) => {
                    const href = noteSourceHref(note.source);
                    return (
                      <li key={note.id}>
                        <p className="note-body">{note.body}</p>
                        <NoteFiles files={note.attachments ?? []} exportTo={{ noteId: note.id, onError: setError }} />
                        <small className="note-meta">
                          {href ? (
                            <Link href={href}>{noteSourceLabel(note.source)}</Link>
                          ) : (
                            noteSourceLabel(note.source)
                          )}{' '}
                          · {note.author ?? 'Unknown'} · {when(note.createdAt)}
                          {note.editedAt ? ` · Edited${note.editedBy ? ` by ${note.editedBy}` : ''}` : ''}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )
      )}
    </section>
  );
}

function NoteRow({
  note,
  kind,
  canEdit,
  canDelete,
  notify,
}: {
  note: Note;
  kind: NoteTarget;
  canEdit: boolean;
  canDelete: boolean;
  notify: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.body);
  const current = note.linkedTo ?? (note.linked ? downstreamOf[kind] : []);
  const [places, setPlaces] = useState<NoteTarget[]>(current);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function change(body: Record<string, unknown>, message: string) {
    setError('');
    setBusy(true);
    try {
      await save(`notes/${note.id}`, body, 'PATCH');
      setEditing(false);
      notify(message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to change the note.');
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setError('');
    setBusy(true);
    try {
      await save(`notes/${note.id}`, {}, 'DELETE');
      notify('Note deleted.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to delete the note.');
      setBusy(false);
    }
  }
  return (
    <li className={note.pinnedAt ? 'pinned' : undefined}>
      {editing ? (
        <div className="note-composer">
          <textarea
            aria-label="Edit note"
            rows={2}
            maxLength={10000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {/* The later records this note also shows on. */}
          {linkHint(kind) && <LinkPlaces kind={kind} places={places} onChange={setPlaces} disabled={busy} />}
          <div className="note-composer-actions">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setDraft(note.body);
                setPlaces(current);
              }}
            >
              Cancel
            </Button>
            <Button
              busy={busy}
              onClick={() => {
                const next = draft.trim();
                if (!next) {
                  setError('Write a note first.');
                  return;
                }
                const moved = places.join() !== current.join();
                void change({ body: next, ...(moved ? { linkedTo: places } : {}) }, 'Note updated.');
              }}
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <p className="note-body">{note.body}</p>
      )}
      <NoteFiles
        files={note.attachments ?? []}
        remove={canEdit && !editing ? { noteId: note.id, notify, onError: setError } : undefined}
        exportTo={{ noteId: note.id, onError: setError }}
      />
      <small className="note-meta">
        {note.pinnedAt && <span className="badge green">Pinned</span>} {note.author ?? 'Unknown'} ·{' '}
        {when(note.createdAt)}
        {note.editedAt ? ` · Edited${note.editedBy ? ` by ${note.editedBy}` : ''} ${date(note.editedAt)}` : ''}
        {linkSummary(kind, note) ? ` · ${linkSummary(kind, note)}` : ''}
      </small>
      {/* Who was mentioned, and the read receipt. */}
      <MentionReceipt mentions={note.mentions} />
      {(canEdit || canDelete) && !editing && (
        <div className="note-actions">
          {canEdit && (
            <AttachToNote
              noteId={note.id}
              existing={note.attachments?.length ?? 0}
              notify={notify}
              onError={setError}
            />
          )}
          {canEdit && kind === 'CLIENT' && (
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              aria-label={note.pinnedAt ? 'Unpin note' : 'Pin note to the top'}
              onClick={() =>
                void change({ pinned: !note.pinnedAt }, note.pinnedAt ? 'Note unpinned.' : 'Note pinned to the top.')
              }
            >
              {note.pinnedAt ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
          )}
          {canEdit && linkHint(kind) && (
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              aria-label={note.linked ? 'Stop showing on related work' : 'Show on related work'}
              onClick={() =>
                void change(
                  { linked: !note.linked },
                  note.linked ? 'Note no longer shows on related work.' : 'Note now shows on related work.',
                )
              }
            >
              {note.linked ? <Link2Off size={14} /> : <Link2 size={14} />}
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              aria-label="Edit note"
              onClick={() => {
                setDraft(note.body);
                setPlaces(current);
                setEditing(true);
              }}
            >
              <Pencil size={14} />
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              aria-label="Delete note"
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      )}
      {confirming && (
        <div className="note-confirm" role="alert">
          <span>Delete this note? It is hidden from everyone and kept in the activity record.</span>
          <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button variant="danger" busy={busy} onClick={() => void remove()}>
            Delete note
          </Button>
        </div>
      )}
      {error && <ErrorMessage message={error} />}
    </li>
  );
}

/** "Linked to related": the later records this note shows on, each ticked on or off. */
function LinkPlaces({
  kind,
  places,
  onChange,
  disabled,
}: {
  kind: NoteTarget;
  places: NoteTarget[];
  onChange: (places: NoteTarget[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="note-links">
      <legend>
        <span title={linkHint(kind) ?? undefined}>Also show on</span>
      </legend>
      <div className="note-link-places">
        {downstreamOf[kind].map((place) => (
          <label key={place} className="inline-checkbox">
            <input
              type="checkbox"
              checked={places.includes(place)}
              disabled={disabled}
              onChange={() => onChange(togglePlace(kind, places, place))}
            />
            <span>{placeLabels[place]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
