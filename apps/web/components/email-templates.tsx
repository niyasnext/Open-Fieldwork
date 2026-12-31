'use client';

import { useEffect, useRef, useState } from 'react';
import { Mail, RotateCcw } from 'lucide-react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  insertToken,
  messageProblem,
  templateHints,
  templateTitles,
  tokenLabels,
  type EmailMessage,
  type EmailTemplate,
  type EmailTemplateKind,
} from '@/lib/email-templates';
import { Button, ErrorMessage, Field, Loading, SectionTitle, Select, useUnsaved } from './ui';

/** Settings → Email templates, for administrators. */
export function EmailTemplateSettings({ notify }: { notify: (message: string) => void }) {
  const [refresh, setRefresh] = useState(0);
  const templates = useResource<{ items: EmailTemplate[] }>('email-templates', refresh);
  return (
    <section className="card email-templates-card">
      <SectionTitle
        title="Email templates"
        description="The subject and message each client email starts with. Whoever sends a new quote or invoice can still change it for that email."
      />
      {templates.loading && !templates.data ? (
        <Loading />
      ) : templates.error || !templates.data ? (
        <ErrorMessage message={templates.error || 'Templates could not load.'} retry={templates.reload} />
      ) : (
        templates.data.items.map((item) => (
          <TemplateEditor
            key={`${item.kind}:${item.updatedAt ?? 'built-in'}`}
            template={item}
            onSaved={(message) => {
              setRefresh((value) => value + 1);
              notify(message);
            }}
          />
        ))
      )}
    </section>
  );
}

function TemplateEditor({ template, onSaved }: { template: EmailTemplate; onSaved: (message: string) => void }) {
  const [subject, setSubject] = useState(template.subject),
    [body, setBody] = useState(template.body);
  const [preview, setPreview] = useState<EmailMessage | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const subjectRef = useRef<HTMLInputElement>(null),
    bodyRef = useRef<HTMLTextAreaElement>(null),
    last = useRef<'subject' | 'body'>('body');
  const dirty = subject !== template.subject || body !== template.body;
  useUnsaved(dirty);
  function insert(token: string) {
    if (!token) return;
    const field = last.current === 'subject' ? subjectRef.current : bodyRef.current;
    const text = last.current === 'subject' ? subject : body;
    const start = field?.selectionStart ?? text.length,
      end = field?.selectionEnd ?? text.length;
    const next = insertToken(text, start, end, token);
    if (last.current === 'subject') setSubject(next.text);
    else setBody(next.text);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(next.caret, next.caret);
    });
  }
  async function run(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The template could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  // Seven templates: each opens on its own; the new quote email starts open.
  return (
    <details className="email-template" open={template.kind === 'QUOTE'}>
      <summary>
        <Mail size={15} />
        {templateTitles[template.kind]}
        {template.custom ? <small>Customised</small> : <small>Built-in</small>}
      </summary>
      <Field label="Subject" required>
        <input
          ref={subjectRef}
          value={subject}
          maxLength={200}
          onFocus={() => {
            last.current = 'subject';
          }}
          onChange={(event) => setSubject(event.target.value.replace(/[\r\n]/g, ' '))}
        />
      </Field>
      <Field label="Message" required hint={templateHints[template.kind]}>
        <textarea
          ref={bodyRef}
          rows={5}
          maxLength={5000}
          value={body}
          onFocus={() => {
            last.current = 'body';
          }}
          onChange={(event) => setBody(event.target.value)}
        />
      </Field>
      <div className="email-template-actions">
        <Select
          aria-label={`Insert a variable into the ${templateTitles[template.kind].toLowerCase()}`}
          value=""
          onChange={(event) => insert(event.target.value)}
        >
          <option value="">Insert variable</option>
          {template.tokens.map((token) => (
            <option key={token} value={token}>
              {tokenLabels[token] ?? token} · {`{{${token}}}`}
            </option>
          ))}
        </Select>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              setPreview(await save<EmailMessage>('email-templates/preview', { kind: template.kind, subject, body }));
            })
          }
        >
          Preview
        </Button>
        <Button
          disabled={busy || !dirty}
          onClick={() =>
            void run(async () => {
              await save(`email-templates/${template.kind}`, { subject, body }, 'PUT');
              onSaved(`${templateTitles[template.kind]} template saved.`);
            })
          }
        >
          Save template
        </Button>
        {template.custom && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await save(`email-templates/${template.kind}`, {}, 'DELETE');
                onSaved(`${templateTitles[template.kind]} uses the built-in template again.`);
              })
            }
          >
            <RotateCcw size={14} />
            Use built-in
          </Button>
        )}
      </div>
      {error && <ErrorMessage message={error} />}
      {preview && (
        <div className="email-template-preview" aria-label="Preview with sample values">
          <small>Preview with sample values</small>
          <strong>{preview.subject}</strong>
          <p>{preview.body}</p>
        </div>
      )}
    </details>
  );
}

export type MessageState = { filled: EmailMessage | null; edited: EmailMessage; error: string };
export const emptyMessageState: MessageState = { filled: null, edited: { subject: '', body: '' }, error: '' };

/**
 * The email's subject and message, filled from the company template for this quote or invoice and editable for this
 * send only.
 */
export function EmailMessageEditor({
  kind,
  documentId,
  value,
  onChange,
  disabled = false,
}: {
  kind: EmailTemplateKind;
  documentId: string;
  value: MessageState;
  onChange: (value: MessageState) => void;
  disabled?: boolean;
}) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    let live = true;
    save<EmailMessage>('email-templates/preview', { kind, documentId })
      .then((filled) => {
        if (live) latest.current({ filled, edited: filled, error: '' });
      })
      .catch((failure) => {
        if (live)
          latest.current({
            ...emptyMessageState,
            error: failure instanceof Error ? failure.message : 'The message could not load.',
          });
      });
    return () => {
      live = false;
    };
  }, [kind, documentId]);
  if (value.error) return <ErrorMessage message={value.error} />;
  if (!value.filled) return <Loading />;
  const problem = messageProblem(value.edited);
  return (
    <fieldset className="email-message" disabled={disabled}>
      <legend>
        <Mail size={13} />
        Message
      </legend>
      <Field label="Subject">
        <input
          value={value.edited.subject}
          maxLength={200}
          onChange={(event) =>
            onChange({ ...value, edited: { ...value.edited, subject: event.target.value.replace(/[\r\n]/g, ' ') } })
          }
        />
      </Field>
      <Field
        label="Message"
        hint="Changes apply to this email only. Administrators set the defaults in Settings → Email templates."
      >
        <textarea
          rows={5}
          maxLength={5000}
          value={value.edited.body}
          onChange={(event) => onChange({ ...value, edited: { ...value.edited, body: event.target.value } })}
        />
      </Field>
      {problem && (
        <p className="email-size-note" role="alert">
          {problem}
        </p>
      )}
    </fieldset>
  );
}
