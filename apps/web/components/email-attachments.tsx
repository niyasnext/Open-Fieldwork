'use client';

import { Paperclip } from 'lucide-react';
import { useEffect, useState } from 'react';
import { date, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  attachedBytes,
  fileNote,
  fileSize,
  roomForFiles,
  sizeState,
  toggledFiles,
  uploadNoteText,
  uploadProblem,
  withUploaded,
  type EmailAttachmentOptions,
} from '@/lib/email-attachments';
import { NOTE_FILE_LIMIT, noteFilesProblem, noteRequest } from '@/lib/notes';
import { NoteFilePicker, uploadNoteFiles } from './note-files';
import { Button, CancelButton, ErrorMessage, Loading, Modal } from './ui';
import { EmailMessageEditor, emptyMessageState, type MessageState } from './email-templates';
import { changedMessage, messageProblem } from '@/lib/email-templates';
import type { ReplyChoice } from '@/lib/email-reply-to';
import { ReplyToPicker } from './email-reply-to';
import { SendCopyCheckbox } from './email-copy';
import { EmailRecipientsPicker } from './email-recipients';
import type { RecipientResult } from '@/lib/email-recipients';
import { mailFor, mailNotDelivered, mailQueued } from '@/lib/mail-delivery';

export type AttachmentChoice = { attachPdf: boolean; attachmentIds: string[] };
export const noAttachments: AttachmentChoice = { attachPdf: false, attachmentIds: [] };
/** The choice as an API body: only what was chosen. */
export const attachmentBody = (choice: AttachmentChoice) => ({
  ...(choice.attachPdf ? { attachPdf: true } : {}),
  ...(choice.attachmentIds.length ? { attachmentIds: choice.attachmentIds } : {}),
});

/**
 * The attachments of a quote or invoice email: its PDF (off by default) and files from the notes on it, which become
 * client-facing once sent, within 10 MB together. `onReady` tells the dialog whether the choice can be sent (loaded
 * and within the limit). With "Select a File" a file from the computer is uploaded to an internal note of the quote
 * or invoice (one note per dialog while it has room) and ticked.
 */
