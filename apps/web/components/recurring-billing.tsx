'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowRight, CalendarDays, FileText, Pencil, Plus, Receipt, Settings2, Trash2 } from 'lucide-react';
import {
  companyDateKey,
  date,
  getTimeZone,
  localInputToIso,
  money,
  save,
  type LineItem,
  type Visit,
  type Work,
  visitTime,
  visitTimeRange,
} from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { discountLine, discountLineNote } from '@/lib/quote-options';
import { Badge, Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select, value } from './ui';

type BillingBasis = 'MANUAL' | 'PER_VISIT' | 'FIXED_PERIOD';
type PricedVisit = Visit & {
  pricingCustomized: boolean;
  lineItems: LineItem[];
  subtotalCents: number;
  taxBps: number;
  taxCents: number;
  totalCents: number;
};
type BillingData = {
  basis: BillingBasis;
  cadence: 'MANUAL';
  invoices: Work[];
  billedPeriods: { invoiceId: string; periodStart: string; periodEnd: string }[];
  completedUnbilledVisits: PricedVisit[];
};
type VisitPricing = { id: string; taxBps: number; pricingCustomized: boolean; lineItems: LineItem[] };

export function RecurringBilling({
  job,
  refresh,
  notify,
}: {
  job: Work;
  refresh: number;
  notify: (message: string) => void;
}) {
  const resource = useResource<BillingData>(`jobs/${job.id}/billing`, refresh);
  const [modal, setModal] = useState<'setup' | 'invoice' | null>(null);
  const [pricingVisit, setPricingVisit] = useState<Visit | null>(null);
  const router = useRouter();
  const data = resource.data;
  const activeInvoices = data?.invoices.filter((invoice) => invoice.status !== 'VOID') || [];
  return (
    <section id="recurring-billing" className="card recurring-billing">
      <SectionTitle
        title="Recurring billing"
        description="Create invoices when you’re ready to bill."
        action={
          data &&
          activeInvoices.length === 0 &&
          job.status === 'ACTIVE' && (
            <Button variant="secondary" onClick={() => setModal('setup')}>
              <Settings2 size={14} />
              {data.basis === 'MANUAL' ? 'Set up billing' : 'Change billing'}
            </Button>
          )
        }
      />
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        data && (
          <>
            <div className="billing-summary">
              <span className="square-icon">
                <Receipt size={20} />
              </span>
              <div>
                <strong>
                  {data.basis === 'PER_VISIT'
                    ? 'Bill for completed visits'
                    : data.basis === 'FIXED_PERIOD'
                      ? 'Fixed price per billing period'
                      : 'Choose how to bill this job'}
                </strong>
                <p>
                  {data.basis === 'PER_VISIT'
                    ? 'Each completed visit uses its saved pricing. The job discount is applied once per invoice.'
                    : data.basis === 'FIXED_PERIOD'
                      ? `The current job price is ${money(job.totalCents)} per period, independent of visit count. No prorating is applied.`
                      : 'Set up per-visit or fixed-period billing to create invoices tied to this recurring job.'}
                </p>
                <small>
                  Create each draft explicitly. The invoicing plan controls staff reminders; it does not issue invoices
                  or collect payments.
                </small>
              </div>
            </div>
            {data.basis !== 'MANUAL' && job.status !== 'ARCHIVED' && (
              <div className="billing-create">
                <div>
                  <strong>
                    {data.basis === 'PER_VISIT'
                      ? `${data.completedUnbilledVisits.length} completed visits ready to bill`
                      : 'Ready for the next billing period?'}
                  </strong>
                  <p>
                    {activeInvoices.length
                      ? 'The billing method is locked because this job has invoices.'
                      : 'The billing method locks when the first invoice is created.'}
                  </p>
                </div>
                <Button
                  onClick={() => setModal('invoice')}
                  disabled={data.basis === 'PER_VISIT' && !data.completedUnbilledVisits.length}
                >
                  <Plus size={15} />
                  Create draft invoice
                </Button>
              </div>
            )}
            <div className="billing-invoices">
              <h3>Invoices for this job</h3>
              {data.invoices.length ? (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Invoice</th>
                        <th scope="col">Status</th>
                        <th scope="col">Service period</th>
                        <th scope="col" className="numeric">
                          This job / invoice total
                        </th>
                        <th scope="col" />
                      </tr>
                    </thead>
                    <tbody>
                      {data.invoices.map((invoice) => (
                        <tr key={invoice.id}>
                          <td>
                            <Link href={`/invoices/${invoice.id}`}>
                              <strong>Invoice #{invoice.number}</strong>
                            </Link>
                          </td>
                          <td>
                            <Badge status={invoice.status} />
                          </td>
                          <td>
                            {invoice.periodStart && invoice.periodEnd ? (
                              <span className="billing-period">
                                {date(invoice.periodStart)} – {date(invoice.periodEnd)}
                                <small>End date excluded</small>
                              </span>
                            ) : invoice.sourceJobs
                                ?.find((source) => source.jobId === job.id)
                                ?.charges.some((charge) => charge.kind === 'FIXED_PERIOD') ? (
                              'See invoice charge periods'
                            ) : (
                              'Selected visits'
                            )}
                          </td>
                          <td className="numeric">
                            <strong>
                              {money(
                                invoice.sourceJobs?.find((source) => source.jobId === job.id)?.totalCents ??
                                  invoice.totalCents,
                              )}
                            </strong>
                            {(invoice.sourceJobs?.length || 0) > 1 && (
                              <small className="cell-note">{money(invoice.totalCents)} full invoice</small>
                            )}
                          </td>
                          <td>
                            <Link
                              className="icon-link"
                              href={`/invoices/${invoice.id}`}
                              aria-label={`View invoice ${invoice.number}`}
                            >
                              <ArrowRight size={15} />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty
                  title="No billing cycles invoiced yet"
                  text="Your draft and issued invoices for this job will appear here."
                />
              )}
            </div>
            {!!job.visits?.some((visit) => ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status)) && (
              <div className="visit-pricing-section">
                <h3>Upcoming visit prices</h3>
                <p>Adjust an individual visit before completing it. Completed or billed prices are locked.</p>
                {job.visits
                  .filter((visit) => ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status))
                  .map((visit) => (
                    <div className="visit-price-row" key={visit.id}>
                      <CalendarDays size={17} />
                      <div>
                        <strong>{date(visit.startAt)}</strong>
                        <small>{visitTimeRange(visit)}</small>
                      </div>
                      <Badge status={visit.status} />
                      <Button variant="ghost" onClick={() => setPricingVisit(visit)}>
                        <Pencil size={13} />
                        Edit visit price
                      </Button>
                    </div>
                  ))}
              </div>
            )}
          </>
        )
      )}
      {modal === 'setup' && data && (
        <Modal
          title="Set up recurring billing"
          subtitle="Choose how this job’s invoices will be priced."
          onClose={() => setModal(null)}
        >
          <Form
            onCancel={() => setModal(null)}
            submitLabel="Save billing method"
            onSubmit={async (form) => {
              await save(`jobs/${job.id}/billing`, { basis: value(form, 'basis') }, 'PATCH');
              setModal(null);
              notify('Recurring billing method saved.');
            }}
          >
            <Field label="Billing method">
              <Select name="basis" defaultValue={data.basis === 'MANUAL' ? 'PER_VISIT' : data.basis}>
                <option value="PER_VISIT">Per completed visit</option>
                <option value="FIXED_PERIOD">Fixed price per period</option>
              </Select>
            </Field>
            <p className="confirm-copy">
              Per-visit billing uses the saved prices for each completed visit. Fixed-period billing charges the job
              price once for your selected period. You create each draft invoice yourself; no invoices are sent
              automatically.
            </p>
            <p className="confirm-copy">The method cannot be changed after an invoice is created.</p>
          </Form>
        </Modal>
      )}
      {modal === 'invoice' && data && (
        <BillingInvoiceForm
          job={job}
          billing={data}
          onClose={() => setModal(null)}
          onCreated={(invoice) => {
            setModal(null);
            notify('Recurring invoice draft created.');
            router.push(`/invoices/${invoice.id}`);
          }}
        />
      )}
      {pricingVisit && (
        <VisitPricingEditor
          visit={pricingVisit}
          onClose={() => setPricingVisit(null)}
          onSaved={(message) => {
            setPricingVisit(null);
            notify(message ?? 'Visit pricing updated.');
          }}
        />
      )}
    </section>
  );
}

