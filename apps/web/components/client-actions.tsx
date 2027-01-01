'use client';

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type SyntheticEvent } from 'react';
import { ArrowUpRight, Archive, Mail, MoreHorizontal, RotateCcw, Tags, Trash2, Merge } from 'lucide-react';
import { save, type Classification, type Client } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  bulkDeleteMessage,
  clientDeletionCopy,
  emailQueuedMessage,
  emailRecipientChoices,
  emailRequest,
  tagChanges,
  tagEditMessage,
  type BulkDeleteResult,
  type ClientDeletion,
  type TagChoice,
} from '@/lib/client-actions';
import { Button, ErrorMessage, Field, Form, Loading, Modal, Select } from './ui';
import { mailQueuedTo } from '@/lib/mail-delivery';

type Target = { id: string; name: string; tags?: { id: string }[] };
const plural = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** Add or remove each tag; inactive tags can only be removed. */
export function ClientTagsDialog({
  clients,
  tags,
  onClose,
  onDone,
}: {
  clients: Target[];
  tags: Classification[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [choices, setChoices] = useState<Record<string, TagChoice>>({});
  const holding = (tagId: string) => clients.filter((client) => client.tags?.some((tag) => tag.id === tagId)).length;
  const shown = tags.filter((tag) => tag.active || holding(tag.id));
  const single = clients.length === 1;
  return (
    <Modal
      title="Edit tags"
      subtitle={single ? clients[0].name : `${plural(clients.length, 'client', 'clients')} selected`}
      onClose={onClose}
    >
      {shown.length ? (
        <Form
          submitLabel="Update tags"
          onCancel={onClose}
          onSubmit={async () => {
            const { add, remove } = tagChanges(choices);
            if (!add.length && !remove.length) throw new Error('Choose a tag to add or remove.');
            onDone(
              tagEditMessage(
                await save<{ clients: number; updated: number }>('clients/bulk/tags', {
                  clientIds: clients.map((client) => client.id),
                  add,
                  remove,
                }),
              ),
            );
          }}
        >
          <div className="bulk-tag-list">
            {shown.map((tag) => {
              const count = holding(tag.id);
              return (
                <div key={tag.id}>
                  <span>
                    <strong>{tag.name}</strong>
                    <small>
                      {!tag.active ? 'Inactive · ' : ''}
                      {single ? (count ? 'On this client' : 'Not on this client') : `On ${count} of ${clients.length}`}
                    </small>
                  </span>
                  <Select
                    aria-label={`Change for ${tag.name}`}
                    value={choices[tag.id] ?? ''}
                    onChange={(event) =>
                      setChoices((current) => ({ ...current, [tag.id]: event.target.value as TagChoice }))
                    }
                  >
                    <option value="">No change</option>
                    {tag.active && <option value="ADD">Add</option>}
                    <option value="REMOVE">Remove</option>
                  </Select>
                </div>
              );
            })}
          </div>
        </Form>
      ) : (
        <>
          <p className="confirm-copy">There are no active tags yet. Create them from Manage labels.</p>
          <div className="form-footer">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** A client without records is deleted after an explicit confirmation; others are kept. */
export function DeleteClientDialog({
  client,
  onClose,
  onDeleted,
}: {
  client: Target;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  const impact = useResource<ClientDeletion>(`clients/${client.id}/deletion`);
  return (
    <Modal title="Delete client" onClose={onClose}>
      {impact.loading && !impact.data ? (
        <Loading />
      ) : impact.error ? (
        <ErrorMessage message={impact.error} retry={impact.reload} />
      ) : (
        impact.data &&
        (impact.data.deletable ? (
          <>
            <p className="confirm-copy">{clientDeletionCopy(impact.data.client.name, impact.data.removes)}</p>
            <Form
              submitLabel="Delete client"
              onCancel={onClose}
              onSubmit={async (data) => {
                if (data.get('confirm') !== 'on') throw new Error('Tick the box to confirm.');
                await save(`clients/${client.id}`, { confirm: true }, 'DELETE');
                onDeleted('Client deleted.');
              }}
            >
              <label className="inline-checkbox">
                <input type="checkbox" name="confirm" />I understand this permanently deletes the client
              </label>
            </Form>
          </>
        ) : (
          <>
            <p className="confirm-copy">{impact.data.message}</p>
            <div className="form-footer">
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          </>
        ))
      )}
    </Modal>
  );
}

/** Deletes the chosen clients that have no records and lists those kept. */
export function BulkDeleteDialog({
  clients,
  onClose,
  onDone,
}: {
  clients: Target[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [result, setResult] = useState<BulkDeleteResult | null>(null);
  if (result)
    return (
      <Modal title="Delete clients" onClose={() => onDone(bulkDeleteMessage(result))}>
        <p className="confirm-copy">{bulkDeleteMessage(result).split(' Kept ')[0]}</p>
        {!!result.kept.length && (
          <div className="bulk-kept">
            <strong>Kept {plural(result.kept.length, 'client', 'clients')} with records</strong>
            <ul>
              {result.kept.map((client) => (
                <li key={client.id}>
                  <span>{client.name}</span>
                  <small>{client.blockers.join(', ')}</small>
                </li>
              ))}
            </ul>
            <p className="muted">Archive them instead to keep their history.</p>
          </div>
        )}
        <div className="form-footer">
          <Button onClick={() => onDone(bulkDeleteMessage(result))}>Done</Button>
        </div>
      </Modal>
    );
  return (
    <Modal
      title="Delete clients"
      subtitle={`${plural(clients.length, 'client', 'clients')} selected`}
      onClose={onClose}
    >
      <p className="confirm-copy">
        Delete the selected clients permanently, with their properties, contacts, tags, client hub links and custom
        field values? Clients with requests, quotes, jobs, invoices, payments, deposits, chemical treatment records,
        emailed statements or messages, or files are kept. This cannot be undone.
      </p>
      <Form
        submitLabel="Delete clients"
        onCancel={onClose}
        onSubmit={async (data) => {
          if (data.get('confirm') !== 'on') throw new Error('Tick the box to confirm.');
          setResult(
            await save<BulkDeleteResult>('clients/bulk/delete', {
              clientIds: clients.map((client) => client.id),
              confirm: true,
            }),
          );
        }}
      >
        <label className="inline-checkbox">
          <input type="checkbox" name="confirm" />I understand this permanently deletes the clients without records
        </label>
      </Form>
    </Modal>
  );
}

/** Archiving keeps the client's history; the server refuses while they have open work. */
export function ArchiveClientDialog({
  client,
  archived,
  onClose,
  onDone,
}: {
  client: Target;
  archived: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  return (
    <Modal title={archived ? 'Reactivate this client' : 'Archive this client'} subtitle={client.name} onClose={onClose}>
      <p className="confirm-copy">
        {archived
          ? 'The client is back in your list of active clients, with everything they had.'
          : 'The client leaves your list of active clients and keeps their history. A client with open work cannot be archived; finish or cancel that work first.'}
      </p>
      <Form
        onCancel={onClose}
        submitLabel={archived ? 'Reactivate client' : 'Archive client'}
        onSubmit={async () => {
          await save(`clients/${client.id}`, { archived: !archived }, 'PATCH');
          onDone(archived ? 'Client reactivated.' : 'Client archived.');
        }}
      >
        <></>
      </Form>
    </Modal>
  );
}

/**
 * A subject and message to the client and any of their active contacts. Where it goes follows the mail mode; it
 * appears on the client's Communication tab.
 */
export function EmailClientDialog({
  client,
  onClose,
  onDone,
}: {
  client: Target;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const detail = useResource<Client>(`clients/${client.id}`);
  const choices = detail.data ? emailRecipientChoices(detail.data) : [];
  const [chosen, setChosen] = useState<string[] | null>(null);
  const picked = chosen ?? choices.slice(0, 1).map((choice) => choice.key);
  return (
    <Modal title="Email client" subtitle={client.name} onClose={onClose}>
      {detail.loading && !detail.data ? (
        <Loading />
      ) : detail.error ? (
        <ErrorMessage message={detail.error} retry={detail.reload} />
      ) : !choices.length ? (
        <>
          <p className="confirm-copy">
            This client and their active contacts have no email address. Add one to the client or a contact first.
          </p>
          <div className="form-footer">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : (
        <Form
          submitLabel="Send email"
          onCancel={onClose}
          onSubmit={async (data) => {
            const request = emailRequest(picked, String(data.get('subject') ?? ''), String(data.get('message') ?? ''));
            if ('error' in request) throw new Error(request.error);
            onDone(
              emailQueuedMessage(
                (await save<{ recipients: string[] }>(`clients/${client.id}/email`, request.body)).recipients,
              ),
            );
          }}
        >
          <fieldset className="email-recipients">
            <legend>To</legend>
            {choices.map((choice) => (
              <label key={choice.key} className="inline-checkbox">
                <input
                  type="checkbox"
                  checked={picked.includes(choice.key)}
                  onChange={(event) =>
                    setChosen(
                      event.target.checked ? [...picked, choice.key] : picked.filter((key) => key !== choice.key),
                    )
                  }
                />
                <span>
                  <strong>{choice.name}</strong>
                  <small>
                    {choice.email} · {choice.role}
                  </small>
                </span>
              </label>
            ))}
          </fieldset>
          <Field label="Subject" required>
            <input name="subject" maxLength={200} required />
          </Field>
          <Field label="Message" required hint="Sent as plain text, signed with your company name.">
            <textarea name="message" rows={6} maxLength={5000} required />
          </Field>
        </Form>
      )}
    </Modal>
  );
}

/**
 * A fixed email with a link to the client hub. It cannot be customized; a new link is
 * created when the email is sent, so earlier links stop working.
 */
export function LoginEmailDialog({
  client,
  onClose,
  onDone,
}: {
  client: Target & { email?: string | null };
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  return (
    <Modal title="Send login email" subtitle={client.name} onClose={onClose}>
      {client.email ? (
        <>
          <p className="confirm-copy">
            Email {client.email} a private link to their client hub, where they can review quotes, invoices and
            appointments and request work. The email cannot be customized. Sending it replaces any earlier client hub
            link; the new link works for 7 days.
          </p>
          <Form
            submitLabel="Send login email"
            onCancel={onClose}
            onSubmit={async () => {
              const result = await save<{ to: string }>(`clients/${client.id}/portal-login-email`, {});
              onDone(`Login email ${mailQueuedTo(result.to)}.`);
            }}
          >
            <></>
          </Form>
        </>
      ) : (
        <>
          <p className="confirm-copy">Add an email address to this client before sending a login email.</p>
          <div className="form-footer">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Edit tags, send an email, archive or reactivate, delete, and open in a new tab. */
export function ClientRowMenu({
  client,
  archived,
  canEdit,
  canEmail,
  canArchive,
  canDelete,
  canMerge = false,
  onAction,
}: {
  client: Target;
  archived: boolean;
  canEdit: boolean;
  canEmail: boolean;
  canArchive: boolean;
  canDelete: boolean;
  canMerge?: boolean;
  onAction: (action: 'tags' | 'email' | 'archive' | 'delete' | 'merge') => void;
}) {
  // The menu is placed against the viewport so the table's scroll box cannot clip it; it opens upward near the bottom.
  const ref = useRef<HTMLDetailsElement>(null);
  const [place, setPlace] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const toggled = (event: SyntheticEvent<HTMLDetailsElement>) => {
    const details = event.currentTarget,
      summary = details.querySelector('summary');
    if (!details.open || !summary) {
      setPlace(null);
      return;
    }
    const rect = summary.getBoundingClientRect(),
      right = Math.max(8, window.innerWidth - rect.right);
    setPlace({ top: rect.bottom + 4, right });
  };
  // Without enough room below, it opens upward. Its height depends on the permissions and is larger on a phone.
  useLayoutEffect(() => {
    const summary = ref.current?.querySelector('summary')?.getBoundingClientRect(),
      height = ref.current?.querySelector('[role=menu]')?.getBoundingClientRect().height;
    if (!place?.top || !summary || !height) return;
    if (summary.bottom + 4 + height > window.innerHeight && summary.top - 4 - height >= 0)
      setPlace({ bottom: window.innerHeight - summary.top + 4, right: place.right });
  }, [place]);
  useEffect(() => {
    if (!place) return;
    const close = () => ref.current?.removeAttribute('open');
    const outside = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
        ref.current?.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [place]);
  const choose =
    (action: 'tags' | 'email' | 'archive' | 'delete' | 'merge') => (event: MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.closest('details')?.removeAttribute('open');
      onAction(action);
    };
  return (
    <details ref={ref} className="row-menu" onToggle={toggled}>
      <summary aria-label={`More actions for ${client.name}`}>
        <MoreHorizontal size={16} />
      </summary>
      {place && (
        <div role="menu" style={place}>
          {canEdit && (
            <button type="button" role="menuitem" onClick={choose('tags')}>
              <Tags size={14} />
              Edit tags
            </button>
          )}
          {canEmail && (
            <button type="button" role="menuitem" onClick={choose('email')}>
              <Mail size={14} />
              Send email
            </button>
          )}
          {canArchive && (
            <button type="button" role="menuitem" onClick={choose('archive')}>
              {archived ? <RotateCcw size={14} /> : <Archive size={14} />}
              {archived ? 'Reactivate' : 'Archive'}
            </button>
          )}
          {canMerge && (
            <button type="button" role="menuitem" onClick={choose('merge')}>
              <Merge size={14} />
              Merge client
            </button>
          )}
          {canDelete && (
            <button type="button" role="menuitem" className="danger" onClick={choose('delete')}>
              <Trash2 size={14} />
              Delete
            </button>
          )}
          <a
            role="menuitem"
            href={`/clients/${client.id}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}
          >
            <ArrowUpRight size={14} />
            Open in new tab
          </a>
        </div>
      )}
    </details>
  );
}
