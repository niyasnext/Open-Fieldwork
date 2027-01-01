'use client';
import Link from 'next/link';
import { RecordProblem } from './record-problem';
import { emptyWork } from '@/lib/empty-list';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BadgeCheck,
  CalendarDays,
  Check,
  ChevronRight,
  CreditCard,
  Eye,
  FileStack,
  FileText,
  Mail,
  MapPin,
  Plus,
  RotateCcw,
  Send,
  Trash2,
} from 'lucide-react';
import {
  date,
  humanize,
  amountField,
  money,
  save,
  localInputToIso,
  type Client,
  type LineItem,
  type Product,
  type User,
  type Work,
} from '@/lib/api';
import { ItemImageField, ItemImageThumb } from './item-image';
import { catalogLine, itemImageSrc } from '@/lib/item-images';
import { AddToCatalog } from './add-to-catalog';
import { InvoiceClientView } from './invoice-client-view';
import { catalogEditorRule } from '@/lib/catalog';
import { useCreateForm, useResource, usePhone } from '@/lib/hooks';
import {
  Badge,
  Button,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loading,
  Modal,
  MoreActions,
  NumberInput,
  SearchField,
  SectionTitle,
  Select,
  cents,
  optional,
  value,
} from './ui';
import type { PageProps } from './workspace';
import { DocumentEditor } from './document-editor';
import { VisitForm } from './visit-form';
import { JobOperations } from './job-operations';
import { NotesCard } from './notes-card';
import { JobVisits } from './checklists/job-visits';
import { RequestWorkflow } from './request-workflow';
import { RecurringBilling } from './recurring-billing';
import { InvoiceProgress, PaymentScheduleCard, QuotePaymentScheduleCard } from './payment-schedule';
import { JobSignatures } from './job-signatures';
import { JobFollowUpsCard } from './job-follow-ups';
import { JobCostingCard } from './job-costing';
import { PdfDownload } from './pdf-download';
import { DocumentReminderCard } from './reminders/document-reminders';
import { CollectionFollowUpCard } from './invoicing/collection-follow-up';
import { JobInvoicingPlan } from './invoicing/job-plan';
import { InvoiceSources } from './invoicing/invoice-sources';
import { invoiceAmountsEditable } from '@/lib/batch-invoicing-presentation';
import { DepositRequirementFields, InvoiceDeposits, QuoteDeposits } from './deposits';
import { QuoteApproval } from './quote-approval';
import { QuoteClientDetails, QuoteDetailsFields } from './quote-details';
import { quoteDefaults, quoteDetailsPayload, quoteDetailsState } from '@/lib/quote-details';
import { requirementFromForm, type DepositKind } from '@/lib/deposit-presentation';
import { discountBody, discountLabel, previewDiscountCents, type DiscountKind } from '@/lib/discounts';
import { CUSTOM, taxBody, taxRows } from '@/lib/taxes';
import { TaxField, useTaxes } from './taxes';
import {
  discountLine,
  discountLineHint,
  discountLineNote,
  hasOptionalItems,
  includedPreviewCents,
  lineCents,
  optionalSummary,
  quoteLineLabel,
  quoteLinePayload,
  quoteLineState,
} from '@/lib/quote-options';
import { InvoiceDeliveryDialog, InvoiceEmailDialog } from './invoicing/delivery';
import { can, canCreate, seesClientHub, type Area, type Requirement } from '@/lib/permissions';
import {
  archiveQuoteCopy,
  archivedQuoteNote,
  quoteActionNotice,
  quoteActions,
  similarNotice,
} from '@/lib/quote-states';
import { requestAttention, requestBadge } from '@/lib/request-status';
import { jobActionNotice, jobSortOptions, jobStatusFilters, matchesJobFilter, sortJobs } from '@/lib/job-status';
import { CloseJobDialog, DeleteJobDialog, SimilarDialog } from './job-actions';
import { DeleteDraftInvoiceDialog } from './invoice-deletion';
import { WhatsappButton } from './whatsapp';
import { InvoicePayments } from './refunds';
import { InvoiceOnlinePayments, InvoicePartialPayments, QuoteOnlinePayments } from './online-payments';
import { CustomFieldInputs, CustomFieldsCard, customFieldsBody } from './custom-fields';
import { IssueInvoiceDialog, ResendQuoteDialog, SendQuoteDialog } from './email-attachments';
import { RequestActivityButton } from './request-activity';
import { JobKeyMetrics } from './job-metrics';
import { RequestFormAnswers } from './request-forms';
import { BookingApproval } from './online-booking';
import { previewHref } from '@/lib/portal-preview';
import { QuoteTemplatesDialog, TemplatePicker } from './quote-templates';
import { applyTemplate } from '@/lib/quote-templates';
import { mailFor, mailNotDelivered, mailOnly } from '@/lib/mail-delivery';

export type WorkKind = 'requests' | 'quotes' | 'jobs' | 'invoices';
const singular: Record<WorkKind, string> = { requests: 'request', quotes: 'quote', jobs: 'job', invoices: 'invoice' };

