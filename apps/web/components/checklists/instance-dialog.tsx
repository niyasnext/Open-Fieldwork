'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudOff, History, Mail, Save } from 'lucide-react';
import { api, date, save, time, type User } from '@/lib/api';
import { checklistDraft, checklistVersion } from '@/lib/sync-queue';
import { useSync } from '../sync-queue';
import { useResource } from '@/lib/hooks';
import type { ChecklistInstance, ChecklistSubmission, ChecklistValue } from '@/lib/checklist-types';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, value } from '../ui';
import { useRequestKey } from '../time-tracking/timer-state';
import { ResponseFields } from './response-fields';
import { ChecklistFileDownload } from './file-download';
import { EmailMessageEditor, emptyMessageState, type MessageState } from '../email-templates';
import { messageProblem } from '@/lib/email-templates';
import { mailQueued } from '@/lib/mail-delivery';

export function ChecklistInstanceDialog({
  id,
  user,
  onClose,
  onSaved,
}: {
  id: string;
  user: User;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const resource = useResource<ChecklistInstance>(`checklist-instances/${id}`);
  const [dirty, setDirty] = useState(false),
    [uploading, setUploading] = useState(false),
    [saving, setSaving] = useState(false),
    [confirmDiscard, setConfirmDiscard] = useState(false);
  const [closeNotice, setCloseNotice] = useState('');
  useEffect(() => {
    if (!dirty && !uploading && !saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, uploading, saving]);
  return (
    <Modal
      title={resource.data?.templateName || 'Checklist responses'}
      subtitle="Save progress as you work. Required questions are marked with an asterisk."
      onClose={() => {
        if (saving) setCloseNotice('Please wait for the save to finish before closing.');
        else if (dirty || uploading) setConfirmDiscard(true);
        else onClose();
      }}
      wide
    >
      {closeNotice && saving && (
        <p className="checklist-notice" role="status">
          {closeNotice}
        </p>
      )}
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        resource.data && (
          <ChecklistResponseForm
            key={resource.data.version}
            initial={resource.data}
            user={user}
            onSaved={onSaved}
            onDirty={setDirty}
            onUploading={setUploading}
            onSaving={setSaving}
            onReload={() => {
              setDirty(false);
              void resource.reload();
            }}
          />
        )
      )}
      {confirmDiscard && (
        <Modal
          title="Discard unsaved responses?"
          subtitle="Your saved response remains available. Unsaved answers and newly uploaded images will not be attached to it."
          onClose={() => setConfirmDiscard(false)}
        >
          <div className="form-footer">
            <Button variant="secondary" onClick={() => setConfirmDiscard(false)}>
              Keep editing
            </Button>
            <Button variant="danger" onClick={onClose}>
              Discard changes
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function ChecklistResponseForm({
  initial,
  user,
  onSaved,
  onReload,
  onDirty,
  onUploading,
  onSaving,
}: {
  initial: ChecklistInstance;
  user: User;
  onSaved: (message: string) => void;
  onReload: () => void;
  onDirty: (dirty: boolean) => void;
  onUploading: (uploading: boolean) => void;
  onSaving: (saving: boolean) => void;
}) {
  const sync = useSync();
  const [instance, setInstance] = useState(initial);
  // Answers saved on this device and not yet synced are what the person last saw, so the form opens with them.
  const [answers, setAnswers] = useState(
    () =>
      (checklistDraft(sync.queue, initial.id)?.answers as ChecklistInstance['answers'] | undefined) ?? initial.answers,
  );
  // Whether the form holds answers saved on this device, rather than the saved response of the server.
  const [ownAnswers, setOwnAnswers] = useState(() => !!checklistDraft(sync.queue, initial.id));
  const waiting = sync.queue.filter(
    (item) => item.kind === 'checklist.save' && item.instanceId === initial.id && item.state !== 'failed',
  ).length;
  const failed = checklistDraft(sync.queue, initial.id, ['failed']);
  const [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState<Record<string, boolean>>({});
  const [error, setError] = useState(''),
    [savedMessage, setSavedMessage] = useState('');
  const [dialog, setDialog] = useState<'history' | 'email' | null>(null);
  const keyFor = useRequestKey();
  const uploading = Object.values(uploads).some(Boolean);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => {
    onUploading(uploading);
  }, [uploading, onUploading]);
  useEffect(() => {
    onSaving(busy);
  }, [busy, onSaving]);
  // Once this device's saves have synced or were refused, the latest saved response (and its version) is loaded, unless
  // there are edits.
  const hadWaiting = useRef(waiting);
  useEffect(() => {
    if (hadWaiting.current && !waiting && !dirty) onReload();
    hadWaiting.current = waiting;
  }, [waiting, dirty, onReload]);
  /** Puts this person's answers in the form, on top of the latest saved version so that they can be saved. */
  async function review() {
    if (!failed) return;
    setBusy(true);
    setError('');
    try {
      setInstance(await api<ChecklistInstance>(`checklist-instances/${encodeURIComponent(instance.id)}`));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Cannot load the latest saved responses.');
      return;
    } finally {
      setBusy(false);
    }
    if (!ownAnswers) setAnswers(failed.answers as ChecklistInstance['answers']);
    setOwnAnswers(true);
    setDirty(true);
    setSavedMessage('');
    for (const item of sync.queue.filter(
      (row) => row.kind === 'checklist.save' && row.instanceId === instance.id && row.state === 'failed',
    ))
      sync.discard(item.id);
  }
  return (
    <>
      <div className="checklist-progress-summary">
        <div>
          <strong>
            {instance.progress.answeredRequiredCount} of {instance.progress.requiredCount} required answers saved
          </strong>
          <small>
            {instance.savedAt
              ? `Last saved ${date(instance.savedAt)} at ${time(instance.savedAt)}${instance.savedBy?.name ? ` by ${instance.savedBy.name}` : ''}`
              : 'No responses saved yet'}
          </small>
        </div>
        <span className={`badge ${instance.progress.missingRequired.length ? 'amber' : 'green'}`}>
          {instance.progress.missingRequired.length ? 'Incomplete' : 'Complete'}
        </span>
      </div>
      {!instance.canEdit && (
        <p className="checklist-notice">
          These responses are read only for your account or this completed appointment.
        </p>
      )}
      {waiting > 0 && (
        <p className="checklist-notice waiting-sync" role="status">
          <CloudOff size={15} /> {waiting === 1 ? 'A save' : `${waiting} saves`} of these answers{' '}
          {waiting === 1 ? 'is' : 'are'} on this device, waiting to sync{sync.online ? '' : ' until online'}. Others see{' '}
          {waiting === 1 ? 'it' : 'them'} once synced.
        </p>
      )}
      {failed && (
        <div className="checklist-notice failed" role="alert">
          <p>
            {failed.item.error?.startsWith('Checklist changed')
              ? `Answers you saved on this device could not sync because someone else saved this checklist meanwhile. ${
                  ownAnswers
                    ? 'Yours are still in the form; Review my answers lets you save them. Theirs stay in Saved history.'
                    : 'Their answers are shown below; Review my answers puts yours back in the form so you can combine them before saving.'
                }`
              : `Answers you saved on this device could not sync: ${failed.item.error || 'the server refused them'}.`}
          </p>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void review()}>
            Review my answers
          </Button>
        </div>
      )}
      {dirty && (
        <p className="checklist-unsaved" role="status">
          Unsaved changes · progress above reflects the last saved response.
        </p>
      )}
      {savedMessage && !dirty && (
        <p className="success-box" role="status">
          <CheckCircle2 size={16} />
          {savedMessage}
        </p>
      )}
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (uploading || busy) return;
          setBusy(true);
          setError('');
          // A save made on top of answers still waiting on this device carries the version after them.
          const body = { version: checklistVersion(sync.queue, instance.id, instance.version), answers };
          try {
            const result = await sync.submit({
              kind: 'checklist.save',
              label: `Answers for “${instance.templateName}”`,
              path: `checklist-instances/${encodeURIComponent(instance.id)}/save`,
              body: { ...body, idempotencyKey: keyFor(body) },
              instanceId: instance.id,
            });
            if (result.queued) {
              setDirty(false);
              setOwnAnswers(true);
              setSavedMessage('Saved on this device. Your answers sync when you are back online.');
              onSaved('Checklist answers saved on this device. They will sync when you are back online.');
            } else {
              const saved = result.data as ChecklistInstance;
              setInstance(saved);
              setAnswers(saved.answers);
              setDirty(false);
              setSavedMessage('Responses saved.');
              onSaved('Checklist responses saved.');
            }
          } catch (error) {
            setError(error instanceof Error ? error.message : 'Cannot save checklist.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <ResponseFields
          instanceId={instance.id}
          definition={instance.definition}
          answers={answers}
          disabled={!instance.canEdit || busy}
          onChange={(fieldId, answer) => {
            setAnswers((current) => ({ ...current, [fieldId]: answer }));
            setDirty(true);
          }}
          onBusy={(fieldId, uploading) => setUploads((current) => ({ ...current, [fieldId]: uploading }))}
        />
        {error && (
          <>
            <ErrorMessage message={error} />
            <Button type="button" variant="ghost" onClick={onReload}>
              Discard local changes and load latest saved responses
            </Button>
          </>
        )}
        {instance.canEdit && (
          <footer className="form-footer">
            <span className="checklist-help">
              {uploading ? 'Wait for image uploads to finish.' : 'Partial responses can be saved.'}
            </span>
            <Button type="submit" busy={busy} disabled={uploading}>
              <Save size={15} />
              Save responses
            </Button>
          </footer>
        )}
      </form>
      <div className="checklist-document-actions">
        <Button variant="ghost" onClick={() => setDialog('history')}>
          <History size={15} />
          Saved history
        </Button>
        {instance.savedAt && (
          <>
            <ChecklistFileDownload
              disabled={dirty || uploading || busy || waiting > 0}
              path={`checklist-instances/${instance.id}/pdf`}
              fileName={`checklist-${instance.id}.pdf`}
            />
            {user.role !== 'FIELD' && (
              <Button
                variant="secondary"
                disabled={dirty || uploading || busy || waiting > 0}
                onClick={() => setDialog('email')}
              >
                <Mail size={15} />
                Queue email
              </Button>
            )}
          </>
        )}
      </div>
      {(dirty || uploading) && instance.savedAt && (
        <p className="checklist-help">Save changes first to download a PDF or queue an email.</p>
      )}
      {dialog === 'history' && <ChecklistHistoryDialog instance={instance} onClose={() => setDialog(null)} />}
      {dialog === 'email' && (
        <Modal
          title="Queue checklist email"
          subtitle="This sends to the configured local mail sandbox, not to the recipient’s inbox."
          onClose={() => setDialog(null)}
        >
          <EmailForm instance={instance} onClose={() => setDialog(null)} onSaved={onSaved} />
        </Modal>
      )}
    </>
  );
}

/** The subject and message start from the company's template and can be changed for this email. */
function EmailForm({
  instance,
  onClose,
  onSaved,
}: {
  instance: ChecklistInstance;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const keyFor = useRequestKey();
  const [message, setMessage] = useState<MessageState>(emptyMessageState);
  return (
    <Form
      onCancel={onClose}
      submitLabel="Queue sandbox email"
      onSubmit={async (data) => {
        if (!message.filled) throw new Error('The message is still loading.');
        const problem = messageProblem(message.edited);
        if (problem) throw new Error(problem);
        const body = {
          recipient: value(data, 'recipient'),
          emailSubject: message.edited.subject.trim(),
          message: message.edited.body.trim(),
        };
        await save(`checklist-instances/${instance.id}/email`, { ...body, idempotencyKey: keyFor(body) });
        onClose();
        onSaved(`Checklist email ${mailQueued()}.`);
      }}
    >
      <Field label="Recipient email" required>
        <input name="recipient" type="email" required />
      </Field>
      <EmailMessageEditor kind="CHECKLIST" documentId={instance.id} value={message} onChange={setMessage} />
      <p className="checklist-notice">
        The email includes a PDF of the latest saved response at the time it is queued. Future edits do not change that
        attachment.
      </p>
    </Form>
  );
}

function ChecklistHistoryDialog({ instance, onClose }: { instance: ChecklistInstance; onClose: () => void }) {
  const history = useResource<{ items: ChecklistSubmission[] }>(`checklist-instances/${instance.id}/history`);
  const [selected, setSelected] = useState<ChecklistSubmission | null>(null);
  return (
    <Modal
      title="Saved checklist history"
      subtitle="Earlier saved responses are retained as separate records."
      onClose={onClose}
      wide
    >
      {history.loading ? (
        <Loading />
      ) : history.error ? (
        <ErrorMessage message={history.error} retry={history.reload} />
      ) : !history.data?.items.length ? (
        <Empty title="No saved responses yet" />
      ) : (
        <div className="checklist-history-list">
          {history.data.items.map((item) => (
            <div key={item.id}>
              <div>
                <strong>
                  {date(item.savedAt)} · {time(item.savedAt)}
                </strong>
                <small>
                  {item.savedBy?.name || 'Team member'} · {item.progress.answeredRequiredCount}/
                  {item.progress.requiredCount} required answers · version {item.version}
                </small>
              </div>
              <Button variant="ghost" onClick={() => setSelected(item)}>
                View response
              </Button>
            </div>
          ))}
        </div>
      )}
      {selected && (
        <Modal
          title={`Saved response · ${date(selected.savedAt)}`}
          subtitle={`Saved by ${selected.savedBy?.name || 'team member'} at ${time(selected.savedAt)}`}
          onClose={() => setSelected(null)}
          wide
        >
          <ResponseFields
            instanceId={instance.id}
            definition={instance.definition}
            answers={selected.answers as Record<string, ChecklistValue>}
            disabled
            onChange={() => {}}
          />
        </Modal>
      )}
    </Modal>
  );
}
