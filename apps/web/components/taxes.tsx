'use client';
import { useState } from 'react';
import { Archive, Plus, Star } from 'lucide-react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { CUSTOM, percent, taxLabel, type Tax } from '@/lib/taxes';
import {
  Badge,
  Button,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loading,
  Modal,
  NumberInput,
  SectionTitle,
  Select,
  value,
} from './ui';

type TaxList = { defaultTaxId: string | null; companyRateBps: number; items: Tax[] };

/** The active taxes, for selects. */
export function useTaxes(enabled = true) {
  return useResource<TaxList>(enabled ? 'taxes' : null);
}

/** Tax choice in document editors: a named rate or group, or a custom rate. */
export function TaxField({
  taxes,
  choice,
  onChoice,
  customPercent,
  onCustomPercent,
  current,
}: {
  taxes: Tax[];
  choice: string;
  onChoice: (choice: string) => void;
  customPercent: number;
  onCustomPercent: (value: number) => void;
  current?: string | null;
}) {
  return (
    <Field
      label="Tax"
      hint={
        choice === CUSTOM && current ? `${current} is no longer an active tax; it saves as a custom rate.` : undefined
      }
    >
      <div className="tax-choice">
        <Select aria-label="Tax" value={choice} onChange={(event) => onChoice(event.target.value)}>
          {taxes
            .filter((tax) => !tax.archived)
            .map((tax) => (
              <option key={tax.id} value={tax.id}>
                {taxLabel(tax)}
                {tax.kind === 'GROUP' ? ` (${tax.components.map((component) => component.name).join(' + ')})` : ''}
              </option>
            ))}
          <option value={CUSTOM}>Custom rate…</option>
        </Select>
        {choice === CUSTOM && (
          <NumberInput
            aria-label="Custom tax rate (%)"
            min="0"
            max="100"
            step="0.01"
            value={customPercent}
            onChange={onCustomPercent}
          />
        )}
      </div>
    </Field>
  );
}