function BillingInvoiceForm({
  job,
  billing,
  onClose,
  onCreated,
}: {
  job: Work;
  billing: BillingData;
  onClose: () => void;
  onCreated: (invoice: Work) => void;
}) {
  const [selection, setSelection] = useState<'visits' | 'period'>(
    billing.basis === 'FIXED_PERIOD' ? 'period' : 'visits',
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const all = billing.completedUnbilledVisits.map((visit) => visit.id);
  return (
    <Modal
      title="Create recurring invoice"
      subtitle={`Create a draft for review. Dates and times are in ${getTimeZone()}.`}
      onClose={onClose}
      wide
    >
      <Form
        onCancel={onClose}
        submitLabel="Create draft invoice"
        onSubmit={async (form) => {
          const body: {
            idempotencyKey: string;
            visitIds?: string[];
            periodStart?: string;
            periodEnd?: string;
            dueAt?: string;
          } = { idempotencyKey };
          if (selection === 'visits') {
            if (!selected.length) throw new Error('Select at least one completed visit.');
            if (selected.length > 52) throw new Error('Select up to 52 visits per invoice.');
            body.visitIds = selected;
          } else {
            body.periodStart = localInputToIso(`${value(form, 'periodStart')}T00:00:00`);
            body.periodEnd = localInputToIso(`${value(form, 'periodEnd')}T00:00:00`);
            if (new Date(body.periodEnd) <= new Date(body.periodStart))
              throw new Error('The period end must be after its start.');
          }
          if (value(form, 'dueAt')) body.dueAt = localInputToIso(`${value(form, 'dueAt')}T12:00:00`);
          onCreated(await save<Work>(`jobs/${job.id}/billing-invoices`, body));
        }}
      >
        {billing.basis === 'PER_VISIT' && (
          <Field label="Choose the visits to invoice">
            <Select value={selection} onChange={(event) => setSelection(event.target.value as 'visits' | 'period')}>
              <option value="visits">Select completed visits</option>
              <option value="period">All completed unbilled visits in a date range</option>
            </Select>
          </Field>
        )}
        {selection === 'visits' ? (
          <div className="billing-visit-selection">
            <div className="billing-selection-heading">
              <strong>{selected.length} visits selected</strong>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setSelected(selected.length === all.length ? [] : all.slice(0, 52))}
              >
                {selected.length === all.length ? 'Clear selection' : 'Select all (up to 52)'}
              </Button>
            </div>
            {billing.completedUnbilledVisits.map((visit) => (
              <label key={visit.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(visit.id)}
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked ? [...current, visit.id] : current.filter((id) => id !== visit.id),
                    )
                  }
                />
                <div>
                  <strong>
                    {date(visit.startAt)} · {visitTime(visit)}
                  </strong>
                  <small>
                    {visit.lineItems.map((item) => item.name).join(', ')}
                    {visit.pricingCustomized && ' · Custom visit price'}
                  </small>
                </div>
                <strong>{money(visit.totalCents)}</strong>
              </label>
            ))}
            <p>
              Visit amounts are saved prices before the invoice-level discount. The invoice total is calculated by the
              server when created.
            </p>
          </div>
        ) : (
          <>
            <div className="form-row">
              <Field label="Period starts (inclusive)" required>
                <input name="periodStart" type="date" required defaultValue={companyDateKey(new Date())} />
              </Field>
              <Field label="Period ends (exclusive)" required>
                <input name="periodEnd" type="date" required />
              </Field>
            </div>
            <p className="confirm-copy">
              {billing.basis === 'FIXED_PERIOD'
                ? 'The job price is charged once for this period. Existing periods, including draft invoices, cannot overlap. Adjacent periods are allowed.'
                : 'Include completed, unbilled visits whose scheduled start is on or after the start date and before the end date.'}
            </p>
          </>
        )}
        <Field label="Payment due date">
          <input name="dueAt" type="date" />
        </Field>
        <div className="info-note">
          <FileText size={17} />
          <span>
            This creates a draft invoice. Its recurring prices and selected visits are locked to prevent the same work
            being billed twice. Review the invoice before issuing it.
          </span>
        </div>
      </Form>
    </Modal>
  );
}