export function EmailAttachmentsPicker({
  kind,
  id,
  value,
  onChange,
  onReady,
  disabled = false,
}: {
  kind: 'QUOTE' | 'INVOICE' | 'JOB';
  id: string;
  value: AttachmentChoice;
  onChange: (value: AttachmentChoice) => void;
  onReady?: (ready: boolean) => void;
  disabled?: boolean;
}) {
  const options = useResource<EmailAttachmentOptions>(`email-attachments?kind=${kind}&id=${encodeURIComponent(id)}`);
  const data = options.data;
  const [uploading, setUploading] = useState(false),
    [uploadError, setUploadError] = useState('');
  const [uploadNote, setUploadNote] = useState<{ id: string; files: number } | null>(null);
  const total = data ? attachedBytes(data, value.attachmentIds, value.attachPdf) : 0,
    size = data ? sizeState(total, data.limitBytes) : null;
  const ready = !!size && size.level !== 'over';
  useEffect(() => {
    onReady?.(ready);
  }, [ready, onReady]);
  // A job follow-up takes files from the job's notes, without a PDF.
  const noun = kind === 'QUOTE' ? 'quote' : kind === 'INVOICE' ? 'invoice' : 'job';
  async function upload(files: File[]) {
    if (!data) return;
    setUploadError('');
    const reuse = uploadNote && uploadNote.files + files.length <= NOTE_FILE_LIMIT ? uploadNote : null;
    const problem =
      uploadProblem(files.length, roomForFiles(data.maxFiles, value.attachmentIds)) ??
      noteFilesProblem(
        files.map((file) => ({ name: file.name, type: file.type, size: file.size })),
        reuse?.files ?? 0,
      );
    if (problem) {
      setUploadError(problem);
      return;
    }
    setUploading(true);
    try {
      let target = reuse;
      if (!target) {
        const request = noteRequest(kind, id, uploadNoteText(kind), false);
        if ('error' in request) throw new Error(request.error);
        target = { id: (await save<{ id: string }>('notes', request.body)).id, files: 0 };
      }
      const result = await uploadNoteFiles(target.id, files);
      setUploadNote({ id: target.id, files: target.files + result.added });
      if (result.ids.length) onChange({ ...value, attachmentIds: withUploaded(value.attachmentIds, result.ids) });
      if (result.error) setUploadError(result.error);
      options.reload();
    } catch (failure) {
      setUploadError(failure instanceof Error ? failure.message : 'The file could not be added. Try again.');
    } finally {
      setUploading(false);
    }
  }
  if (options.loading && !data) return <Loading />;
  if (options.error || !data || !size)
    return <ErrorMessage message={options.error || 'Attachments could not load.'} retry={options.reload} />;
  return (
    <fieldset className="email-attachments" disabled={disabled}>
      <legend>
        <Paperclip size={13} />
        Attachments
      </legend>
      {kind !== 'JOB' && (
        <label className="inline-checkbox">
          <input
            type="checkbox"
            checked={value.attachPdf}
            disabled={data.pdfBytes === null}
            onChange={(event) => onChange({ ...value, attachPdf: event.target.checked })}
          />
          Attach the {noun} PDF{data.pdfBytes !== null ? ` (${fileSize(data.pdfBytes)})` : ' (unavailable)'}
        </label>
      )}
      {data.files.length ? (
        <div className="email-files">
          {data.files.map((file) => (
            <label key={file.id} className="inline-checkbox">
              <input
                type="checkbox"
                checked={value.attachmentIds.includes(file.id)}
                disabled={!value.attachmentIds.includes(file.id) && value.attachmentIds.length >= data.maxFiles}
                onChange={(event) =>
                  onChange({
                    ...value,
                    attachmentIds: toggledFiles(data.files, value.attachmentIds, file.id, event.target.checked),
                  })
                }
              />
              <span>
                {file.fileName}
                <small>
                  {fileSize(file.size)} · {fileNote(file, date)}
                </small>
              </span>
            </label>
          ))}
        </div>
      ) : (
        <small className="muted">
          No files on this {noun}&apos;s notes. Files added to its notes{data.canAddFiles ? ', or selected here,' : ''}{' '}
          can be attached.
        </small>
      )}
      {data.canAddFiles && (
        <div className="email-upload">
          <NoteFilePicker
            existing={0}
            busy={uploading}
            onPick={(files) => void upload(files)}
            label={uploading ? 'Uploading…' : 'Select a file'}
          />
          <small className="muted">Kept on an internal note of this {noun}.</small>
        </div>
      )}
      {uploadError && <ErrorMessage message={uploadError} />}
      <div className={`email-size ${size.level}`}>
        <progress max={100} value={size.percent} aria-label="Attachment size" />
        <span>{size.label}</span>
      </div>
      {size.level === 'over' ? (
        <p className="email-size-note" role="alert">
          Attachments are limited to 10 MB together. Leave out a file{value.attachPdf ? ' or the PDF' : ''}.
        </p>
      ) : value.attachmentIds.length ? (
        <p className="email-size-note">Files from internal notes become client-facing once sent.</p>
      ) : null}
    </fieldset>
  );
}