export function WorkList({ kind, refresh, notify, user }: PageProps & { kind: WorkKind }) {
  const resource = useResource<Work[]>(kind, refresh);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const creates = canCreate(user, kind);
  const [create, setCreate] = useCreateForm(creates);
  const [deliver, setDeliver] = useState(false);
  const [templates, setTemplates] = useState(false);
  const delivered = useRef(false);
  const router = useRouter();
  // The dashboard links straight to a status, such as bookings that need approval.
  useEffect(() => {
    setSearch('');
    setStatus(new URLSearchParams(window.location.search).get('status') || 'all');
  }, [kind]);
  const records = resource.data || [];
  // Requests filter and display by the status they show (Unscheduled, Today, Upcoming, Overdue …).
  // Jobs sort by client, number, next visit, status or total (newest first by default).
  const [jobSort, setJobSort] = useState('newest');
  const filtered = records.filter(
    (record) =>
      `${record.title} ${record.client?.name} ${record.number}`.toLowerCase().includes(search.toLowerCase()) &&
      (kind === 'jobs' ? matchesJobFilter(record, status) : status === 'all' || requestBadge(record) === status),
  );
  const rows = kind === 'jobs' ? sortJobs(filtered, jobSort, new Date()) : filtered;
  const attention = kind === 'requests' ? requestAttention(records) : null;
  return (
    <>
      {kind !== 'jobs' && (
        <div className="summary-strip">
          <div>
            <span className="summary-icon">
              <FileText size={19} />
            </span>
            <div>
              <small>Total {kind}</small>
              <strong>{resource.loading ? '—' : records.length}</strong>
            </div>
          </div>
          <div>
            <span className="summary-icon green">
              <Check size={19} />
            </span>
            <div>
              <small>{kind === 'invoices' ? 'Paid' : kind === 'quotes' ? 'Approved' : 'Converted'}</small>
              <strong>
                {resource.loading
                  ? '—'
                  : records.filter((record) => ['PAID', 'APPROVED', 'COMPLETED', 'CONVERTED'].includes(record.status))
                      .length}
              </strong>
            </div>
          </div>
          {kind !== 'requests' && (
            <div>
              <span className="summary-icon amber">
                <CreditCard size={19} />
              </span>
              <div>
                <small>{kind === 'invoices' ? 'Outstanding balance' : 'Total value'}</small>
                <strong>
                  {resource.loading
                    ? '—'
                    : money(
                        records
                          .filter(
                            (record) => kind !== 'invoices' || ['ISSUED', 'PARTIALLY_PAID'].includes(record.status),
                          )
                          .reduce(
                            (total, record) =>
                              total + (record.totalCents || 0) - (kind === 'invoices' ? record.paidCents || 0 : 0),
                            0,
                          ),
                      )}
                </strong>
              </div>
            </div>
          )}
          {attention && (
            <div>
              <span className="summary-icon amber">
                <CalendarDays size={19} />
              </span>
              <div>
                <small>Needs attention</small>
                <strong>
                  {resource.loading
                    ? '—'
                    : attention.approval + attention.overdue + attention.unscheduled + attention.assessed}
                </strong>
                <small className="summary-detail">
                  {attention.approval
                    ? `${attention.approval} ${attention.approval === 1 ? 'needs' : 'need'} approval · `
                    : ''}
                  {attention.overdue} overdue · {attention.unscheduled} unscheduled · {attention.assessed} assessed
                </small>
              </div>
            </div>
          )}
        </div>
      )}
      {kind === 'jobs' && user.role !== 'FIELD' && (
        <JobKeyMetrics refresh={refresh} filter={status} onFilter={setStatus} />
      )}
      <section className="card table-card">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <SearchField value={search} onChange={setSearch} placeholder={`Search ${kind}…`} />
            <Select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="all">All statuses</option>
              {kind === 'jobs'
                ? jobStatusFilters.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))
                : [...new Set(records.map(requestBadge))].map((status) => (
                    <option key={status} value={status}>
                      {humanize(status)}
                    </option>
                  ))}
            </Select>
            {kind === 'jobs' && (
              <Select aria-label="Sort jobs" value={jobSort} onChange={(event) => setJobSort(event.target.value)}>
                {jobSortOptions
                  .filter(
                    (option) =>
                      !option.pricing ||
                      user.role === 'ADMIN' ||
                      (user.role === 'OFFICE' && can(user, { switch: 'showPricing' })),
                  )
                  .map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
              </Select>
            )}
          </div>
          {user.role !== 'FIELD' && (
            <div className="action-group">
              {kind === 'invoices' && can(user, { area: 'invoices', level: 'EDIT' }) && (
                <Button variant="secondary" onClick={() => setDeliver(true)}>
                  <Send size={15} />
                  Deliver invoices
                </Button>
              )}
              {kind === 'quotes' &&
                can(user, { area: 'quotes', level: 'EDIT' }) &&
                can(user, { switch: 'showPricing' }) && (
                  <Button variant="secondary" onClick={() => setTemplates(true)}>
                    <FileStack size={15} />
                    Templates
                  </Button>
                )}
              {creates && (
                <Button onClick={() => setCreate(true)}>
                  <Plus size={17} />
                  New {singular[kind]}
                </Button>
              )}
            </div>
          )}
        </div>
        {resource.loading ? (
          <Loading />
        ) : resource.error ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : rows.length ? (
          <WorkTable kind={kind} rows={rows} showFinancial={user.role !== 'FIELD'} />
        ) : (
          <Empty
            {...emptyWork(kind, {
              filtered: !!search || status !== 'all',
              creates,
              field: user.role === 'FIELD',
            })}
            action={
              creates &&
              !search &&
              status === 'all' && (
                <Button onClick={() => setCreate(true)}>
                  <Plus size={16} />
                  Create {singular[kind]}
                </Button>
              )
            }
          />
        )}
        <div className="table-footer">
          {rows.length} {rows.length === 1 ? singular[kind] : kind}
        </div>
      </section>
      {create && creates && (
        <WorkCreator
          kind={kind}
          isAdmin={user.role === 'ADMIN'}
          clientFiles={user.role !== 'FIELD' && can(user, { switch: 'filesAndMedia' })}
          catalogEditor={catalogEditorRule((requirement) => can(user, requirement))}
          onClose={() => setCreate(false)}
          onCreated={(record) => {
            setCreate(false);
            notify(`${humanize(singular[kind])} created.`);
            router.push(`/${kind}/${record.id}`);
          }}
        />
      )}
      {templates && (
        <QuoteTemplatesDialog isAdmin={user.role === 'ADMIN'} onClose={() => setTemplates(false)} notify={notify} />
      )}
      {deliver && (
        <InvoiceDeliveryDialog
          onClose={() => {
            setDeliver(false);
            if (delivered.current) {
              delivered.current = false;
              notify('Invoice delivery recorded.');
            }
          }}
          onDelivered={() => {
            delivered.current = true;
          }}
        />
      )}
    </>
  );
}