function VisitPricingEditor({
  visit,
  onClose,
  onSaved,
}: {
  visit: Visit;
  onClose: () => void;
  onSaved: (message?: string) => void;
}) {
  const resource = useResource<VisitPricing>(`visits/${visit.id}/pricing`);
  return (
    <Modal
      title="Edit visit pricing"
      subtitle={`${date(visit.startAt)} · ${visitTime(visit)} · ${getTimeZone()}`}
      onClose={onClose}
      wide
    >
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        resource.data && <VisitPriceForm pricing={resource.data} onClose={onClose} onSaved={onSaved} />
      )}
    </Modal>
  );
}

function VisitPriceForm({
  pricing,
  onClose,
  onSaved,
}: {
  pricing: VisitPricing;
  onClose: () => void;
  onSaved: (message?: string) => void;
}) {
  // The same prices for this job's later scheduled, unbilled visits.
  const [future, setFuture] = useState(false);
  const [items, setItems] = useState<LineItem[]>(
    pricing.lineItems.map((item) => ({
      name: item.name,
      quantity: Number(item.quantity),
      unitPriceCents: item.unitPriceCents,
      unitCostCents: item.unitCostCents || 0,
      taxable: item.taxable !== false,
    })),
  );
  const update = (index: number, patch: Partial<LineItem>) =>
    setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  return (
    <Form
      onCancel={onClose}
      submitLabel={future ? 'Save and update future visits' : 'Save visit pricing'}
      onSubmit={async (form) => {
        if (!items.length) throw new Error('Add at least one line item.');
        const saved = await save<{ updatedFuture?: number }>(
          `visits/${pricing.id}/pricing`,
          {
            lineItems: items,
            taxBps: Math.round(Number(value(form, 'tax')) * 100),
            ...(future ? { applyToFuture: true } : {}),
          },
          'PATCH',
        );
        onSaved(
          future
            ? `Visit pricing updated for this visit and ${saved.updatedFuture ?? 0} later ${saved.updatedFuture === 1 ? 'visit' : 'visits'}.`
            : undefined,
        );
      }}
    >
      <div className="line-editor">
        <div className="line-editor-heading">
          <h3>Services for this visit</h3>
        </div>
        <div className="line-editor-labels">
          <span>Description</span>
          <span>Qty</span>
          <span>Unit price</span>
          <span>Line amount</span>
          <span />
        </div>
        {items.map((item, index) => (
          <div key={index}>
            <div className="line-editor-row">
              <input
                aria-label={`Visit line ${index + 1} name`}
                required
                value={item.name}
                onChange={(event) => update(index, { name: event.target.value })}
              />
              <input
                aria-label={`Visit line ${index + 1} quantity`}
                type="number"
                min="0.001"
                step="0.001"
                required
                value={item.quantity}
                onChange={(event) => update(index, { quantity: Number(event.target.value) })}
              />
              <input
                aria-label={`Visit line ${index + 1} unit price`}
                type="number"
                step="0.01"
                required
                value={item.unitPriceCents / 100}
                onChange={(event) => update(index, { unitPriceCents: Math.round(Number(event.target.value) * 100) })}
              />
              <strong>{money(item.quantity * item.unitPriceCents)}</strong>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove visit line ${index + 1}`}
                disabled={items.length === 1}
                onClick={() => setItems((current) => current.filter((_, i) => i !== index))}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <div className="line-cost">
              <label>
                Unit cost
                <input
                  aria-label={`Visit line ${index + 1} unit cost`}
                  type="number"
                  min="0"
                  step="0.01"
                  value={(item.unitCostCents || 0) / 100}
                  onChange={(event) => update(index, { unitCostCents: Math.round(Number(event.target.value) * 100) })}
                />
              </label>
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
            </div>
          </div>
        ))}
        <Button
          variant="ghost"
          type="button"
          onClick={() =>
            setItems((current) => [
              ...current,
              { name: '', quantity: 1, unitPriceCents: 0, unitCostCents: 0, taxable: true },
            ])
          }
        >
          <Plus size={15} />
          Add visit line item
        </Button>
      </div>
      <Field label="Visit tax rate (%)">
        <input name="tax" type="number" min="0" max="100" step="0.01" defaultValue={pricing.taxBps / 100} />
      </Field>
      <label className="inline-checkbox">
        <input type="checkbox" checked={future} onChange={(event) => setFuture(event.target.checked)} />
        Also use these prices for this job’s later scheduled visits that are not billed yet
      </label>
      <p className="confirm-copy">
        These prices apply only to this visit and remain unchanged when the job’s base prices change. Visit prices lock
        when the visit is completed. Selected visits must use the same tax rate to appear on one invoice.
      </p>
    </Form>
  );
}
