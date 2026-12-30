'use client';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { money, save, localInputToIso, type LineItem, type Work } from '@/lib/api';
import { ItemImageField } from './item-image';
import { AddToCatalog } from './add-to-catalog';
import type { Product } from '@/lib/api';
import {
  discountLine,
  discountLineHint,
  discountLineNote,
  quoteLinePayload,
  quoteLineState,
} from '@/lib/quote-options';
import { requirementFromForm, requirementToForm, type DepositKind } from '@/lib/deposit-presentation';
import { DepositRequirementFields } from './deposits';
import { editRemovesApproval } from '@/lib/quote-approval';
import { discountBody, discountState, type DiscountKind } from '@/lib/discounts';
import { CUSTOM, taxBody, taxChoice } from '@/lib/taxes';
import { TaxField, useTaxes } from './taxes';
import { quoteDetailsPayload, quoteDetailsState } from '@/lib/quote-details';
import { useResource } from '@/lib/hooks';
import { QuoteDetailsFields } from './quote-details';
import { Button, Field, Form, Modal, Select, value } from './ui';
import type { WorkKind } from './work';

export function DocumentEditor({
  kind,
  record,
  onClose,
  onSaved,
  isAdmin = false,
  catalogEditor = false,
  clientFiles = false,
}: {
  kind: WorkKind;
  record: Work;
  onClose: () => void;
  onSaved: () => void;
  isAdmin?: boolean;
  catalogEditor?: boolean;
  /** May choose item images from the client's files. */ clientFiles?: boolean;
}) {
  // Typed lines with new names can be added to the catalog by catalog editors.
  const catalogAll = useResource<Product[]>(catalogEditor ? 'products?status=all' : null);
  // Quote salesperson, client message, disclaimer and client view.
  // The discount is a fixed amount or a percentage of the subtotal.
  const [discountKind, setDiscountKind] = useState<DiscountKind>(discountState(record).kind);
  // A named tax or a custom rate; a saved named tax is matched by name and rate once taxes load.
  const taxes = useTaxes();
  const [taxPick, setTaxPick] = useState<string | null>(null);
  const [customTax, setCustomTax] = useState((record.taxBps || 0) / 100);
  const taxChoiceNow = taxPick ?? (taxes.data ? taxChoice(record, taxes.data.items) : null);
  const [details, setDetails] = useState(() => quoteDetailsState(record));
  const team = useResource<{ id: string; name: string }[]>(kind === 'quotes' ? 'team' : null);
  const [items, setItems] = useState<LineItem[]>(
    record.lineItems?.length
      ? record.lineItems.map((item) => ({
          name: item.name,
          quantity: Number(item.quantity),
          unitPriceCents: item.unitPriceCents,
          unitCostCents: item.unitCostCents || 0,
          taxable: item.taxable !== false,
          ...(kind === 'quotes' ? { optional: item.optional === true, selected: item.selected !== false } : {}),
          ...(kind !== 'invoices' && item.imageId ? { imageId: item.imageId } : {}),
        }))
      : [{ name: '', quantity: 1, unitPriceCents: 0, unitCostCents: 0, taxable: true }],
  );
  const [depositKind, setDepositKind] = useState<DepositKind>(record.depositKind ?? 'NONE');
  const [depositAmount, setDepositAmount] = useState(requirementToForm(record.depositKind, record.depositValue));
  // Changing an approved quote's accepted terms removes the client's approval, which staff acknowledge.
  const approved = kind === 'quotes' && editRemovesApproval(record);
  const [acknowledge, setAcknowledge] = useState(false);
  // The version these fields show, even if the page loads a newer one while the editor is open.
  const [openedVersion] = useState(record.updatedAt);
  function update(index: number, patch: Partial<LineItem>) {
    setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }
  return (
    <Modal
      title={`Edit ${kind.slice(0, -1)}`}
      subtitle="Update the scope and pricing before moving the work forward."
      onClose={onClose}
      wide
    >
      <Form
        onCancel={onClose}
        submitLabel="Save changes"
        onSubmit={async (data) => {
          await save(
            `${kind}/${record.id}`,
            {
              expectedUpdatedAt: openedVersion,
              title: value(data, 'title'),
              ...(kind !== 'jobs' ? { clientId: record.clientId, propertyId: record.propertyId || undefined } : {}),
              lineItems: kind === 'quotes' ? items.map(quoteLinePayload) : items,
              ...(() => {
                if (!taxChoiceNow) throw new Error('Taxes are still loading; try again.');
                return taxBody(taxChoiceNow, customTax);
              })(),
              ...discountBody(discountKind, Number(value(data, 'discount'))),
              ...(kind === 'quotes'
                ? {
                    deposit: requirementFromForm(depositKind, depositAmount) ?? { kind: 'NONE', value: 0 },
                    ...quoteDetailsPayload(details, isAdmin),
                  }
                : {}),
              ...(approved ? { acknowledgeApprovalChange: acknowledge } : {}),
              ...(kind === 'invoices' && value(data, 'dueAt')
                ? { dueAt: localInputToIso(`${value(data, 'dueAt')}T12:00:00`) }
                : {}),
            },
            'PATCH',
          );
          onSaved();
        }}
      >
        <Field label="Title" required>
          <input name="title" defaultValue={record.title} required />
        </Field>
        <div className="line-editor">
          <div className="line-editor-heading">
            <h3>Products & services</h3>
            <span className="muted">{items.length === 1 ? '1 line item' : `${items.length} line items`}</span>
          </div>
          <div className="line-editor-labels">
            <span>Description</span>
            <span>Qty</span>
            <span>Unit price</span>
            <span>Total</span>
            <span />
          </div>
          {items.map((item, index) => (
            <div key={index}>
              <div className="line-editor-row">
                <input
                  aria-label={`Line ${index + 1} name`}
                  required
                  value={item.name}
                  onChange={(event) => update(index, { name: event.target.value })}
                />
                <input
                  aria-label={`Line ${index + 1} quantity`}
                  type="number"
                  required
                  min="0.01"
                  step="0.01"
                  value={item.quantity}
                  onChange={(event) => update(index, { quantity: Number(event.target.value) })}
                />
                <input
                  aria-label={`Line ${index + 1} unit price`}
                  type="number"
                  required
                  step="0.01"
                  value={item.unitPriceCents / 100}
                  onChange={(event) => update(index, { unitPriceCents: Math.round(Number(event.target.value) * 100) })}
                />
                <strong className={quoteLineState(item) === 'excluded' ? 'excluded' : undefined}>
                  {money(item.quantity * item.unitPriceCents)}
                </strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove line ${index + 1}`}
                  disabled={items.length === 1}
                  onClick={() => setItems((current) => current.filter((_, i) => i !== index))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              <div className="line-cost">
                <label>
                  Unit cost{' '}
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={(item.unitCostCents || 0) / 100}
                    onChange={(event) => update(index, { unitCostCents: Math.round(Number(event.target.value) * 100) })}
                  />
                </label>
                <small>Internal cost for job profitability</small>
                {discountLine(item) ? (
                  <span className="line-tax discount-line-note">{discountLineNote}</span>
                ) : (
                  <label className="line-tax">
                    <input
                      type="checkbox"
                      checked={item.taxable !== false}
                      onChange={(event) => update(index, { taxable: event.target.checked })}
                    />
                    Apply tax to this item
                  </label>
                )}
                {kind === 'quotes' && !discountLine(item) && (
                  <>
                    <label className="line-tax">
                      <input
                        type="checkbox"
                        checked={item.optional === true}
                        onChange={(event) => update(index, { optional: event.target.checked, selected: true })}
                      />
                      Mark as optional
                    </label>
                    {item.optional && (
                      <label className="line-tax">
                        <input
                          type="checkbox"
                          checked={item.selected !== false}
                          onChange={(event) => update(index, { selected: event.target.checked })}
                        />
                        Selected by default
                      </label>
                    )}
                  </>
                )}
                {kind === 'quotes' && (
                  <ItemImageField
                    imageId={item.imageId}
                    label={item.name || `line ${index + 1}`}
                    clientId={clientFiles ? record.clientId : null}
                    onChange={(imageId) => update(index, { imageId })}
                  />
                )}
                {kind === 'jobs' && (
                  <ItemImageField
                    readOnly
                    imageId={item.imageId}
                    label={item.name || `line ${index + 1}`}
                    onChange={() => undefined}
                  />
                )}
                {catalogAll.data && (
                  <AddToCatalog line={item} catalog={catalogAll.data} onAdded={() => void catalogAll.reload()} />
                )}
              </div>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              setItems((current) => [
                ...current,
                { name: '', quantity: 1, unitPriceCents: 0, unitCostCents: 0, taxable: true },
              ])
            }
          >
            <Plus size={15} />
            Add line item
          </Button>
          <small className="line-editor-hint">{discountLineHint}</small>
        </div>
        <div className="form-row">
          <TaxField
            taxes={taxes.data?.items ?? []}
            choice={taxChoiceNow ?? CUSTOM}
            onChoice={setTaxPick}
            customPercent={customTax}
            onCustomPercent={setCustomTax}
            current={taxChoiceNow === CUSTOM ? record.taxName : null}
          />
          <Field label="Discount">
            <div className="discount-input">
              <input
                name="discount"
                aria-label="Discount"
                type="number"
                min="0"
                max={discountKind === 'PERCENT' ? 100 : undefined}
                step="0.01"
                defaultValue={discountState(record).value}
              />
              <Select
                aria-label="Discount type"
                value={discountKind}
                onChange={(event) => setDiscountKind(event.target.value as DiscountKind)}
              >
                <option value="AMOUNT">Amount</option>
                <option value="PERCENT">% of subtotal</option>
              </Select>
            </div>
          </Field>
        </div>
        {approved && (
          <div className="info-note approval-warning">
            <span>
              The client approved this quote. Changing items, amounts, the deposit, the client message or the disclaimer
              removes their approval: the quote stays approved, the accepted version is kept, and you can send it for
              re-approval. The title, due date, salesperson and client view change without affecting the approval.
            </span>
            <label className="inline-checkbox">
              <input type="checkbox" checked={acknowledge} onChange={(event) => setAcknowledge(event.target.checked)} />
              I understand that saving changed terms removes the client&apos;s approval
            </label>
          </div>
        )}
        <div className="info-note">
          Tax and totals are calculated when saved. Discounts reduce tax-exempt items first.
          {kind === 'quotes' &&
            ' Optional items count only while selected; your client can change the selection in the portal before approving.'}
        </div>
        {kind === 'quotes' && (
          <DepositRequirementFields
            kind={depositKind}
            amount={depositAmount}
            fromSchedule={!!record.scheduleDeposit}
            onChange={(next, amount) => {
              setDepositKind(next);
              setDepositAmount(amount);
            }}
          />
        )}
        {kind === 'quotes' && (
          <QuoteDetailsFields
            state={details}
            onChange={setDetails}
            team={team.data ?? []}
            current={record.salesperson}
            canApplyDefault={isAdmin}
          />
        )}
        {kind === 'invoices' && (
          <Field label="Due date">
            <input name="dueAt" type="date" defaultValue={record.dueAt?.slice(0, 10)} />
          </Field>
        )}
      </Form>
    </Modal>
  );
}