export function WorkTable({
  kind,
  rows,
  showFinancial = true,
}: {
  kind: WorkKind;
  rows: Work[];
  showFinancial?: boolean;
}) {
  // On a phone the whole card opens the record, so the client is text there; their page is a tap away from the record.
  const phone = usePhone();
  // The roles are written out because Safari drops those of a table whose rows are laid out as cards.
  return (
    <div className="table-scroll">
      <table className="stack" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">
              {humanize(singular[kind])}
            </th>
            <th role="columnheader" scope="col">
              Client
            </th>
            <th role="columnheader" scope="col">
              Status
            </th>
            {kind !== 'requests' && showFinancial && (
              <th role="columnheader" scope="col" className="numeric">
                Amount
              </th>
            )}
            <th role="columnheader" scope="col">
              {kind === 'invoices' ? 'Due date' : 'Created'}
            </th>
            <th role="columnheader" scope="col">
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((record) => (
            <tr role="row" key={record.id}>
              <td role="cell">
                <Link className="record-link card-link" href={`/${kind}/${record.id}`}>
                  <strong>{record.title}</strong>
                  <small>
                    {humanize(singular[kind])}
                    {record.number ? ` #${record.number}` : ''}
                  </small>
                </Link>
              </td>
              <td role="cell">
                {record.client && !phone ? (
                  <Link href={`/clients/${record.clientId}`}>{record.client.name}</Link>
                ) : (
                  (record.client?.name ?? '—')
                )}
              </td>
              <td role="cell">
                <Badge status={requestBadge(record)} />
              </td>
              {kind !== 'requests' && showFinancial && (
                <td role="cell" className="numeric strong cell-end">
                  {money(record.totalCents)}
                </td>
              )}
              <td role="cell" className="muted" data-label={kind === 'invoices' ? 'Due' : 'Created'}>
                {date(kind === 'invoices' ? record.dueAt : record.createdAt)}
              </td>
              <td role="cell" className="cell-open">
                <Link className="icon-link" aria-label={`Open ${record.title}`} href={`/${kind}/${record.id}`}>
                  <ChevronRight size={18} />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function WorkCreator({
  kind,
  onClose,
  onCreated,
  isAdmin = false,
  catalogEditor = false,
  clientFiles = false,
}: {
  kind: WorkKind;
  onClose: () => void;
  onCreated: (record: Work) => void;
  isAdmin?: boolean;
  catalogEditor?: boolean;
  /** May choose item images from the client's files. */ clientFiles?: boolean;
}) {
  // Typed lines with new names can be added to the catalog by catalog editors.
  const catalogAll = useResource<Product[]>(catalogEditor && kind !== 'requests' ? 'products?status=all' : null);
  // A new quote starts with the company's default disclaimer and everything shown to the client.
  const settings = useResource<Parameters<typeof quoteDefaults>[0]>(kind === 'quotes' ? 'settings' : null);
  const team = useResource<User[]>(kind === 'quotes' ? 'team' : null);
  const [details, setDetails] = useState(() => quoteDetailsState(null));
  const [defaulted, setDefaulted] = useState(false);
  // A new quote starts from the company's default disclaimer and client view.
  useEffect(() => {
    if (!defaulted && settings.data) {
      setDefaulted(true);
      const defaults = quoteDefaults(settings.data);
      setDetails((current) => ({
        ...current,
        ...defaults,
        disclaimer: current.disclaimer || defaults.disclaimer || '',
      }));
    }
  }, [settings.data, defaulted]);
  const clients = useResource<Client[]>('clients?status=all&limit=500');
  const products = useResource<Product[]>(kind === 'requests' ? null : 'products');
  const [clientId, setClientId] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [items, setItems] = useState<LineItem[]>([
    { name: '', quantity: 1, unitPriceCents: 0, unitCostCents: 0, taxable: true },
  ]);
  const [title, setTitle] = useState('');
  const [tax, setTax] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [discountKind, setDiscountKind] = useState<DiscountKind>('AMOUNT');
  // new documents start with the property's tax, otherwise the company default.
  const taxes = useTaxes(kind !== 'requests');
  const [taxPick, setTaxPick] = useState(CUSTOM);
  const [taxTouched, setTaxTouched] = useState(false);
  const defaultTax = useResource<{ taxId: string | null; taxBps: number }>(
    kind !== 'requests' ? `taxes/default${propertyId ? `?propertyId=${encodeURIComponent(propertyId)}` : ''}` : null,
  );
  useEffect(() => {
    if (!taxTouched && defaultTax.data) {
      setTaxPick(defaultTax.data.taxId ?? CUSTOM);
      setTax(defaultTax.data.taxBps / 100);
    }
  }, [defaultTax.data, taxTouched]);
  const [depositKind, setDepositKind] = useState<DepositKind>('NONE');
  const [depositAmount, setDepositAmount] = useState('');
  useEffect(() => {
    setClientId(new URLSearchParams(window.location.search).get('clientId') || '');
    setPropertyId(new URLSearchParams(window.location.search).get('propertyId') || '');
  }, []);
  const selectedClient = clients.data?.find((client) => client.id === clientId);
  const subtotal = includedPreviewCents(items);
  function updateItem(index: number, next: Partial<LineItem>) {
    setItems((previous) => previous.map((item, i) => (i === index ? { ...item, ...next } : item)));
  }
  return (
    <Modal title={`New ${singular[kind]}`} onClose={onClose} wide={kind !== 'requests'}>
      {clients.loading ? (
        <Loading />
      ) : clients.error ? (
        <ErrorMessage message={clients.error} retry={clients.reload} />
      ) : !clients.data?.length ? (
        <Empty
          title="Add a client first"
          text={`Your ${singular[kind]} needs a client to belong to.`}
          action={
            <Link className="button primary" href="/clients" onClick={onClose}>
              Go to clients
              <ArrowRight size={16} />
            </Link>
          }
        />
      ) : (
        <Form
          onCancel={onClose}
          submitLabel={`Create ${singular[kind]}`}
          onSubmit={async (data) => {
            const record = await save<Work>(kind, {
              title: value(data, 'title'),
              clientId,
              propertyId: optional(data, 'propertyId'),
              ...(kind === 'requests'
                ? { description: optional(data, 'description') }
                : {
                    lineItems: items.map(
                      ({ name, quantity, unitPriceCents, unitCostCents, taxable, optional, selected, imageId }) => ({
                        name,
                        quantity,
                        unitPriceCents,
                        unitCostCents,
                        taxable: taxable !== false,
                        ...(kind === 'quotes'
                          ? { ...quoteLinePayload({ optional, selected }), imageId: imageId ?? null }
                          : {}),
                      }),
                    ),
                    ...taxBody(taxPick, tax),
                    ...discountBody(discountKind, discount),
                    ...(kind === 'quotes'
                      ? {
                          deposit: requirementFromForm(depositKind, depositAmount) ?? { kind: 'NONE', value: 0 },
                          ...quoteDetailsPayload(details, isAdmin),
                        }
                      : {}),
                    ...(kind === 'invoices' && value(data, 'dueAt')
                      ? { dueAt: localInputToIso(`${value(data, 'dueAt')}T12:00:00`) }
                      : {}),
                    ...customFieldsBody(data),
                  }),
            });
            onCreated(record);
          }}
        >
          {kind === 'quotes' && (
            <TemplatePicker
              onApply={(template) => {
                const applied = applyTemplate(template);
                setTitle(applied.title);
                setItems(applied.items);
                setDepositKind(applied.depositKind);
                setDepositAmount(applied.depositAmount);
                setDetails((current) => ({
                  ...current,
                  clientMessage: applied.clientMessage,
                  disclaimer: applied.disclaimer ?? current.disclaimer,
                }));
              }}
            />
          )}
          <Field label={`${humanize(singular[kind])} title`} required>
            <input
              name="title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={kind === 'requests' ? 'What does your client need?' : 'e.g. Seasonal landscape maintenance'}
              required
              maxLength={200}
            />
          </Field>
          <div className="form-row">
            <Field label="Client" required>
              <Select
                value={clientId}
                required
                onChange={(event) => {
                  setClientId(event.target.value);
                  setPropertyId('');
                }}
              >
                <option value="">Choose a client</option>
                {clients.data.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Service property">
              <Select
                name="propertyId"
                key={clientId}
                value={propertyId}
                onChange={(event) => setPropertyId(event.target.value)}
              >
                <option value="">No property selected</option>
                {selectedClient?.properties?.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name || property.address}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {kind === 'requests' ? (
            <Field label="Request details">
              <textarea name="description" rows={4} placeholder="Tell your team what the client has in mind…" />
            </Field>
          ) : (
            <>
              <div className="line-editor">
                <div className="line-editor-heading">
                  <h3>Products & services</h3>
                  {products.data?.length ? (
                    <Select
                      aria-label="Add from catalog"
                      value=""
                      onChange={(event) => {
                        const product = products.data?.find((product) => product.id === event.target.value);
                        if (product)
                          setItems((current) => [
                            ...current.filter((item) => item.name || item.unitPriceCents),
                            catalogLine(product, kind),
                          ]);
                      }}
                    >
                      <option value="">Add from catalog</option>
                      {products.data.map((product) => (
                        <option value={product.id} key={product.id}>
                          {product.name}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                </div>
                <div className="line-editor-labels">
                  <span>Description</span>
                  <span>Qty</span>
                  <span>Unit price</span>
                  <span>Total</span>
                  <span />
                </div>
                {items.map((item, index) => (
                  <div className="line-editor-item" key={index}>
                    <div className="line-editor-row">
                      <input
                        aria-label={`Line ${index + 1} description`}
                        placeholder="Service or product name"
                        required
                        value={item.name}
                        onChange={(event) => updateItem(index, { name: event.target.value })}
                      />
                      <NumberInput
                        aria-label={`Line ${index + 1} quantity`}
                        min="0.001"
                        step="0.001"
                        required
                        value={item.quantity}
                        onChange={(number) => updateItem(index, { quantity: number })}
                      />
                      <NumberInput
                        aria-label={`Line ${index + 1} unit price`}
                        step="0.01"
                        required
                        value={item.unitPriceCents / 100}
                        onChange={(number) => updateItem(index, { unitPriceCents: Math.round(number * 100) })}
                      />
                      <strong className={quoteLineState(item) === 'excluded' ? 'excluded' : undefined}>
                        {money(lineCents(item.quantity, item.unitPriceCents))}
                      </strong>
                      <button
                        type="button"
                        className="icon-button"
                        disabled={items.length === 1}
                        aria-label={`Remove line ${index + 1}`}
                        onClick={() => setItems((current) => current.filter((_, i) => i !== index))}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                    <div className="line-optional">
                      {discountLine(item) ? (
                        <span className="line-tax discount-line-note">{discountLineNote}</span>
                      ) : (
                        <label className="line-tax">
                          <input
                            type="checkbox"
                            checked={item.taxable !== false}
                            onChange={(event) => updateItem(index, { taxable: event.target.checked })}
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
                              onChange={(event) =>
                                updateItem(index, { optional: event.target.checked, selected: true })
                              }
                            />
                            Mark as optional
                          </label>
                          {item.optional && (
                            <label className="line-tax">
                              <input
                                type="checkbox"
                                checked={item.selected !== false}
                                onChange={(event) => updateItem(index, { selected: event.target.checked })}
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
                          clientId={clientFiles ? clientId || null : null}
                          onChange={(imageId) => updateItem(index, { imageId })}
                        />
                      )}
                      {catalogAll.data && (
                        <AddToCatalog
                          line={item}
                          catalog={catalogAll.data}
                          onAdded={() => {
                            void catalogAll.reload();
                            void products.reload();
                          }}
                        />
                      )}
                    </div>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setItems((items) => [...items, { name: '', quantity: 1, unitPriceCents: 0, taxable: true }])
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
                  choice={taxPick}
                  onChoice={(choice) => {
                    setTaxTouched(true);
                    setTaxPick(choice);
                  }}
                  customPercent={tax}
                  onCustomPercent={(value) => {
                    setTaxTouched(true);
                    setTax(value);
                  }}
                />
                <Field
                  label="Discount"
                  hint={
                    discountKind === 'PERCENT' && discount > 0
                      ? `About ${money(previewDiscountCents(subtotal, discountKind, discount))} off the current subtotal.`
                      : undefined
                  }
                >
                  <div className="discount-input">
                    <NumberInput
                      aria-label="Discount"
                      value={discount}
                      min="0"
                      max={discountKind === 'PERCENT' ? 100 : subtotal / 100}
                      step="0.01"
                      onChange={setDiscount}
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
                {kind === 'invoices' && (
                  <Field label="Payment due">
                    <input name="dueAt" type="date" />
                  </Field>
                )}
              </div>
              {kind === 'quotes' && (
                <DepositRequirementFields
                  kind={depositKind}
                  amount={depositAmount}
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
                  canApplyDefault={isAdmin}
                />
              )}
              <CustomFieldInputs
                target={kind === 'quotes' ? 'QUOTE' : kind === 'jobs' ? 'JOB' : 'INVOICE'}
                canAddField={isAdmin}
              />
              <div className="estimate-total">
                <span>Tax and totals are calculated when saved.</span>
                <small>
                  Tax applies to taxable items. Discounts reduce tax-exempt items first.
                  {kind === 'quotes' && ' Optional items count only while selected.'}
                </small>
              </div>
            </>
          )}
        </Form>
      )}
    </Modal>
  );
}

/** What happens after the button, for actions that need no further detail. */
const actionCopy: Record<string, string> = {
  'Convert to job': 'This creates a job with the same client, property and details. You can schedule its visits next.',
  'Convert to quote': 'This creates a draft quote for this request. Nothing is sent to the client yet.',
  'Create invoice': 'This creates a draft invoice for this job. You can check it before you send it.',
  'Request changes': 'The quote goes back to your team as “changes requested”. Edit it and send it again.',
};
export function WorkDetail({ kind, id, refresh, notify, user }: PageProps & { kind: WorkKind; id: string }) {
  const resource = useResource<Work>(`${kind}/${id}`, refresh);
  const router = useRouter();
  const [modal, setModal] = useState<
    | 'visit'
    | 'payment'
    | 'action'
    | 'edit'
    | 'email'
    | 'send'
    | 'resend'
    | 'issue'
    | 'baddebt'
    | 'void'
    | 'close'
    | 'similar'
    | 'delete'
    | 'deleteDraft'
    | null
  >(null);
  const [action, setAction] = useState<{ path: string; data?: unknown; label: string; to?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());
  const emailed = useRef(false);
  const [badDebtReason, setBadDebtReason] = useState('');
  const [voidReason, setVoidReason] = useState<'DUPLICATE' | 'CREATED_IN_ERROR' | 'CLIENT_REQUEST'>('DUPLICATE');
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error)
    return (
      <RecordProblem
        resource={resource}
        list={{ href: `/${kind}`, name: humanize(kind) }}
        assignedOnly={user.role === 'FIELD'}
      />
    );
  if (!resource.data) return <Empty />;
  const record = resource.data;
  const status = record.status;
  // Offer only actions the signed-in user's permissions allow (the API enforces them regardless).
  const area = kind as Area;
  const may = (requirement: Requirement) => can(user, requirement);
  const edits = may({ area, level: 'EDIT' });
  const deletes = may({ area, level: 'DELETE' });
  const pricing = may({ switch: 'showPricing' });
  const seesInvoices = may({ area: 'invoices', level: 'VIEW' });
  const quoteMay = quoteActions(status, {
    edit: edits,
    archive: deletes,
    convert: may({ area: 'jobs', level: 'EDIT' }),
  });
  function confirm(path: string, label: string, data?: unknown, to?: string) {
    setAction({ path, label, data, to });
    setModal('action');
  }
  async function runAction() {
    if (!action) return;
    setError('');
    setBusy(true);
    try {
      const result = await save<Work & { quote?: Work; job?: Work; invoice?: Work }>(action.path, action.data);
      setModal(null);
      notify(quoteActionNotice(action.label) ?? jobActionNotice(action.label) ?? 'Saved.');
      if (action.to) {
        const next = result.id || result.job?.id || result.quote?.id || result.invoice?.id;
        if (next) router.push(`/${action.to}/${next}`);
        else router.push(`/${action.to}`);
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to complete this action.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="detail-heading">
        <div>
          <h1>{record.title}</h1>
          <div className="detail-subtitle">
            <span>
              {humanize(singular[kind])}
              {record.number ? ` #${record.number}` : ''}
            </span>
            <Badge status={requestBadge(record)} />
            {kind === 'jobs' && status === 'ACTIVE' && record.invoicing?.requiresInvoicing && (
              <Link className="badge amber" href={`/invoicing?jobId=${record.id}`}>
                Requires invoicing
              </Link>
            )}
            {kind === 'jobs' && record.bookedAt && (
              <span className="badge green" title={`Booked online ${date(record.bookedAt)}`}>
                Booked online
              </span>
            )}
            <span>Created {date(record.createdAt)}</span>
            {kind === 'quotes' && record.job && (
              <span>
                Converted to{' '}
                <Link className="subtitle-link" href={`/jobs/${record.job.id}`}>
                  job #{record.job.number}
                </Link>
              </span>
            )}
            {kind === 'quotes' && status === 'CONVERTED' && !record.job && (
              <span>The job created from this quote was deleted</span>
            )}
            {kind === 'jobs' && record.quote && (
              <span>
                From{' '}
                <Link className="subtitle-link" href={`/quotes/${record.quote.id}`}>
                  quote #{record.quote.number}
                </Link>
              </span>
            )}
          </div>
        </div>
        <div className="action-group">
          {user.role !== 'FIELD' && (
            <>
              {kind === 'requests' && <RequestActivityButton requestId={record.id} />}
              {(kind === 'quotes' || kind === 'invoices') && pricing && (
                <PdfDownload kind={kind} id={record.id} number={record.number} />
              )}
              {edits &&
                pricing &&
                ((kind === 'quotes' && quoteMay.edit) ||
                  (kind === 'jobs' &&
                    status === 'ACTIVE' &&
                    (!record.invoice || !!record.recurrence || !!record.paymentSchedule?.remaining)) ||
                  (kind === 'invoices' && invoiceAmountsEditable(record))) && (
                  <Button variant="secondary" onClick={() => setModal('edit')}>
                    Edit {singular[kind]}
                  </Button>
                )}
              {kind !== 'requests' && (
                <WhatsappButton
                  user={user}
                  kind={kind === 'quotes' ? 'QUOTE' : kind === 'jobs' ? 'JOB' : 'INVOICE'}
                  id={record.id}
                  notify={notify}
                />
              )}
              {kind === 'requests' &&
                edits &&
                !['CONVERTED', 'ARCHIVED'].includes(status) &&
                !record.approvalPending && (
                  <>
                    {may({ area: 'jobs', level: 'EDIT' }) && (
                      <Button
                        variant="secondary"
                        onClick={() => confirm(`requests/${id}/convert`, 'Convert to job', { target: 'job' }, 'jobs')}
                      >
                        Create job
                      </Button>
                    )}
                    {may({ area: 'quotes', level: 'EDIT' }) && (
                      <Button
                        onClick={() =>
                          confirm(`requests/${id}/convert`, 'Convert to quote', { target: 'quote' }, 'quotes')
                        }
                      >
                        Create quote
                        <ArrowRight size={16} />
                      </Button>
                    )}
                  </>
                )}
              {kind === 'quotes' && (
                <>
                  {quoteMay.send && (
                    <Button onClick={() => setModal('send')}>
                      <Send size={16} />
                      Mark as sent
                    </Button>
                  )}
                  {quoteMay.resend && (
                    <Button variant="secondary" onClick={() => setModal('resend')}>
                      <Send size={16} />
                      Resend
                    </Button>
                  )}
                  {quoteMay.approve && (
                    <Button
                      onClick={() => confirm(`quotes/${id}/transition`, 'Record approval', { action: 'approve' })}
                    >
                      <Check size={16} />
                      Record approval
                    </Button>
                  )}
                  {quoteMay.requestChanges && (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        confirm(`quotes/${id}/transition`, 'Request changes', { action: 'request_changes' })
                      }
                    >
                      Request changes
                    </Button>
                  )}
                  {quoteMay.convert && (
                    <Button onClick={() => confirm(`quotes/${id}/convert`, 'Convert to job', {}, 'jobs')}>
                      Create job
                      <ArrowRight size={16} />
                    </Button>
                  )}
                </>
              )}
              {kind === 'jobs' && (
                <>
                  {status === 'ACTIVE' && (
                    <>
                      {may({ schedule: true }) && (
                        <Button variant="secondary" onClick={() => setModal('visit')}>
                          <CalendarDays size={16} />
                          Schedule visit
                        </Button>
                      )}
                      {edits && (
                        <Button variant="secondary" onClick={() => setModal('close')}>
                          Close job
                          <Check size={16} />
                        </Button>
                      )}
                    </>
                  )}
                  {status !== 'ACTIVE' && edits && user.role !== 'FIELD' && (
                    <Button variant="secondary" onClick={() => confirm(`jobs/${id}/reopen`, 'Reopen job')}>
                      <RotateCcw size={16} />
                      Reopen job
                    </Button>
                  )}
                  {record.recurrence ? (
                    pricing &&
                    seesInvoices && (
                      <a className="button secondary" href="#recurring-billing">
                        Review billing
                        <ArrowRight size={16} />
                      </a>
                    )
                  ) : record.paymentSchedule ? (
                    pricing &&
                    seesInvoices && (
                      <a className="button primary" href="#payment-schedule">
                        {record.paymentSchedule.remaining ? 'Invoice installments' : 'View installments'}
                        <ArrowRight size={16} />
                      </a>
                    )
                  ) : record.invoice ? (
                    <>
                      {seesInvoices && (
                        <Link className="button primary" href={`/invoices/${record.invoice.id}`}>
                          View invoice
                          <ArrowRight size={16} />
                        </Link>
                      )}
                    </>
                  ) : (
                    may({ area: 'invoices', level: 'EDIT' }) && (
                      <Button onClick={() => confirm(`jobs/${id}/invoice`, 'Create invoice', {}, 'invoices')}>
                        Create invoice
                        <ArrowRight size={16} />
                      </Button>
                    )
                  )}
                </>
              )}
              {kind === 'invoices' && (
                <>
                  {edits && status === 'DRAFT' && (
                    <>
                      <Button onClick={() => setModal('issue')}>
                        <Send size={16} />
                        Issue invoice
                      </Button>
                    </>
                  )}
                  {edits &&
                    ['ISSUED', 'PARTIALLY_PAID'].includes(status) &&
                    (record.totalCents || 0) > (record.paidCents || 0) && (
                      <Button variant="secondary" onClick={() => setModal('email')}>
                        <Mail size={16} />
                        Email invoice
                      </Button>
                    )}
                  {edits && record.capabilities?.canReopen && (
                    <Button variant="secondary" onClick={() => confirm(`invoices/${id}/reopen`, 'Reopen invoice')}>
                      <RotateCcw size={16} />
                      Reopen invoice
                    </Button>
                  )}
                  {may({ switch: 'payments' }) && ['ISSUED', 'PARTIALLY_PAID'].includes(status) && (
                    <Button onClick={() => setModal('payment')}>
                      <CreditCard size={16} />
                      Record payment
                    </Button>
                  )}
                </>
              )}
              <MoreActions>
                {(kind === 'quotes' || kind === 'invoices') && record.client?.id && seesClientHub(user) && (
                  <Link className="button secondary" href={previewHref(record.client.id, { id: record.id, kind })}>
                    <Eye size={15} />
                    Preview as client
                  </Link>
                )}
                {(kind === 'quotes' || kind === 'jobs') && edits && pricing && (
                  <Button variant="ghost" onClick={() => setModal('similar')}>
                    Create similar
                  </Button>
                )}
                {kind === 'invoices' && edits && status === 'DRAFT' && (
                  <Button
                    variant="secondary"
                    onClick={() => confirm(`invoices/${id}/mark-sent`, 'Mark invoice as sent')}
                  >
                    <Check size={16} />
                    Mark as sent
                  </Button>
                )}
                {kind === 'quotes' && quoteMay.archive && (
                  <Button
                    variant="ghost"
                    onClick={() => confirm(`quotes/${id}/transition`, 'Archive quote', { action: 'archive' })}
                  >
                    Archive
                  </Button>
                )}
                {kind === 'invoices' && deletes && record.capabilities?.canCloseAsBadDebt && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setBadDebtReason('');
                      setModal('baddebt');
                    }}
                  >
                    Close as bad debt
                  </Button>
                )}
                {kind === 'invoices' && deletes && record.capabilities?.canDelete && (
                  <Button variant="ghost" onClick={() => setModal('deleteDraft')}>
                    <Trash2 size={16} />
                    Delete draft
                  </Button>
                )}
                {kind === 'invoices' && deletes && record.capabilities?.canVoid && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setVoidReason('DUPLICATE');
                      setModal('void');
                    }}
                  >
                    Void invoice
                  </Button>
                )}
                {kind === 'jobs' && deletes && (
                  <Button variant="ghost" onClick={() => setModal('delete')}>
                    Delete
                  </Button>
                )}
              </MoreActions>
            </>
          )}
        </div>
      </div>
      <div className="detail-grid">
        <aside className="detail-sidebar">
          <section className="card">
            <SectionTitle title="Client & property" />
            <Link className="client-heading" href={`/clients/${record.clientId}`}>
              {record.client?.name || 'View client'}
              <ChevronRight size={17} />
            </Link>
            {record.client?.email && (
              <p>
                <a className="contact-link" href={`mailto:${record.client.email}`}>
                  {record.client.email}
                </a>
              </p>
            )}
            {record.client?.phone && (
              <p>
                <a className="contact-link" href={`tel:${record.client.phone}`}>
                  {record.client.phone}
                </a>
              </p>
            )}
            <div className="divider" />
            <div className="property-compact">
              <MapPin size={18} />
              <div>
                <small>Service address</small>
                <p>
                  {kind === 'invoices' && (record.sourceJobs?.length || 0) > 1
                    ? 'See service properties below'
                    : record.property?.address || 'No property selected'}
                </p>
                {record.property?.city && (
                  <p>
                    {record.property.city} {record.property.postalCode}
                  </p>
                )}
              </div>
            </div>
            {record.dueAt && (
              <div className="property-compact">
                <CalendarDays size={18} />
                <div>
                  <small>Payment due</small>
                  <p>
                    {date(record.dueAt)}
                    {record.paymentTermName ? ` · ${record.paymentTermName}` : ''}
                  </p>
                </div>
              </div>
            )}
            {user.role !== 'FIELD' && record.salesperson && (
              <div className="property-compact salesperson">
                <BadgeCheck size={18} />
                <div>
                  <small>Salesperson</small>
                  <p>{record.salesperson.name}</p>
                </div>
              </div>
            )}
          </section>
          {kind !== 'requests' && user.role !== 'FIELD' && (
            <CustomFieldsCard
              entityType={kind === 'quotes' ? 'QUOTE' : kind === 'jobs' ? 'JOB' : 'INVOICE'}
              entityId={record.id}
              canEdit={edits}
              canAddField={user.role === 'ADMIN'}
            />
          )}
          {kind === 'invoices' && (
            <section className="card balance-card">
              <small>
                {status === 'VOID'
                  ? 'VOIDED'
                  : status === 'BAD_DEBT'
                    ? 'WRITTEN OFF AS BAD DEBT'
                    : 'AMOUNT OUTSTANDING'}
              </small>
              <h2>
                {money(
                  status === 'VOID'
                    ? 0
                    : status === 'BAD_DEBT'
                      ? record.badDebtCents
                      : record.totalCents === undefined
                        ? undefined
                        : Math.max(0, (record.totalCents || 0) - (record.paidCents || 0)),
                )}
              </h2>
              <p>
                {status === 'VOID'
                  ? `${record.voidedAt ? `Voided ${date(record.voidedAt)}` : 'Voided'}${record.voidReason ? ` · ${{ DUPLICATE: 'Duplicate', CREATED_IN_ERROR: 'Created in error', CLIENT_REQUEST: 'Client request' }[record.voidReason]}` : ''} · no payment is due`
                  : status === 'BAD_DEBT'
                    ? `Closed ${date(record.badDebtAt)} · ${money(record.paidCents)} paid of ${money(record.totalCents)}${record.badDebtReason ? ` · ${record.badDebtReason}` : ''}`
                    : `${money(record.paidCents)} paid of ${money(record.totalCents)}${record.depositCents ? ` · ${money(record.depositCents)} from deposits` : ''}`}
              </p>
              <div className="progress-track">
                <div
                  style={{
                    width: `${record.totalCents ? Math.min(100, ((record.paidCents || 0) / record.totalCents) * 100) : 0}%`,
                  }}
                />
              </div>
            </section>
          )}
        </aside>
        <div className="detail-main">
          {kind === 'quotes' && status === 'ARCHIVED' && (
            <div className="info-note" role="note">
              <FileText size={17} />
              <span>{archivedQuoteNote}</span>
            </div>
          )}
          {kind === 'quotes' && status === 'CHANGES_REQUESTED' && record.changeRequest && (
            <div className="info-note change-request-note" role="note">
              <FileText size={17} />
              <span>
                <strong>
                  The client asked for changes
                  {record.changesRequestedAt ? ` on ${date(record.changesRequestedAt)}` : ''}:
                </strong>{' '}
                “{record.changeRequest}” The quote is hidden from the client portal until you edit it and send it again.
              </span>
            </div>
          )}
          {kind === 'invoices' && !!record.sourceJobs?.length && <InvoiceSources sources={record.sourceJobs} />}
          {kind === 'invoices' && record.pricingMode === 'PROGRESS' && record.progress && (
            <div className="info-note">
              <FileText size={17} />
              <span>
                This progress invoice bills installment {record.progress.position} of {record.progress.count} (“
                {record.progress.description}”) of job #{record.progress.jobNumber}. Its amounts come from the job’s
                payment schedule and cannot be edited; to change them, void this draft, adjust the job or schedule and
                create it again.
              </span>
            </div>
          )}
          {kind === 'invoices' && record.pricingMode === 'SOURCE_SUM' && (
            <div className="info-note">
              <FileText size={17} />
              <span>
                This invoice preserves its source charges and job allocations. Amounts cannot be edited. Tax and
                discounts are the sum of those recorded charges.
              </span>
            </div>
          )}
          {kind === 'invoices' && record.billingBasis && record.pricingMode !== 'SOURCE_SUM' && (
            <div className="info-note">
              <FileText size={17} />
              <span>
                This recurring invoice preserves the billed prices. Its amounts cannot be edited.
                {record.periodStart && record.periodEnd && (
                  <>
                    {' '}
                    Period: {date(record.periodStart)} to {date(record.periodEnd)} (end excluded).
                  </>
                )}
              </span>
            </div>
          )}
          {kind === 'jobs' && (
            <JobVisits
              job={record}
              user={user}
              refresh={refresh}
              notify={notify}
              onSchedule={() => setModal('visit')}
            />
          )}
          {user.role !== 'FIELD' &&
            (kind === 'requests' ? (
              <section className="card">
                <SectionTitle title="Request details" />
                <p className="prose-text">{record.description || 'No additional details provided.'}</p>
              </section>
            ) : (
              <section className="card table-card">
                <div className="section-title padded">
                  <h2>Products & services</h2>
                  <span className="muted">
                    {record.lineItems?.length === 1 ? '1 item' : `${record.lineItems?.length || 0} items`}
                    {hasOptionalItems(record.lineItems) && ` · ${optionalSummary(record.lineItems)}`}
                  </span>
                </div>
                {record.lineItems?.length ? (
                  <div className="table-scroll">
                    <table className="stack line-items">
                      <thead>
                        <tr>
                          <th scope="col">Description</th>
                          <th scope="col" className="numeric">
                            Quantity
                          </th>
                          {record.pricingMode === 'PROGRESS' ? (
                            <>
                              <th scope="col" className="numeric">
                                Item total
                              </th>
                              <th scope="col" className="numeric">
                                Due this invoice
                              </th>
                            </>
                          ) : (
                            <>
                              <th scope="col" className="numeric">
                                Unit price
                              </th>
                              <th scope="col" className="numeric">
                                Amount
                              </th>
                            </>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {record.lineItems.map((item, index) => (
                          <tr
                            key={item.id || index}
                            className={quoteLineState(item) === 'excluded' ? 'excluded-line' : undefined}
                          >
                            <td className={item.imageId ? 'cell-main line-image-cell' : 'cell-main'}>
                              {item.imageId && <ItemImageThumb src={itemImageSrc(item.imageId)} alt={item.name} />}
                              <strong>{item.name}</strong>
                              {item.optional && <small className="cell-note">{quoteLineLabel(item)}</small>}
                              {discountLine(item) ? (
                                <small className="cell-note">Discount</small>
                              ) : (
                                item.taxable === false && <small className="cell-note">Tax exempt</small>
                              )}
                              {item.serviceDate && (
                                <small className="cell-note">Service date: {date(item.serviceDate)}</small>
                              )}
                            </td>
                            <td className="numeric" data-label="Quantity">
                              {Number(item.quantity)}
                            </td>
                            {record.pricingMode === 'PROGRESS' ? (
                              <>
                                <td className="numeric" data-label="Item total">
                                  {money(item.totalCents)}
                                </td>
                                <td className="numeric strong cell-end">{money(item.dueCents ?? 0)}</td>
                              </>
                            ) : (
                              <>
                                <td className="numeric" data-label="Unit price">
                                  {money(item.unitPriceCents)}
                                </td>
                                <td className="numeric strong cell-end">
                                  {money(item.totalCents ?? Math.round(Number(item.quantity) * item.unitPriceCents))}
                                </td>
                              </>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty title="No line items" text="This record has no products or services attached." />
                )}
                <div className="totals">
                  <div>
                    <span>Subtotal</span>
                    <strong>{money(record.subtotalCents)}</strong>
                  </div>
                  {!!record.discountCents && (
                    <div>
                      <span>{discountLabel(record)}</span>
                      <strong>−{money(record.discountCents)}</strong>
                    </div>
                  )}
                  {taxRows(record).map((row) => (
                    <div key={row.label}>
                      <span>{row.label}</span>
                      <strong>{money(row.cents)}</strong>
                    </div>
                  ))}
                  <div className="total-final">
                    <span>Total</span>
                    <strong>{money(record.totalCents)}</strong>
                  </div>
                  {kind === 'quotes' && !!record.depositCents && (
                    <div>
                      <span>Required deposit</span>
                      <strong>{money(record.depositCents)}</strong>
                    </div>
                  )}
                </div>
              </section>
            ))}
          {kind === 'jobs' && (
            <JobOperations
              job={record}
              refresh={refresh}
              notify={notify}
              canManage={user.role !== 'FIELD' && may({ area: 'jobs', level: 'EDIT' })}
              canUpload={user.role === 'FIELD' || may({ area: 'jobs', level: 'EDIT' })}
            />
          )}
          {kind === 'requests' && <BookingApproval request={record} user={user} notify={notify} />}
          {kind === 'requests' && <RequestWorkflow request={record} user={user} notify={notify} />}
          {kind === 'requests' && <RequestFormAnswers request={record} />}
          {kind === 'invoices' && user.role !== 'FIELD' && <InvoiceProgress invoice={record} />}
          {kind === 'invoices' && user.role !== 'FIELD' && (
            <InvoiceDeposits invoice={record} onChanged={notify} allowed={may({ switch: 'payments' })} />
          )}
          {kind === 'invoices' && (
            <InvoicePayments
              invoice={record}
              canManage={user.role !== 'FIELD' && may({ switch: 'payments' })}
              onChanged={notify}
            />
          )}
          {/* Payments clients started online, for staff who see payments. */}
          {kind === 'invoices' && user.role !== 'FIELD' && may({ switch: 'payments' }) && (
            <>
              <InvoiceOnlinePayments invoiceId={record.id} refresh={refresh} />
              {may({ area: 'invoices', level: 'EDIT' }) && <InvoicePartialPayments invoice={record} notify={notify} />}
            </>
          )}
          {kind === 'invoices' && user.role !== 'FIELD' && (
            <InvoiceClientView
              key={[
                record.showQuantities,
                record.showUnitPrices,
                record.showLineTotals,
                record.showLateStamp,
                record.showAccountBalance,
              ].join()}
              invoice={{ ...record, status: record.status ?? 'DRAFT' }}
              canEdit={may({ area: 'invoices', level: 'EDIT' })}
              onSaved={notify}
            />
          )}
          {kind === 'quotes' && user.role !== 'FIELD' && <QuoteClientDetails quote={record} />}
          {kind === 'quotes' && user.role !== 'FIELD' && edits && <QuoteApproval quote={record} onChanged={notify} />}
          {kind === 'quotes' && user.role !== 'FIELD' && (
            <>
              <QuoteDeposits quote={record} onChanged={notify} allowed={may({ switch: 'payments' })} />
              {/* Deposits the client paid (or started paying) online. */}
              {may({ switch: 'payments' }) && <QuoteOnlinePayments quoteId={record.id} refresh={refresh} />}
            </>
          )}
          {kind === 'quotes' && user.role !== 'FIELD' && pricing && (
            <QuotePaymentScheduleCard quote={record} refresh={refresh} notify={notify} canEdit={edits} />
          )}
          {(kind === 'quotes' || kind === 'invoices') &&
            user.role !== 'FIELD' &&
            may({ switch: 'clientCommunications' }) && (
              <DocumentReminderCard
                key={`${kind}:${record.id}`}
                kind={kind === 'quotes' ? 'QUOTE' : 'INVOICE'}
                id={record.id}
                refresh={refresh}
                notify={notify}
              />
            )}
          {kind === 'invoices' && user.role !== 'FIELD' && (
            <CollectionFollowUpCard invoice={record} canEdit={edits} notify={notify} />
          )}
          {kind === 'jobs' && user.role !== 'FIELD' && (
            <JobInvoicingPlan job={record} refresh={refresh} notify={notify} />
          )}
          {kind === 'jobs' && record.recurrence && seesInvoices && (
            <RecurringBilling job={record} refresh={refresh} notify={notify} />
          )}
          {kind === 'jobs' && !record.recurrence && seesInvoices && pricing && (
            <PaymentScheduleCard
              job={record}
              refresh={refresh}
              notify={notify}
              canEdit={edits}
              canInvoice={may({ area: 'invoices', level: 'EDIT' })}
            />
          )}
          {kind === 'jobs' && user.role !== 'FIELD' && may({ switch: 'jobCosting' }) && (
            <JobCostingCard job={record} refresh={refresh} />
          )}
          {kind === 'jobs' && user.role !== 'FIELD' && pricing && (
            <JobSignatures
              job={record}
              reload={resource.reload}
              refresh={refresh}
              notify={notify}
              canSign={edits}
              canSend={may({ switch: 'clientCommunications' })}
            />
          )}
          {kind === 'jobs' && user.role !== 'FIELD' && (
            <JobFollowUpsCard
              jobId={record.id}
              refresh={refresh}
              notify={notify}
              canSend={may({ switch: 'clientCommunications' })}
            />
          )}
          {user.role !== 'FIELD' && (
            <NotesCard
              kind={({ requests: 'REQUEST', quotes: 'QUOTE', jobs: 'JOB', invoices: 'INVOICE' } as const)[kind]}
              id={record.id}
              user={user}
              refresh={refresh}
              notify={notify}
              linkedOnly={kind === 'jobs'}
            />
          )}
        </div>
      </div>
      {modal === 'edit' && (
        <DocumentEditor
          kind={kind}
          record={record}
          isAdmin={user.role === 'ADMIN'}
          clientFiles={user.role !== 'FIELD' && can(user, { switch: 'filesAndMedia' })}
          catalogEditor={catalogEditorRule((requirement) => can(user, requirement))}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            notify('Changes saved.');
          }}
        />
      )}
      {modal === 'deleteDraft' && kind === 'invoices' && (
        <DeleteDraftInvoiceDialog
          invoice={record}
          onClose={() => setModal(null)}
          onDeleted={(message) => {
            setModal(null);
            notify(message);
            router.push('/invoices');
          }}
        />
      )}
      {modal === 'delete' && (
        <DeleteJobDialog
          job={record}
          onClose={() => setModal(null)}
          onDeleted={(message) => {
            setModal(null);
            notify(message);
            router.push('/jobs');
          }}
        />
      )}
      {modal === 'close' && (
        <CloseJobDialog
          job={record}
          onClose={() => setModal(null)}
          onClosed={(message) => {
            setModal(null);
            notify(message);
          }}
        />
      )}
      {modal === 'similar' && (kind === 'jobs' || kind === 'quotes') && (
        <SimilarDialog
          kind={kind}
          record={record}
          onClose={() => setModal(null)}
          onCreated={(created) => {
            setModal(null);
            notify(similarNotice(kind === 'jobs' ? 'job' : 'quote', created, record));
            router.push(`/${kind}/${created.id}`);
          }}
        />
      )}
      {modal === 'visit' && (
        <VisitForm
          jobId={id}
          onClose={() => setModal(null)}
          onSaved={(message) => {
            setModal(null);
            notify(message ?? 'Visit scheduled.');
          }}
        />
      )}
      {modal === 'payment' && (
        <Modal
          title="Record a payment"
          subtitle="Money you have already received. Nothing is charged."
          onClose={() => setModal(null)}
        >
          <Form
            submitLabel="Record payment"
            onCancel={() => setModal(null)}
            onSubmit={async (data) => {
              await save(`invoices/${id}/payments`, {
                amountCents: cents(data, 'amount'),
                method: value(data, 'method'),
                reference: optional(data, 'reference'),
                idempotencyKey: paymentKey,
              });
              setModal(null);
              setPaymentKey(crypto.randomUUID());
              notify('Payment recorded.');
            }}
          >
            <Field label="Amount received" required>
              <input
                name="amount"
                type="number"
                required
                min="0.01"
                step="0.01"
                max={((record.totalCents || 0) - (record.paidCents || 0)) / 100}
                defaultValue={amountField((record.totalCents || 0) - (record.paidCents || 0))}
              />
            </Field>
            <Field label="Payment method" required>
              <Select name="method">
                <option value="CASH">Cash</option>
                <option value="CHECK">Check</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="CARD">Card (processed externally)</option>
                <option value="OTHER">Other</option>
              </Select>
            </Field>
            <Field label="Reference">
              <input name="reference" placeholder="Check number or transaction reference" />
            </Field>
          </Form>
        </Modal>
      )}
      {modal === 'void' && (
        <Modal title="Void invoice" onClose={() => setModal(null)}>
          <p className="confirm-copy">
            Cancel this {status === 'DRAFT' ? 'draft' : 'unpaid'} invoice because it was a mistake. It stays in your
            records but can no longer be edited, sent or paid, and it leaves revenue and outstanding balances. Any jobs,
            visits or billing periods it covered become available to invoice again, and invoicing reminders it resolved
            reopen.
            {status === 'ISSUED'
              ? ` Payment reminders stop, and the client is sent a notice that no payment is due${mailOnly()}.`
              : ''}{' '}
            This cannot be undone.
          </p>
          <Form
            onCancel={() => setModal(null)}
            submitLabel="Void invoice"
            onSubmit={async () => {
              await save(`invoices/${id}/void`, { reason: voidReason });
              setModal(null);
              notify('Invoice voided.');
            }}
          >
            <Field label="Reason" required>
              <Select value={voidReason} onChange={(event) => setVoidReason(event.target.value as typeof voidReason)}>
                <option value="DUPLICATE">Duplicate</option>
                <option value="CREATED_IN_ERROR">Created in error</option>
                <option value="CLIENT_REQUEST">Client request</option>
              </Select>
            </Field>
          </Form>
        </Modal>
      )}
      {modal === 'baddebt' && (
        <Modal title="Close invoice as bad debt" onClose={() => setModal(null)}>
          <p className="confirm-copy">
            Write off the remaining balance of {money((record.totalCents || 0) - (record.paidCents || 0))} as
            uncollectible. The invoice stays in your records, leaves outstanding balances, is hidden from the client
            portal and accepts no payment or email until it is reopened. Unsent payment reminders are cancelled; the
            client is not notified.
          </p>
          <Form
            onCancel={() => setModal(null)}
            submitLabel="Close as bad debt"
            onSubmit={async () => {
              await save(`invoices/${id}/bad-debt`, badDebtReason.trim() ? { reason: badDebtReason.trim() } : {});
              setModal(null);
              notify('Invoice closed as bad debt.');
            }}
          >
            <Field label="Internal reason (optional)" hint="Staff only; never shown to the client.">
              <textarea
                maxLength={500}
                rows={3}
                value={badDebtReason}
                onChange={(event) => setBadDebtReason(event.target.value)}
              />
            </Field>
          </Form>
        </Modal>
      )}
      {modal === 'issue' && (
        <IssueInvoiceDialog
          invoiceId={record.id}
          onClose={() => setModal(null)}
          onSent={() => {
            setModal(null);
            notify('Invoice issued.');
          }}
        />
      )}
      {modal === 'resend' && (
        <ResendQuoteDialog
          quoteId={record.id}
          onClose={() => setModal(null)}
          onSent={() => {
            setModal(null);
            notify(quoteActionNotice('Resend quote') ?? 'Quote sent again.');
          }}
        />
      )}
      {modal === 'send' && (
        <SendQuoteDialog
          quoteId={record.id}
          onClose={() => setModal(null)}
          onSent={() => {
            setModal(null);
            notify(quoteActionNotice('Mark as sent') ?? 'Quote marked as sent.');
          }}
        />
      )}
      {modal === 'email' && (
        <InvoiceEmailDialog
          invoiceId={record.id}
          number={record.number}
          onClose={() => {
            setModal(null);
            if (emailed.current) {
              emailed.current = false;
              notify('Invoice email queued.');
            }
          }}
          onSent={() => {
            emailed.current = true;
          }}
        />
      )}
      {modal === 'action' && action && (
        <Modal title={action.label} onClose={() => setModal(null)}>
          <p className="confirm-copy">
            {action.label === 'Complete job' && record.checklistItems?.some((item) => item.required && !item.completed)
              ? `There are ${record.checklistItems.filter((item) => item.required && !item.completed).length} incomplete required checklist items. You can still complete this job; the exception will be recorded in the activity log.`
              : action.label === 'Record approval'
                ? `Record the client’s approval of this quote. Only approve when the client has agreed to the price and scope${hasOptionalItems(record.lineItems) ? ', including the optional items currently selected' : ''}.`
                : action.label === 'Convert to job' && kind === 'quotes' && record.acceptanceRemoved
                  ? 'The client has not approved these terms: the quote was edited after their approval. Create the job only if they agreed to the current terms, or send it for re-approval first. Items marked Not included are not carried over.'
                  : action.label === 'Convert to job' && kind === 'quotes' && hasOptionalItems(record.lineItems)
                    ? 'Create a job from this approved quote. Selected optional items become regular job items; items marked Not included are not carried over.'
                    : action.label === 'Mark as sent'
                      ? `The quote then waits for the client’s answer, and its email is queued ${mailFor()}.${mailNotDelivered()} Follow-ups go to the same people.`
                      : action.label === 'Reopen invoice'
                        ? 'Unmark this bad debt and reopen the invoice so a payment can be recorded. Its balance returns to outstanding. Cancelled payment reminders are not restored; email the invoice again if needed.'
                        : action.label === 'Mark invoice as sent'
                          ? 'Record this invoice as sent without emailing anyone, for example when it was handed over or posted. It becomes awaiting payment, or past due once its due date passes. No message is queued, and payment reminders start only after the invoice is first emailed.'
                          : action.label === 'Issue invoice'
                            ? `The invoice is then open for payment, and its email is queued ${mailFor()}.${mailNotDelivered()} Payment reminders go to the same people.`
                            : action.label === 'Reopen job'
                              ? 'Reopen this closed job so more visits can be scheduled. Its visits, invoices and history stay as they are.'
                              : action.label === 'Archive quote'
                                ? archiveQuoteCopy(record.deposits?.filter((deposit) => !deposit.voidedAt).length || 0)
                                : (actionCopy[action.label] ?? `${action.label}: “${record.title}”.`)}
          </p>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button variant="secondary" onClick={() => setModal(null)}>
              Cancel
            </Button>
            <Button busy={busy} onClick={runAction}>
              {action.label}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

export { VisitForm } from './visit-form';