/** A send that queues the record's first email with the chosen attachments: `path` and `body` say how. */
function SendWithAttachmentsDialog({
  kind,
  id,
  title,
  copy,
  path,
  body,
  onClose,
  onSent,
}: {
  kind: 'QUOTE' | 'INVOICE';
  id: string;
  title: string;
  copy: string;
  path: string;
  body: object;
  onClose: () => void;
  onSent: () => void;
}) {
  const [choice, setChoice] = useState<AttachmentChoice>(noAttachments);
  // The message, filled from the template and editable for this send.
  const [message, setMessage] = useState<MessageState>(emptyMessageState);
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // Where replies to this email go, when changed from the default.
  const [replyTo, setReplyTo] = useState<ReplyChoice | null>(null);
  // A blind copy to the person sending it.
  const [sendCopy, setSendCopy] = useState(false);
  // People left out of this email and other addresses added.
  const [recipients, setRecipients] = useState<RecipientResult>({ choice: null, problem: null });
  const messageReady = !!message.filled && !messageProblem(message.edited);
  async function send() {
    setBusy(true);
    setError('');
    const changed = changedMessage(message.filled, message.edited);
    try {
      await save(path, {
        ...body,
        ...attachmentBody(choice),
        ...(changed ? { message: changed } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(sendCopy ? { copyToSender: true } : {}),
        ...(recipients.choice ? { recipients: recipients.choice } : {}),
      });
      onSent();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'This could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
      changed={!!changedMessage(message.filled, message.edited)}
      wide
    >
      <p className="confirm-copy">{copy}</p>
      <EmailRecipientsPicker kind={kind} id={id} onChange={setRecipients} disabled={busy} />
      <EmailMessageEditor kind={kind} documentId={id} value={message} onChange={setMessage} disabled={busy} />
      <EmailAttachmentsPicker
        kind={kind}
        id={id}
        value={choice}
        onChange={setChoice}
        onReady={setReady}
        disabled={busy}
      />
      <ReplyToPicker
        itemType={kind === 'QUOTE' ? 'QUOTES' : 'INVOICES'}
        value={replyTo}
        onChange={setReplyTo}
        disabled={busy}
      />
      <SendCopyCheckbox checked={sendCopy} onChange={setSendCopy} disabled={busy} />
      {error && <ErrorMessage message={error} />}
      <div className="form-footer">
        <CancelButton disabled={busy} onCancel={onClose} />
        <Button busy={busy} disabled={!ready || !messageReady || !!recipients.problem} onClick={() => void send()}>
          {title}
        </Button>
      </div>
    </Modal>
  );
}

/** Marking a quote as sent queues its email (where it goes follows the mail mode) with the chosen attachments. */
export function SendQuoteDialog({
  quoteId,
  onClose,
  onSent,
}: {
  quoteId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  return (
    <SendWithAttachmentsDialog
      kind="QUOTE"
      id={quoteId}
      title="Mark as sent"
      copy={`Mark this quote as awaiting a client response and queue its original message ${mailFor()}.${mailNotDelivered()} The original recipient record is used for any enabled follow-ups.`}
      path={`quotes/${quoteId}/transition`}
      body={{ action: 'send' }}
      onClose={onClose}
      onSent={onSent}
    />
  );
}

/** The quote email again for a quote awaiting a response, with the same choices as the first send. */
export function ResendQuoteDialog({
  quoteId,
  onClose,
  onSent,
}: {
  quoteId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  return (
    <SendWithAttachmentsDialog
      kind="QUOTE"
      id={quoteId}
      title="Resend quote"
      copy={`Send this quote to the client again. It keeps awaiting a response and its message is ${mailQueued()}.${mailNotDelivered()} Pending follow-ups are replaced by a new schedule from today, using this send's recipients.`}
      path={`quotes/${quoteId}/transition`}
      body={{ action: 'resend' }}
      onClose={onClose}
      onSent={onSent}
    />
  );
}

/** Issuing a draft invoice queues its first email with the chosen attachments. */
export function IssueInvoiceDialog({
  invoiceId,
  onClose,
  onSent,
}: {
  invoiceId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  return (
    <SendWithAttachmentsDialog
      kind="INVOICE"
      id={invoiceId}
      title="Issue invoice"
      copy={`Issue this invoice and queue its original message ${mailFor()}.${mailNotDelivered()} Enabled payment reminders use this original recipient record.`}
      path={`invoices/${invoiceId}/issue`}
      body={{}}
      onClose={onClose}
      onSent={onSent}
    />
  );
}

/** Sending an edited approved quote for approval again offers the same message and attachments. */
export function ReapproveQuoteDialog({
  quoteId,
  onClose,
  onSent,
}: {
  quoteId: string;
  onClose: () => void;
  onSent: () => void;
}) {
  return (
    <SendWithAttachmentsDialog
      kind="QUOTE"
      id={quoteId}
      title="Send for re-approval"
      copy={`Send the revised quote to the client. It becomes awaiting a response, its message is ${mailQueued()}, and the client can approve the current terms in the portal.${mailNotDelivered()} The earlier accepted version stays in this history.`}
      path={`quotes/${quoteId}/transition`}
      body={{ action: 'request_reapproval' }}
      onClose={onClose}
      onSent={onSent}
    />
  );
}