/** Settings card: rates and groups, the default, editing and archiving (administrators edit). */
export function TaxSettings({ canEdit, notify }: { canEdit: boolean; notify: (message: string) => void }) {
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const list = useResource<TaxList>(`taxes?status=${status}`);
  const active = useResource<TaxList>('taxes');
  const [editing, setEditing] = useState<Tax | 'rate' | 'group' | null>(null);
  const [error, setError] = useState('');
  async function act(path: string, body: unknown, message: string, method: 'POST' | 'PATCH' = 'PATCH') {
    setError('');
    try {
      await save(path, body, method);
      notify(message);
      list.reload();
      active.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to update the tax.');
    }
  }
  const rates = (active.data?.items ?? []).filter((tax) => tax.kind === 'RATE');
  return (
    <section className="card tax-settings">
      <SectionTitle
        title="Taxes"
        description="Named tax rates and groups for quotes, jobs and invoices. A group's rate is the sum of its rates, and each rate shows on the document."
        action={
          canEdit && (
            <div className="action-group">
              <Button variant="secondary" onClick={() => setEditing('rate')}>
                <Plus size={15} />
                Tax rate
              </Button>
              <Button variant="secondary" onClick={() => setEditing('group')}>
                <Plus size={15} />
                Tax group
              </Button>
            </div>
          )
        }
      />
      <div className="segmented" aria-label="Tax status">
        {(['active', 'archived'] as const).map((mode) => (
          <button
            key={mode}
            className={status === mode ? 'selected' : ''}
            aria-pressed={status === mode}
            onClick={() => setStatus(mode)}
          >
            {mode === 'active' ? 'Active' : 'Archived'}
          </button>
        ))}
      </div>
      {error && <ErrorMessage message={error} />}
      {list.loading && !list.data ? (
        <Loading />
      ) : list.error ? (
        <ErrorMessage message={list.error} retry={list.reload} />
      ) : !list.data?.items.length ? (
        <Empty
          title={status === 'active' ? 'No named taxes yet' : 'No archived taxes'}
          text={
            status === 'active'
              ? `Documents use a custom rate${list.data ? ` (default ${percent(list.data.companyRateBps)})` : ''} until you add tax rates.`
              : 'Archived taxes stay on the documents that used them.'
          }
        />
      ) : (
        <div className="tax-list">
          {list.data.items.map((tax) => (
            <div key={tax.id} className="tax-row">
              <div>
                <strong>{tax.name}</strong>
                <small>
                  {tax.kind === 'GROUP'
                    ? `Group · ${tax.components.map((component) => `${component.name} ${percent(component.rateBps)}`).join(' + ')}`
                    : 'Rate'}
                  {tax.propertyCount
                    ? ` · ${tax.propertyCount} ${tax.propertyCount === 1 ? 'property' : 'properties'}`
                    : ''}
                </small>
              </div>
              <span className="tax-rate">{percent(tax.rateBps)}</span>
              {tax.isDefault && <Badge status="Default" />}
              {canEdit && (
                <div className="tax-actions">
                  {!tax.archived && !tax.isDefault && (
                    <Button
                      variant="ghost"
                      onClick={() => act('settings', { defaultTaxId: tax.id }, `${tax.name} is now the default tax.`)}
                    >
                      <Star size={14} />
                      Make default
                    </Button>
                  )}
                  {!tax.archived && (
                    <Button variant="ghost" onClick={() => setEditing(tax)}>
                      Edit
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() =>
                      act(
                        `taxes/${tax.id}`,
                        { archived: !tax.archived },
                        tax.archived ? `${tax.name} restored.` : `${tax.name} archived.`,
                      )
                    }
                  >
                    <Archive size={14} />
                    {tax.archived ? 'Restore' : 'Archive'}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="reminder-help">
        Changing or archiving a tax never changes existing quotes, jobs or invoices; they keep the tax they were saved
        with. New documents start with the property's tax, otherwise the default.
      </p>
      {editing && (
        <Modal
          title={editing === 'rate' ? 'New tax rate' : editing === 'group' ? 'New tax group' : `Edit ${editing.name}`}
          onClose={() => setEditing(null)}
        >
          <Form
            submitLabel="Save tax"
            onCancel={() => setEditing(null)}
            onSubmit={async (data) => {
              const kind = editing === 'rate' || editing === 'group' ? editing.toUpperCase() : editing.kind;
              const body =
                kind === 'RATE'
                  ? { name: value(data, 'name').trim(), rateBps: Math.round(Number(value(data, 'rate')) * 100) }
                  : { name: value(data, 'name').trim(), memberIds: data.getAll('memberIds').map(String) };
              if (kind === 'GROUP' && body.memberIds!.length < 2)
                throw new Error('Choose at least two rates for a group.');
              await save(
                typeof editing === 'string' ? 'taxes' : `taxes/${editing.id}`,
                body,
                typeof editing === 'string' ? 'POST' : 'PATCH',
              );
              setEditing(null);
              notify('Tax saved. Existing documents keep their tax.');
              list.reload();
              active.reload();
            }}
          >
            <Field label="Name" required hint="For example GST, PST or VAT.">
              <input
                name="name"
                required
                maxLength={60}
                defaultValue={typeof editing === 'string' ? '' : editing.name}
              />
            </Field>
            {editing === 'rate' || (typeof editing !== 'string' && editing.kind === 'RATE') ? (
              <Field label="Rate (%)" required>
                <input
                  name="rate"
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  required
                  defaultValue={typeof editing === 'string' ? '' : editing.rateBps / 100}
                />
              </Field>
            ) : (
              <fieldset className="tax-members">
                <legend>Rates in this group</legend>
                {rates.length < 2 ? (
                  <p className="reminder-help">Add at least two tax rates first.</p>
                ) : (
                  rates.map((rate) => (
                    <label key={rate.id} className="inline-checkbox">
                      <input
                        type="checkbox"
                        name="memberIds"
                        value={rate.id}
                        defaultChecked={
                          typeof editing !== 'string' && editing.members.some((member) => member.id === rate.id)
                        }
                      />
                      {taxLabel(rate)}
                    </label>
                  ))
                )}
              </fieldset>
            )}
          </Form>
        </Modal>
      )}
    </section>
  );
}

/** Property form field: follow the company default or a custom tax. */
export function PropertyTaxField({ defaultValue }: { defaultValue?: string | null }) {
  const taxes = useTaxes();
  const items = taxes.data?.items ?? [];
  const fallback = items.find((tax) => tax.isDefault);
  return (
    <Field label="Tax" hint="Quotes and invoices for this property start with this tax.">
      <Select key={taxes.data ? 'loaded' : 'loading'} name="taxId" defaultValue={defaultValue ?? ''}>
        <option value="">
          {fallback
            ? `Company default (${taxLabel(fallback)})`
            : `Company default${taxes.data ? ` (${percent(taxes.data.companyRateBps)})` : ''}`}
        </option>
        {items.map((tax) => (
          <option key={tax.id} value={tax.id}>
            {taxLabel(tax)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Company form: the default tax for new documents, a named tax or a custom rate. */
export function DefaultTaxField({ company }: { company: { defaultTaxId?: string | null; taxBps?: number } }) {
  const taxes = useTaxes();
  const [choice, setChoice] = useState(company.defaultTaxId ?? '');
  return (
    <Field
      label="Default tax"
      hint="New quotes, jobs and invoices start with this tax unless the property has its own."
    >
      <div className="tax-choice">
        <Select
          key={taxes.data ? 'loaded' : 'loading'}
          name="defaultTax"
          aria-label="Default tax"
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
        >
          {taxes.data?.items.map((tax) => (
            <option key={tax.id} value={tax.id}>
              {taxLabel(tax)}
            </option>
          ))}
          <option value="">Custom rate…</option>
        </Select>
        {choice === '' && (
          <input
            name="tax"
            aria-label="Default tax rate (%)"
            type="number"
            min="0"
            max="100"
            step="0.01"
            defaultValue={(company.taxBps || 0) / 100}
          />
        )}
      </div>
    </Field>
  );
}
