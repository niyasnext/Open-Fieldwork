'use client';
import { useState } from 'react';
import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { CatalogImportDialog, exportCatalog } from './catalog-import';
import { ItemImageField, ItemImageThumb } from './item-image';
import { itemImageSrc } from '@/lib/item-images';
import { humanize, money, save, type Product } from '@/lib/api';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import { bookingDefaults, catalogQuery, formMarkup, markupLabel, type CatalogFilters } from '@/lib/catalog';
import { durationOptions, minutesLabel } from '@/lib/booking';
import { can } from '@/lib/permissions';
import {
  Button,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loading,
  Modal,
  SearchField,
  Select,
  cents,
  optional,
  value,
} from './ui';
import type { PageProps } from './workspace';

type CatalogItem = Product & { markupBps?: number | null };

// Products and services: a default price list for new line items. Edits and deletions never
// change line items already on quotes, jobs or invoices; unavailable items stay listed here but leave the pickers.
export function Catalog({ refresh, notify, user }: PageProps) {
  const [filters, setFilters] = useState<CatalogFilters>({ search: '', type: '', status: 'all', sort: 'name' });
  const search = useDebouncedValue(filters.search);
  const resource = useResource<CatalogItem[]>(`products?${catalogQuery({ ...filters, search })}`, refresh);
  const [editing, setEditing] = useState<CatalogItem | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CatalogItem | null>(null);
  const [importing, setImporting] = useState(false);
  const [exportError, setExportError] = useState('');
  // Catalog changes need Show pricing and editing of quotes, jobs or invoices (the API enforces the same).
  const manage =
    can(user, { switch: 'showPricing' }) &&
    (['quotes', 'jobs', 'invoices'] as const).some((area) => can(user, { area, level: 'EDIT' }));
  const items = resource.data ?? [];
  const update = (patch: Partial<CatalogFilters>) => setFilters((current) => ({ ...current, ...patch }));
  return (
    <>
      <section className="card table-card">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <SearchField
              value={filters.search}
              onChange={(search) => update({ search })}
              placeholder="Search name or description…"
            />
            <Select
              aria-label="Type"
              value={filters.type}
              onChange={(event) => update({ type: event.target.value as CatalogFilters['type'] })}
            >
              <option value="">Products and services</option>
              <option value="SERVICE">Services</option>
              <option value="PRODUCT">Products</option>
            </Select>
            <Select
              aria-label="Availability"
              value={filters.status}
              onChange={(event) => update({ status: event.target.value as CatalogFilters['status'] })}
            >
              <option value="all">All items</option>
              <option value="active">Available</option>
              <option value="inactive">Unavailable</option>
            </Select>
            <Select
              aria-label="Sort"
              value={filters.sort}
              onChange={(event) => update({ sort: event.target.value as CatalogFilters['sort'] })}
            >
              <option value="name">Sort by name</option>
              <option value="type">Sort by type</option>
            </Select>
          </div>
          <div className="action-group">
            {can(user, { switch: 'showPricing' }) && (
              <Button
                variant="secondary"
                onClick={() => {
                  setExportError('');
                  exportCatalog().catch((caught) =>
                    setExportError(caught instanceof Error ? caught.message : 'The catalog could not be exported.'),
                  );
                }}
              >
                <Download size={15} />
                Export CSV
              </Button>
            )}
            {manage && (
              <Button variant="secondary" onClick={() => setImporting(true)}>
                <Upload size={15} />
                Import
              </Button>
            )}
            {manage && (
              <Button onClick={() => setEditing('new')}>
                <Plus size={16} />
                Add item
              </Button>
            )}
          </div>
        </div>
        {exportError && <ErrorMessage message={exportError} />}
        {resource.loading && !resource.data ? (
          <Loading />
        ) : resource.error ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : !items.length ? (
          <Empty
            title={
              filters.search || filters.type || filters.status !== 'all'
                ? 'No matching items'
                : 'Add your first product or service'
            }
            text="Saved items fill in name and price when you add them to quotes, jobs and invoices."
          />
        ) : (
          <div className="table-scroll">
            <table className="stack">
              <thead>
                <tr>
                  <th scope="col">Product / service</th>
                  <th scope="col">Type</th>
                  <th scope="col">Tax</th>
                  <th scope="col" className="numeric">
                    Unit cost
                  </th>
                  <th scope="col" className="numeric">
                    Markup
                  </th>
                  <th scope="col" className="numeric">
                    Unit price
                  </th>
                  <th scope="col">Availability</th>
                  {manage && <th scope="col" />}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className={item.active === false ? 'excluded-line' : undefined}>
                    <td>
                      <div className={`record-link${item.imageId ? ' with-image' : ''}`}>
                        {item.imageId && <ItemImageThumb src={itemImageSrc(item.imageId)} alt={item.name} />}
                        <div className="record-link">
                          <strong>{item.name}</strong>
                          <small>{item.description || 'No description'}</small>
                        </div>
                      </div>
                    </td>
                    <td>{humanize(item.type || 'SERVICE')}</td>
                    <td>{item.taxable === false ? 'Exempt' : 'Taxable'}</td>
                    <td className="numeric" data-label="Cost">
                      {money(item.unitCostCents)}
                    </td>
                    <td className="numeric" data-label="Markup">
                      {markupLabel(item.markupBps)}
                    </td>
                    <td className="numeric strong cell-end">{money(item.unitPriceCents)}</td>
                    <td>
                      <span className={`badge ${item.active === false ? 'gray' : 'green'}`}>
                        <span />
                        {item.active === false ? 'Unavailable' : 'Available'}
                      </span>
                    </td>
                    {manage && (
                      <td className="cell-actions">
                        <div className="table-actions">
                          <Button variant="ghost" aria-label={`Edit ${item.name}`} onClick={() => setEditing(item)}>
                            <Pencil size={14} />
                            Edit
                          </Button>
                          <Button variant="ghost" aria-label={`Delete ${item.name}`} onClick={() => setDeleting(item)}>
                            <Trash2 size={14} />
                            Delete
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="table-footer">
          {items.length} item{items.length === 1 ? '' : 's'}
        </div>
      </section>
      {importing && (
        <CatalogImportDialog
          onClose={() => setImporting(false)}
          onDone={(message) => {
            setImporting(false);
            notify(message);
          }}
        />
      )}
      {editing && (
        <CatalogItemDialog
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
          }}
        />
      )}
      {deleting && (
        <Modal title="Delete item" onClose={() => setDeleting(null)}>
          <p className="confirm-copy">
            Delete “{deleting.name}” from your products and services? Quotes, jobs and invoices that already use it keep
            their own copies. To stop offering it without deleting, mark it unavailable instead.
          </p>
          <Form
            submitLabel="Delete item"
            onCancel={() => setDeleting(null)}
            onSubmit={async () => {
              await save(`products/${deleting.id}`, {}, 'DELETE');
              setDeleting(null);
              notify('Item deleted.');
            }}
          >
            {null}
          </Form>
        </Modal>
      )}
    </>
  );
}

function CatalogItemDialog({
  item,
  onClose,
  onSaved,
}: {
  item: CatalogItem | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [price, setPrice] = useState(item ? (item.unitPriceCents / 100).toFixed(2) : '');
  const [cost, setCost] = useState(item ? ((item.unitCostCents || 0) / 100).toFixed(2) : '0');
  const markup = formMarkup(price, cost);
  // One image, which new quote line items take by default.
  const [imageId, setImageId] = useState<string | null>(item?.imageId ?? null);
  // Defaults that booking forms copy when the item is added.
  const [bookable, setBookable] = useState(item?.bookable === true);
  const [minutes, setMinutes] = useState<number | null>(item?.bookingMinutes ?? null);
  const [allowQuantity, setAllowQuantity] = useState(item?.allowQuantity === true);
  const [minQuantity, setMinQuantity] = useState(item?.minQuantity ?? 1);
  const [maxQuantity, setMaxQuantity] = useState(item?.maxQuantity ?? 1);
  return (
    <Modal
      title={item ? `Edit ${item.name}` : 'Add product or service'}
      subtitle="Saved items fill in new line items. Changes never alter quotes, jobs or invoices that already use this item."
      onClose={onClose}
    >
      <Form
        submitLabel={item ? 'Save changes' : 'Add item'}
        onCancel={onClose}
        onSubmit={async (data) => {
          const booking = bookingDefaults({ bookable, minutes, allowQuantity, minQuantity, maxQuantity });
          if ('problem' in booking) throw new Error(booking.problem);
          const body = {
            ...booking.body,
            name: value(data, 'name'),
            type: value(data, 'type'),
            description: optional(data, 'description') ?? (item?.description ? '' : undefined),
            unitPriceCents: cents(data, 'price'),
            unitCostCents: cents(data, 'cost'),
            taxable: data.get('taxable') === 'on',
            ...(item ? { active: data.get('active') === 'on' } : {}),
            ...(imageId !== (item?.imageId ?? null) ? { imageId } : {}),
          };
          await save(item ? `products/${item.id}` : 'products', body, item ? 'PATCH' : 'POST');
          onSaved(item ? 'Item updated. Existing documents keep their own copies.' : 'Item added.');
        }}
      >
        <Field label="Name" required>
          <input name="name" required maxLength={500} defaultValue={item?.name} placeholder="e.g. Lawn maintenance" />
        </Field>
        <div className="form-row">
          <Field label="Type">
            <Select name="type" defaultValue={item?.type || 'SERVICE'}>
              <option value="SERVICE">Service</option>
              <option value="PRODUCT">Product</option>
            </Select>
          </Field>
          <Field label="Markup" hint="Over unit cost">
            <input readOnly value={markupLabel(markup)} aria-label="Markup" />
          </Field>
        </div>
        <Field label="Description">
          <textarea name="description" rows={3} maxLength={5000} defaultValue={item?.description} />
        </Field>
        <div className="form-row">
          <Field label="Unit price" required>
            <input
              name="price"
              type="number"
              min="0"
              step="0.01"
              required
              value={price}
              onChange={(event) => setPrice(event.target.value)}
            />
          </Field>
          <Field label="Unit cost">
            <input
              name="cost"
              type="number"
              min="0"
              step="0.01"
              value={cost}
              onChange={(event) => setCost(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Image" hint="Shown on quotes in the client hub, not on PDFs. PNG or JPG, up to 10 MB.">
          <ItemImageField imageId={imageId} label={item?.name || 'this item'} onChange={setImageId} />
        </Field>
        <label className="inline-checkbox">
          <input type="checkbox" name="taxable" defaultChecked={item ? item.taxable !== false : true} />
          Apply tax to this item by default
        </label>
        {item && (
          <label className="inline-checkbox">
            <input type="checkbox" name="active" defaultChecked={item.active !== false} />
            Available on quotes, jobs and invoices
          </label>
        )}
        <fieldset className="catalog-booking">
          <legend>Online booking</legend>
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={bookable}
              onChange={(event) => {
                setBookable(event.target.checked);
                if (event.target.checked && !minutes) setMinutes(60);
              }}
            />
            Bookable in online booking
          </label>
          <div className="form-row">
            <Field label="Service duration" hint="Booking forms start from this length.">
              <Select
                aria-label="Service duration"
                value={minutes ?? ''}
                onChange={(event) => setMinutes(event.target.value ? Number(event.target.value) : null)}
              >
                <option value="">Not set</option>
                {durationOptions.map((option) => (
                  <option key={option} value={option}>
                    {minutesLabel(option)}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="catalog-quantity">
              <label className="inline-checkbox">
                <input
                  type="checkbox"
                  checked={allowQuantity}
                  onChange={(event) => {
                    setAllowQuantity(event.target.checked);
                    if (event.target.checked && maxQuantity < 2) setMaxQuantity(5);
                  }}
                />
                Allow clients to select quantity
              </label>
              {allowQuantity && (
                <span className="booking-quantity">
                  <input
                    aria-label="Fewest a client can book"
                    type="number"
                    min={1}
                    max={99}
                    value={minQuantity}
                    onChange={(event) =>
                      setMinQuantity(Math.max(1, Math.min(99, Math.round(Number(event.target.value)) || 1)))
                    }
                  />
                  <span>to</span>
                  <input
                    aria-label="Most a client can book"
                    type="number"
                    min={1}
                    max={99}
                    value={maxQuantity}
                    onChange={(event) =>
                      setMaxQuantity(Math.max(1, Math.min(99, Math.round(Number(event.target.value)) || 1)))
                    }
                  />
                </span>
              )}
            </div>
          </div>
        </fieldset>
      </Form>
    </Modal>
  );
}
