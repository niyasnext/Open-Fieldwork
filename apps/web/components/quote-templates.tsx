'use client';

import { useState } from 'react';
import { FileStack, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, money, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  catalogLinkNote,
  maxTemplates,
  templateBody,
  templateCount,
  templateScope,
  type QuoteTemplate,
  type TemplateLine,
} from '@/lib/quote-templates';
import { lineCents } from '@/lib/quote-options';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, NumberInput, Select, value } from './ui';

/** The templates drawer on the quotes list. Administrators create, edit and delete; others look. */
export function QuoteTemplatesDialog({
  isAdmin,
  onClose,
  notify,
}: {
  isAdmin: boolean;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const resource = useResource<{ items: QuoteTemplate[]; limit: number }>('quote-templates', refresh);
  const [editing, setEditing] = useState<QuoteTemplate | 'new' | null>(null);
  const [deleting, setDeleting] = useState<QuoteTemplate | null>(null);
  const items = resource.data?.items ?? [];
  if (editing)
    return (
      <TemplateEditor
        template={editing === 'new' ? null : editing}
        onCancel={() => setEditing(null)}
        onSaved={(message) => {
          setEditing(null);
          setRefresh((value) => value + 1);
          notify(message);
        }}
      />
    );
  return (
    <Modal title="Quote templates" subtitle={templateScope} onClose={onClose} wide>
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        <>
          <div className="template-toolbar">
            <span className="muted">{templateCount(items.length)}</span>
            {isAdmin && (
              <Button disabled={items.length >= maxTemplates} onClick={() => setEditing('new')}>
                <Plus size={16} />
                New template
              </Button>
            )}
          </div>
          {items.length ? (
            <div className="template-list">
              {items.map((template) => (
                <div key={template.id} className="template-row">
                  <span className="square-icon">
                    <FileStack size={18} />
                  </span>
                  <div>
                    <strong>{template.name}</strong>
                    <small>
                      {template.title} · {template.lineItems.length} line item
                      {template.lineItems.length === 1 ? '' : 's'}
                      {template.deposit.kind !== 'NONE'
                        ? ` · deposit ${template.deposit.kind === 'PERCENT' ? `${template.deposit.value / 100}%` : money(template.deposit.value)}`
                        : ''}
                    </small>
                  </div>
                  {isAdmin && (
                    <div className="action-group">
                      <Button variant="ghost" aria-label={`Edit ${template.name}`} onClick={() => setEditing(template)}>
                        <Pencil size={15} />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`Delete ${template.name}`}
                        onClick={() => setDeleting(template)}
                      >
                        <Trash2 size={15} />
                        Delete
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <Empty
              title="No quote templates yet"
              text={
                isAdmin
                  ? 'Create a template for quotes you send often.'
                  : 'An administrator can create templates for quotes you send often.'
              }
            />
          )}
        </>
      )}
      {deleting && (
        <Modal title="Delete template" onClose={() => setDeleting(null)}>
          <p className="confirm-copy">
            Delete the template “{deleting.name}” permanently? Quotes already created from it are not changed. This
            cannot be undone.
          </p>
          <Form
            submitLabel="Delete template"
            onCancel={() => setDeleting(null)}
            onSubmit={async () => {
              await save(`quote-templates/${deleting.id}`, {}, 'DELETE');
              setDeleting(null);
              setRefresh((value) => value + 1);
              notify('Template deleted.');
            }}
          >
            {null}
          </Form>
        </Modal>
      )}
    </Modal>
  );
}

function TemplateEditor({
  template,
  onCancel,
  onSaved,
}: {
  template: QuoteTemplate | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [lines, setLines] = useState<TemplateLine[]>(
    template?.lineItems.map(({ linked: _linked, ...line }) => line) ?? [
      { name: '', quantity: 1, unitPriceCents: 0, unitCostCents: 0, taxable: true },
    ],
  );
  const [depositKind, setDepositKind] = useState<'NONE' | 'FIXED' | 'PERCENT'>(template?.deposit.kind ?? 'NONE');
  const update = (index: number, next: Partial<TemplateLine>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...next } : line)));
  return (
    <Modal
      title={template ? `Edit “${template.name}”` : 'New quote template'}
      subtitle={catalogLinkNote}
      onClose={onCancel}
      wide
    >
      <Form
        submitLabel={template ? 'Save template' : 'Create template'}
        onCancel={onCancel}
        onSubmit={async (data) => {
          const body = templateBody({
            name: value(data, 'name'),
            title: value(data, 'title'),
            clientMessage: value(data, 'clientMessage'),
            disclaimer: value(data, 'disclaimer'),
            depositKind,
            depositAmount: value(data, 'depositAmount'),
            lineItems: lines,
          });
          await save(
            template ? `quote-templates/${template.id}` : 'quote-templates',
            body,
            template ? 'PATCH' : 'POST',
          );
          onSaved(template ? 'Template saved.' : 'Template created.');
        }}
      >
        <div className="form-row">
          <Field label="Template name" required>
            <input
              name="name"
              defaultValue={template?.name ?? ''}
              maxLength={100}
              required
              placeholder="e.g. Spring clean-up"
            />
          </Field>
          <Field label="Quote title" required>
            <input name="title" defaultValue={template?.title ?? ''} maxLength={500} required />
          </Field>
        </div>
        <div className="line-editor">
          <div className="line-editor-heading">
            <h3>Line items</h3>
            <span className="muted">{lines.length === 1 ? '1 line item' : `${lines.length} line items`}</span>
          </div>
          {lines.map((line, index) => (
            <div key={index} className="line-editor-item">
              <div className="line-editor-row">
                <input
                  aria-label={`Template line ${index + 1} name`}
                  required
                  value={line.name}
                  onChange={(event) => update(index, { name: event.target.value })}
                  placeholder="Service or product name"
                />
                <NumberInput
                  aria-label={`Template line ${index + 1} quantity`}
                  min="0.001"
                  step="0.001"
                  required
                  value={line.quantity}
                  onChange={(number) => update(index, { quantity: number })}
                />
                <NumberInput
                  aria-label={`Template line ${index + 1} unit price`}
                  step="0.01"
                  required
                  value={line.unitPriceCents / 100}
                  onChange={(number) => update(index, { unitPriceCents: Math.round(number * 100) })}
                />
                <strong>{money(lineCents(line.quantity, line.unitPriceCents))}</strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove template line ${index + 1}`}
                  disabled={lines.length === 1}
                  onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="line-options">
                <label className="line-tax">
                  <input
                    type="checkbox"
                    checked={line.taxable !== false}
                    onChange={(event) => update(index, { taxable: event.target.checked })}
                  />
                  Apply tax to this item
                </label>
                {line.unitPriceCents >= 0 && (
                  <label className="line-tax">
                    <input
                      type="checkbox"
                      checked={line.optional === true}
                      onChange={(event) => update(index, { optional: event.target.checked, selected: true })}
                    />
                    Mark as optional
                  </label>
                )}
              </div>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              setLines((current) => [
                ...current,
                { name: '', quantity: 1, unitPriceCents: 0, unitCostCents: 0, taxable: true },
              ])
            }
          >
            <Plus size={15} />
            Add line item
          </Button>
        </div>
        <div className="form-row">
          <Field label="Required deposit">
            <Select value={depositKind} onChange={(event) => setDepositKind(event.target.value as typeof depositKind)}>
              <option value="NONE">No deposit</option>
              <option value="PERCENT">Percentage of the total</option>
              <option value="FIXED">Fixed amount</option>
            </Select>
          </Field>
          {depositKind !== 'NONE' && (
            <Field label={depositKind === 'PERCENT' ? 'Deposit (%)' : 'Deposit amount'} required>
              <input
                name="depositAmount"
                type="number"
                min="0.01"
                step="0.01"
                required
                defaultValue={template && template.deposit.kind === depositKind ? template.deposit.value / 100 : ''}
              />
            </Field>
          )}
        </div>
        <Field label="Client message">
          <textarea name="clientMessage" rows={2} maxLength={4000} defaultValue={template?.clientMessage ?? ''} />
        </Field>
        <Field label="Contract / disclaimer">
          <textarea name="disclaimer" rows={3} maxLength={5000} defaultValue={template?.disclaimer ?? ''} />
        </Field>
      </Form>
    </Modal>
  );
}

/** The new-quote form's "Start from a template" choice. */
export function TemplatePicker({ onApply }: { onApply: (template: QuoteTemplate) => void }) {
  const resource = useResource<{ items: QuoteTemplate[] }>('quote-templates');
  const [error, setError] = useState('');
  if (!resource.data?.items.length) return null;
  return (
    <Field label="Start from a template" hint="Fills in the title, line items, deposit, client message and disclaimer.">
      <Select
        aria-label="Quote template"
        value=""
        onChange={async (event) => {
          const id = event.target.value;
          if (!id) return;
          setError('');
          try {
            onApply(await api<QuoteTemplate>(`quote-templates/${id}/apply`));
          } catch (caught) {
            setError(caught instanceof Error ? caught.message : 'The template could not be applied.');
          }
        }}
      >
        <option value="">Choose a template…</option>
        {resource.data.items.map((template) => (
          <option key={template.id} value={template.id}>
            {template.name}
          </option>
        ))}
      </Select>
      {error && <ErrorMessage message={error} />}
    </Field>
  );
}
