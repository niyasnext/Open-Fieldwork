'use client';

import Link from 'next/link';
import { RecordProblem } from './record-problem';
import { emptyClients } from '@/lib/empty-list';
import { useRouter } from 'next/navigation';
import { useRef, useState, Fragment, useEffect } from 'react';
import {
  Archive,
  CalendarClock,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Download,
  Mail,
  MapPin,
  Merge,
  Pencil,
  Phone,
  Plus,
  RotateCcw,
  Eye,
  Tags,
  Trash2,
  Upload,
  Users,
  ArrowDown,
  ArrowUp,
  LayoutList,
} from 'lucide-react';
import { ClientImportDialog } from './client-import';
import { ClientExportDialog } from './client-export';
import { MergeClientDialog } from './client-merge';
import { previewHref } from '@/lib/portal-preview';
import { date, initials, money, type Classification, type Client, type Contact, type User } from '@/lib/api';
import { clientSorts, sinceLabel, sortQuery, trend, type ClientSummary } from '@/lib/client-lifecycle';
import { ClientSchedule } from './client-schedule';
import { ClientCommunicationList, LastCommunication } from './client-communications';
import { ClientFilesCard } from './client-files';
import { NotesCard } from './notes-card';
import {
  ArchiveClientDialog,
  BulkDeleteDialog,
  ClientRowMenu,
  ClientTagsDialog,
  DeleteClientDialog,
  EmailClientDialog,
  LoginEmailDialog,
} from './client-actions';
import { pageSelection } from '@/lib/client-actions';
import { toastKey, toastRecord } from '@/lib/toast';
import type { ClientCommunications } from '@/lib/client-communications';
import { ClientChemicalTreatments } from './chemicals';
import { CustomFieldsCard } from './custom-fields';
import { can, canCreate, onMenu, seesClientHub } from '@/lib/permissions';
import {
  clientLayout,
  clientLayoutKey,
  clientSections,
  defaultClientLayout,
  isDefaultLayout,
  moveSection,
  type ClientSection,
} from '@/lib/client-layout';
import { useCreateForm, useCollection, useDebouncedValue, useResource } from '@/lib/hooks';
import {
  Badge,
  Button,
  Empty,
  ErrorMessage,
  Loading,
  SearchField,
  SectionTitle,
  Select,
  Modal,
  MoreActions,
} from './ui';
import { ClientForm, ClassificationManager, ContactForm, PropertyForm } from './crm-forms';
import { nameDetail } from '@/lib/client-names';
import { emailRows, emailTypeLabel, phoneRows, phoneTypeLabel } from '@/lib/contact-methods';
import { clientTermLabel, type PaymentTerms } from '@/lib/payment-terms';
import { PortalAccess } from './portal';
import { WorkTable, type WorkKind } from './work';
import { WhatsappButton } from './whatsapp';
import { ClientInvoiceDialog } from './invoicing/client-invoice';
import { ClientBillingCard } from './deposits';
import type { PageProps } from './workspace';

export function Clients(props: PageProps & { id?: string }) {
  return props.id ? <ClientDetail {...props} id={props.id} /> : <ClientDirectory {...props} />;
}

function ClientDirectory({ refresh, notify, user }: PageProps) {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [status, setStatus] = useState('active');
  const [sourceId, setSourceId] = useState('');
  const [sortChoice, setSortChoice] = useState('name-asc');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [tagMode, setTagMode] = useState('any');
  const [page, setPage] = useState(0);
  const [modal, setModal] = useState<'labels' | 'import' | 'export' | null>(null);
  const [create, setCreate] = useCreateForm(can(user, { area: 'clients', level: 'EDIT' }));
  const router = useRouter();
  const pageSize = 25;
  const query = new URLSearchParams({
    search: debouncedSearch,
    status,
    limit: String(pageSize),
    offset: String(page * pageSize),
    tagMode,
    ...sortQuery(sortChoice),
  });
  // new leads and clients in the last 30 days, and new clients this year.
  const summary = useResource<ClientSummary>('clients/summary', refresh);
  if (sourceId) query.set('leadSourceId', sourceId);
  if (tagIds.length) query.set('tagIds', tagIds.join(','));
  const resource = useCollection<Client>(`clients?${query}`, refresh);
  const tags = useResource<Classification[]>('tags?status=all', refresh);
  const sources = useResource<Classification[]>('lead-sources?status=all', refresh);
  const clients = resource.data?.items || [];
  const total = resource.data?.total || 0;
  // A selection belongs to the page and filters it was made on.
  const canEdit = can(user, { area: 'clients', level: 'EDIT' }),
    canDelete = can(user, { area: 'clients', level: 'DELETE' }),
    canArchive = user.role === 'ADMIN';
  const canEmail = user.role !== 'FIELD' && can(user, { switch: 'clientCommunications' });
  const queryKey = query.toString();
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const selected = selection.key === queryKey ? selection.ids : [];
  const chosen = clients.filter((client) => selected.includes(client.id));
  const pageState = pageSelection(
    selected,
    clients.map((client) => client.id),
  );
  const listed = onMenu(user, 'clients'),
    selectable = listed && (canEdit || canDelete);
  const toggle = (id: string) =>
    setSelection({
      key: queryKey,
      ids: selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id],
    });
  const [action, setAction] = useState<{
    kind: 'tags' | 'email' | 'archive' | 'delete' | 'merge' | 'bulk-tags' | 'bulk-delete';
    client?: Client;
  } | null>(null);
  const finish = (message: string) => {
    setAction(null);
    setSelection({ key: '', ids: [] });
    notify(message);
  };
  return (
    <>
      {summary.data && (
        <div className="summary-strip client-metrics">
          <div>
            <span className="summary-icon">
              <Users size={19} />
            </span>
            <div>
              <small>New leads · last 30 days</small>
              <strong>{summary.data.newLeads}</strong>
              <small className="summary-detail">{trend(summary.data.newLeads, summary.data.newLeadsPrevious)}</small>
            </div>
          </div>
          <div>
            <span className="summary-icon green">
              <ArrowUpRight size={19} />
            </span>
            <div>
              <small>New clients · last 30 days</small>
              <strong>{summary.data.newClients}</strong>
              <small className="summary-detail">
                {trend(summary.data.newClients, summary.data.newClientsPrevious)}
              </small>
            </div>
          </div>
          <div>
            <span className="summary-icon amber">
              <Plus size={19} />
            </span>
            <div>
              <small title="Leads become clients with a job, a sent invoice or an approved quote.">
                New clients this year
              </small>
              <strong>{summary.data.newClientsYtd}</strong>
            </div>
          </div>
        </div>
      )}
      <section className="card table-card client-directory-card">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <SearchField
              value={search}
              onChange={(value) => {
                setSearch(value);
                setPage(0);
              }}
              placeholder="Search names, emails, or phones…"
            />
          </div>
          <div className="action-group">
            <MoreActions>
              {can(user, { area: 'clients', level: 'EDIT' }) && (
                <Button variant="ghost" onClick={() => setModal('labels')}>
                  <Tags size={15} />
                  Manage labels
                </Button>
              )}
              {user.role === 'ADMIN' && (
                <Button variant="ghost" onClick={() => setModal('import')}>
                  <Upload size={15} />
                  Import clients
                </Button>
              )}
              {user.role === 'ADMIN' && (
                <Button variant="ghost" onClick={() => setModal('export')}>
                  <Download size={15} />
                  Export clients
                </Button>
              )}
            </MoreActions>
            {listed && can(user, { area: 'clients', level: 'EDIT' }) && (
              <Button onClick={() => setCreate(true)}>
                <Plus size={16} />
                New client
              </Button>
            )}
          </div>
        </div>
        <div className="directory-filters">
          <Select
            aria-label="Client status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(0);
            }}
          >
            <option value="active">Active (leads and clients)</option>
            <option value="lead">Leads</option>
            <option value="client">Clients</option>
            <option value="archived">Archived</option>
            <option value="all">All</option>
          </Select>
          <Select
            aria-label="Sort clients"
            value={sortChoice}
            onChange={(event) => {
              setSortChoice(event.target.value);
              setPage(0);
            }}
          >
            {clientSorts.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Filter by lead source"
            value={sourceId}
            onChange={(event) => {
              setSourceId(event.target.value);
              setPage(0);
            }}
          >
            <option value="">All lead sources</option>
            {sources.data?.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
                {source.active ? '' : ' (inactive)'}
              </option>
            ))}
          </Select>
          <details className="tag-filter">
            <summary>
              <Tags size={13} />
              Tags{tagIds.length ? ` (${tagIds.length})` : ''}
            </summary>
            <div>
              {tags.data?.length ? (
                tags.data.map((tag) => (
                  <label key={tag.id}>
                    <input
                      type="checkbox"
                      checked={tagIds.includes(tag.id)}
                      onChange={(event) => {
                        setTagIds((current) =>
                          event.target.checked ? [...current, tag.id] : current.filter((id) => id !== tag.id),
                        );
                        setPage(0);
                      }}
                    />
                    {tag.name}
                    {!tag.active && <small>Inactive</small>}
                  </label>
                ))
              ) : (
                <p>No tags available.</p>
              )}
            </div>
          </details>
          {tagIds.length > 1 && (
            <Select
              aria-label="Tag matching rule"
              value={tagMode}
              onChange={(event) => {
                setTagMode(event.target.value);
                setPage(0);
              }}
            >
              <option value="any">Match any tag</option>
              <option value="all">Match every tag</option>
            </Select>
          )}
          {(search || status !== 'active' || sourceId || tagIds.length > 0) && (
            <Button
              variant="ghost"
              onClick={() => {
                setSearch('');
                setStatus('active');
                setSourceId('');
                setTagIds([]);
                setTagMode('any');
                setPage(0);
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
        {chosen.length > 0 && (
          <div className="bulk-bar" role="region" aria-label="Selected clients">
            <strong>{chosen.length} selected</strong>
            {canEdit && (
              <Button variant="secondary" onClick={() => setAction({ kind: 'bulk-tags' })}>
                <Tags size={14} />
                Edit tags
              </Button>
            )}
            {canDelete && (
              <Button variant="danger" onClick={() => setAction({ kind: 'bulk-delete' })}>
                <Trash2 size={14} />
                Delete
              </Button>
            )}
            <Button variant="ghost" onClick={() => setSelection({ key: '', ids: [] })}>
              Clear selection
            </Button>
          </div>
        )}
        {(tags.error || sources.error) && (
          <div className="directory-filter-errors">
            <ErrorMessage
              message={tags.error || sources.error}
              retry={() => {
                void tags.reload();
                void sources.reload();
              }}
            />
          </div>
        )}
        {resource.loading ? (
          <Loading />
        ) : resource.error ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : clients.length ? (
          <div className="table-scroll">
            {/* The roles are written out because Safari drops those of a table whose rows are laid out as cards. */}
            <table className="stack" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  {selectable && (
                    <th role="columnheader" scope="col" className="select-cell">
                      <input
                        type="checkbox"
                        aria-label="Select all clients on this page"
                        checked={pageState === 'all'}
                        ref={(element) => {
                          if (element) element.indeterminate = pageState === 'some';
                        }}
                        onChange={() =>
                          setSelection({
                            key: queryKey,
                            ids: pageState === 'all' ? [] : clients.map((client) => client.id),
                          })
                        }
                      />
                    </th>
                  )}
                  <th role="columnheader" scope="col">
                    Client
                  </th>
                  <th role="columnheader" scope="col">
                    Contact information
                  </th>
                  <th role="columnheader" scope="col">
                    Tags
                  </th>
                  <th role="columnheader" scope="col">
                    Lead source
                  </th>
                  <th role="columnheader" scope="col">
                    Properties
                  </th>
                  <th role="columnheader" scope="col">
                    Last activity
                  </th>
                  <th role="columnheader" scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {clients.map((client) => (
                  <tr role="row" key={client.id} className={selected.includes(client.id) ? 'selected-row' : undefined}>
                    {selectable && (
                      <td role="cell" className="select-cell">
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`Select ${client.name}`}
                            checked={selected.includes(client.id)}
                            onChange={() => toggle(client.id)}
                          />
                        </label>
                      </td>
                    )}
                    <td role="cell">
                      <Link className="table-person card-link" href={`/clients/${client.id}`}>
                        <span className="avatar">{initials(client.name)}</span>
                        <div>
                          <strong>{client.name}</strong>
                          {client.archived ? (
                            <small className="cell-note">Archived</small>
                          ) : (
                            client.lead && <small className="cell-note lead-label">Lead</small>
                          )}
                        </div>
                      </Link>
                    </td>
                    <td role="cell">
                      <div className="record-link">
                        <span>{client.email || 'No email'}</span>
                        <small>{client.phone || 'No phone'}</small>
                      </div>
                    </td>
                    <td role="cell" className={client.tags?.length ? undefined : 'cell-empty'}>
                      <div className="tag-chips">
                        {client.tags?.length
                          ? client.tags.map((tag) => (
                              <span key={tag.id} className={`tag-chip ${!tag.active ? 'inactive' : ''}`}>
                                {tag.name}
                              </span>
                            ))
                          : '—'}
                      </div>
                    </td>
                    <td role="cell" className="cell-empty">
                      {client.leadSource?.name || '—'}
                    </td>
                    <td role="cell" className="cell-empty">
                      <span className="inline-icon">
                        <MapPin size={13} />
                        {client.properties?.length || 0}
                      </span>
                    </td>
                    <td role="cell" className="muted" data-label="Active">
                      {client.lastActivityAt ? date(client.lastActivityAt) : '—'}
                    </td>
                    <td role="cell" className="cell-end">
                      <div className="row-actions">
                        <ClientRowMenu
                          client={client}
                          archived={!!client.archived}
                          canEdit={canEdit}
                          canEmail={canEmail}
                          canArchive={canArchive}
                          canDelete={canDelete}
                          canMerge={canDelete && listed}
                          onAction={(kind) => setAction({ kind, client })}
                        />
                        <Link className="icon-link" href={`/clients/${client.id}`} aria-label={`View ${client.name}`}>
                          <ChevronRight size={17} />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            {...emptyClients({
              filtered: !!(search || tagIds.length || sourceId) || status === 'lead' || status === 'client',
              archived: status === 'archived',
              edits: canEdit,
            })}
            action={
              canEdit && (
                <Button variant="secondary" onClick={() => setCreate(true)}>
                  <Plus size={15} />
                  Add client
                </Button>
              )
            }
          />
        )}
        <div className="table-footer directory-pagination">
          <span>
            {total
              ? `${page * pageSize + 1}–${Math.min((page + 1) * pageSize, total)} of ${total} clients`
              : '0 clients'}
          </span>
          <div>
            <Button
              variant="ghost"
              aria-label="Previous client page"
              disabled={page === 0 || resource.loading}
              onClick={() => setPage((current) => current - 1)}
            >
              <ChevronLeft size={14} />
              Previous
            </Button>
            <Button
              variant="ghost"
              aria-label="Next client page"
              disabled={(page + 1) * pageSize >= total || resource.loading}
              onClick={() => setPage((current) => current + 1)}
            >
              Next
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      </section>
      {create && (
        <ClientForm
          canAddField={user.role === 'ADMIN'}
          onClose={() => setCreate(false)}
          onSaved={(client) => {
            setCreate(false);
            notify('Client created.');
            router.push(`/clients/${client.id}`);
          }}
        />
      )}
      {modal === 'labels' && <ClassificationManager onClose={() => setModal(null)} notify={notify} />}
      {modal === 'export' && <ClientExportDialog tags={tags.data ?? []} onClose={() => setModal(null)} />}
      {modal === 'import' && (
        <ClientImportDialog
          onClose={() => setModal(null)}
          onDone={(message) => {
            setModal(null);
            notify(message);
          }}
        />
      )}
      {(action?.kind === 'tags' || action?.kind === 'bulk-tags') && (
        <ClientTagsDialog
          clients={action.client ? [action.client] : chosen}
          tags={tags.data ?? []}
          onClose={() => setAction(null)}
          onDone={finish}
        />
      )}
      {action?.kind === 'email' && action.client && (
        <EmailClientDialog
          client={action.client}
          onClose={() => setAction(null)}
          onDone={(message) => {
            setAction(null);
            notify(message);
          }}
        />
      )}
      {action?.kind === 'archive' && action.client && (
        <ArchiveClientDialog
          client={action.client}
          archived={!!action.client.archived}
          onClose={() => setAction(null)}
          onDone={finish}
        />
      )}
      {action?.kind === 'delete' && action.client && (
        <DeleteClientDialog client={action.client} onClose={() => setAction(null)} onDeleted={finish} />
      )}
      {action?.kind === 'merge' && action.client && (
        <MergeClientDialog
          client={action.client}
          onClose={() => setAction(null)}
          onMerged={(primaryId, message) => {
            // A merge from the list lands on the primary client.
            try {
              sessionStorage.setItem(toastKey, toastRecord(message, Date.now()));
            } catch {
              notify(message);
            }
            router.push(`/clients/${encodeURIComponent(primaryId)}`);
          }}
        />
      )}
      {action?.kind === 'bulk-delete' && (
        <BulkDeleteDialog clients={chosen} onClose={() => setAction(null)} onDone={finish} />
      )}
    </>
  );
}

function ClientDetail({ id, refresh, notify, user }: PageProps & { id: string }) {
  const resource = useResource<Client>(`clients/${id}`, refresh);
  // The payment term the client follows (office users; field users see no terms).
  const terms = useResource<PaymentTerms>(user.role === 'FIELD' ? null : 'payment-terms', refresh);
  const [modal, setModal] = useState<
    'edit' | 'property' | 'contact' | 'archive' | 'delete' | 'merge' | 'invoice' | 'email' | 'login-email' | null
  >(null);
  const router = useRouter();
  const [editingContact, setEditingContact] = useState<Contact | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  // Customize view: this user's order of the client page sections, kept in this browser.
  const [layout, setLayout] = useState<ClientSection[]>(defaultClientLayout);
  const [customizing, setCustomizing] = useState(false);
  useEffect(() => {
    try {
      setLayout(clientLayout(JSON.parse(window.localStorage.getItem(clientLayoutKey(user.id)) ?? 'null')));
    } catch {
      /* the default order */
    }
  }, [user.id]);
  const arrange = (next: ClientSection[]) => {
    setLayout(next);
    try {
      window.localStorage.setItem(clientLayoutKey(user.id), JSON.stringify(next));
    } catch {
      /* not kept */
    }
  };
  // The Communication tab beside the client information, for users with Client communications.
  const communicationsAllowed = user.role !== 'FIELD' && can(user, { switch: 'clientCommunications' });
  // Office users see every file of the client in its own tab.
  const filesAllowed = user.role !== 'FIELD' && can(user, { switch: 'filesAndMedia' });
  type ClientTab = 'information' | 'communication' | 'files';
  const tabs: { key: ClientTab; label: string }[] = [
    { key: 'information', label: 'Client information' },
    ...(communicationsAllowed ? [{ key: 'communication' as const, label: 'Communication' }] : []),
    ...(filesAllowed ? [{ key: 'files' as const, label: 'Files and media' }] : []),
  ];
  const [tab, setTab] = useState<ClientTab>('information');
  const communications = useResource<ClientCommunications>(
    communicationsAllowed ? `clients/${id}/communications` : null,
    refresh,
  );
  // A created invoice is announced once its result is dismissed, not behind the dialog that shows it.
  const invoiced = useRef(false);
  if (resource.loading && resource.data?.id !== id) return <Loading />;
  if (resource.error)
    return (
      <RecordProblem
        resource={resource}
        list={{ href: '/clients', name: 'Clients' }}
        assignedOnly={!onMenu(user, 'clients')}
      />
    );
  if (!resource.data) return <Empty />;
  const client = resource.data;
  const contacts = (client.contacts || []).filter((contact) => showInactive || contact.active !== false);
  const saved = (message: string) => {
    setModal(null);
    setEditingContact(null);
    notify(message);
  };
  const canEdit = can(user, { area: 'clients', level: 'EDIT' });
  const sectionViews: Record<ClientSection, React.ReactNode> = {
    billing: user.role !== 'FIELD' && can(user, { area: 'invoices', level: 'VIEW' }) && (
      <ClientBillingCard
        clientId={client.id}
        clientName={client.name}
        refresh={refresh}
        notify={notify}
        allowed={can(user, { switch: 'payments' })}
        canEmailStatement={can(user, { area: 'invoices', level: 'EDIT' })}
      />
    ),
    properties: (
      <section className="card">
        <SectionTitle
          title="Service properties"
          description="Addresses, access details, and service history."
          action={
            canEdit && (
              <Button variant="secondary" onClick={() => setModal('property')}>
                <Plus size={15} />
                Add property
              </Button>
            )
          }
        />
        {client.properties?.length ? (
          <div className="property-list">
            {client.properties.map((property) => (
              <Link className="property-card" href={`/properties/${property.id}`} key={property.id}>
                <span className="square-icon">
                  <MapPin size={19} />
                </span>
                <div>
                  <h3>{property.name || 'Service address'}</h3>
                  <p>{property.address}</p>
                  <p>{[property.city, property.postalCode].filter(Boolean).join(', ')}</p>
                </div>
                <ChevronRight size={16} />
              </Link>
            ))}
          </div>
        ) : (
          <Empty
            title={'No service properties'}
            text={canEdit ? 'Save the addresses your team visits.' : 'The addresses your team visits appear here.'}
          />
        )}
      </section>
    ),
    contacts: (
      <section className="card">
        <SectionTitle
          title="Additional contacts"
          description="People to contact for billing, access, and service."
          action={
            canEdit && (
              <Button
                variant="secondary"
                onClick={() => {
                  setEditingContact(null);
                  setModal('contact');
                }}
              >
                <Plus size={15} />
                Add contact
              </Button>
            )
          }
        />
        {client.contacts?.some((contact) => contact.active === false) && (
          <label className="inline-checkbox">
            <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} />
            Show inactive contacts
          </label>
        )}
        {contacts.length ? (
          <div className="contact-cards">
            {contacts.map((contact) => (
              <div key={contact.id} className={`contact-card ${contact.active === false ? 'inactive' : ''}`}>
                <div className="contact-card-heading">
                  <span className="avatar">{initials(contact.name)}</span>
                  <div>
                    <strong>{contact.name}</strong>
                    <small>{contact.role || 'Client contact'}</small>
                  </div>
                  {canEdit && (
                    <button
                      className="icon-button"
                      aria-label={`Edit ${contact.name}`}
                      onClick={() => {
                        setEditingContact(contact);
                        setModal('contact');
                      }}
                    >
                      <Pencil size={15} />
                    </button>
                  )}
                </div>
                {contact.email && (
                  <a href={`mailto:${contact.email}`}>
                    <Mail size={13} />
                    {contact.email}
                  </a>
                )}
                {contact.phone && (
                  <a href={`tel:${contact.phone}`}>
                    <Phone size={13} />
                    {contact.phone}
                  </a>
                )}
                <div className="contact-labels">
                  {contact.isBillingContact && <span className="tag-chip">Billing contact</span>}
                  {contact.active === false && <Badge status="INACTIVE" />}
                </div>
                {!!contact.propertyIds?.length && (
                  <p className="contact-properties">
                    <MapPin size={12} />
                    {contact.propertyIds
                      .map(
                        (propertyId) =>
                          client.properties?.find((property) => property.id === propertyId)?.name || 'Service property',
                      )
                      .join(', ')}
                  </p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <Empty
            title="No other contacts"
            text="Add a property manager, a billing contact or anyone else your team deals with."
          />
        )}
      </section>
    ),
    notes: user.role !== 'FIELD' && (
      <NotesCard kind="CLIENT" id={client.id} user={user} refresh={refresh} notify={notify} />
    ),
    schedule: user.role !== 'FIELD' && (
      <ClientSchedule clientId={client.id} clientName={client.name} user={user} refresh={refresh} notify={notify} />
    ),
    treatments: user.role !== 'FIELD' && <ClientChemicalTreatments client={client} user={user} refresh={refresh} />,
    customFields: user.role !== 'FIELD' && (
      <CustomFieldsCard
        entityType="CLIENT"
        entityId={client.id}
        canEdit={can(user, { area: 'clients', level: 'EDIT' })}
        canAddField={user.role === 'ADMIN'}
      />
    ),
    work: <ClientHistory client={client} user={user} />,
  };
  return (
    <>
      <div className="detail-heading">
        <div className="detail-identity">
          <span className="avatar large">{initials(client.name)}</span>
          <div>
            <h1>{client.name}</h1>
            {nameDetail(client) && <p className="client-name-detail">{nameDetail(client)}</p>}
            <div className="detail-subtitle">
              <Badge status={client.archived ? 'ARCHIVED' : client.lead ? 'LEAD' : 'ACTIVE'} />
              <span>
                {sinceLabel(client)} {date(client.createdAt)}
              </span>
              {user.role !== 'FIELD' &&
                can(user, { switch: 'showPricing' }) &&
                client.lifetimeValueCents !== undefined && (
                  <span>Lifetime value {money(client.lifetimeValueCents)}</span>
                )}
            </div>
          </div>
        </div>
        <div className="action-group">
          {can(user, { area: 'clients', level: 'EDIT' }) && (
            <PortalAccess
              clientId={client.id}
              onLoginEmail={communicationsAllowed ? () => setModal('login-email') : undefined}
            />
          )}
          {communicationsAllowed && (
            <Button variant="secondary" onClick={() => setModal('email')}>
              <Mail size={14} />
              Email
            </Button>
          )}
          <WhatsappButton user={user} kind="CLIENT" id={client.id} notify={notify} />
          {can(user, { area: 'clients', level: 'EDIT' }) && (
            <>
              <Button variant="secondary" onClick={() => setModal('edit')}>
                <Pencil size={14} />
                Edit client
              </Button>
            </>
          )}
          <MoreActions>
            {seesClientHub(user) && (
              <Link className="button secondary" href={previewHref(client.id)}>
                <Eye size={14} />
                View as client
              </Link>
            )}
            {user.role === 'ADMIN' && (
              <Button variant="ghost" onClick={() => setModal('archive')}>
                {client.archived ? <RotateCcw size={14} /> : <Archive size={14} />}
                {client.archived ? 'Reactivate' : 'Archive'}
              </Button>
            )}
            {can(user, { area: 'clients', level: 'DELETE' }) && onMenu(user, 'clients') && (
              <Button variant="ghost" onClick={() => setModal('merge')}>
                <Merge size={14} />
                Merge client
              </Button>
            )}
            {can(user, { area: 'clients', level: 'DELETE' }) && (
              <Button variant="ghost" onClick={() => setModal('delete')}>
                <Trash2 size={14} />
                Delete
              </Button>
            )}
          </MoreActions>
        </div>
      </div>
      {client.archived && (
        <div className="info-note archived-client-note">
          <Archive size={17} />
          <span>
            This client is archived. Their history is still here. Creating new work automatically reactivates their
            record.
          </span>
        </div>
      )}
      <div className="detail-grid">
        <aside className="detail-sidebar">
          <section className="card">
            <SectionTitle title="Contact information" />
            <div className="contact-list">
              {/* Every email and phone with its type; the first of each is the one documents and reminders use. */}
              {emailRows(client).length ? (
                emailRows(client).map((row, index) => (
                  <div key={`email-${index}`}>
                    <Mail size={17} />
                    <div>
                      <small>
                        {emailTypeLabel(row.type)} email
                        {index === 0 && emailRows(client).length > 1 ? ' · used for messages' : ''}
                      </small>
                      <a href={`mailto:${row.address}`}>{row.address}</a>
                    </div>
                  </div>
                ))
              ) : (
                <div>
                  <Mail size={17} />
                  <div>
                    <small>Email</small>
                    <span>Not provided</span>
                  </div>
                </div>
              )}
              {phoneRows(client).length ? (
                phoneRows(client).map((row, index) => (
                  <div key={`phone-${index}`}>
                    <Phone size={17} />
                    <div>
                      <small>
                        {phoneTypeLabel(row.type)} phone{row.receivesMessages ? ' · receives messages' : ''}
                      </small>
                      <a href={`tel:${row.number}`}>{row.number}</a>
                    </div>
                  </div>
                ))
              ) : (
                <div>
                  <Phone size={17} />
                  <div>
                    <small>Phone</small>
                    <span>Not provided</span>
                  </div>
                </div>
              )}
              {terms.data && (
                <div>
                  <CalendarClock size={17} />
                  <div>
                    <small>Payment terms</small>
                    <span>{clientTermLabel(terms.data, client)}</span>
                  </div>
                </div>
              )}
              {client.billingAddress && (
                <div>
                  <MapPin size={17} />
                  <div>
                    <small>Billing address</small>
                    <span className="preserve-lines">{client.billingAddress}</span>
                  </div>
                </div>
              )}
            </div>
            <div className="client-classification">
              <small>LEAD SOURCE</small>
              <p>
                {client.leadSource?.name || 'Not specified'}
                {client.leadSource?.active === false && <span className="muted"> (inactive)</span>}
              </p>
              <small>TAGS</small>
              <div className="tag-chips">
                {client.tags?.length ? (
                  client.tags.map((tag) => (
                    <span key={tag.id} className={`tag-chip ${!tag.active ? 'inactive' : ''}`}>
                      {tag.name}
                    </span>
                  ))
                ) : (
                  <span className="muted">No tags</span>
                )}
              </div>
            </div>
            {communicationsAllowed && (
              <LastCommunication resource={communications} onOpen={() => setTab('communication')} />
            )}
            {client.notes && (
              <div className="notes-block">
                <small>INTERNAL NOTES</small>
                <p>{client.notes}</p>
              </div>
            )}
            <div className="stack-links">
              {(['requests', 'quotes', 'jobs', 'invoices'] as const)
                .filter((kind) => canCreate(user, kind))
                .map((kind) =>
                  kind === 'invoices' && user.role !== 'FIELD' ? (
                    <button key={kind} type="button" aria-haspopup="dialog" onClick={() => setModal('invoice')}>
                      Create an invoice
                      <ArrowUpRight size={17} />
                    </button>
                  ) : (
                    <Link key={kind} href={`/${kind}?new=1&clientId=${client.id}`}>
                      Create {kind === 'invoices' ? 'an invoice' : `a ${kind.slice(0, -1)}`}
                      <ArrowUpRight size={17} />
                    </Link>
                  ),
                )}
            </div>
          </section>
        </aside>
        <div className="detail-main">
          {customizing && (
            <Modal
              title="Customize view"
              subtitle="Order the sections of client pages. Your order is kept in this browser."
              onClose={() => setCustomizing(false)}
            >
              <ol className="client-layout-list">
                {layout.map((key, index) => (
                  <li key={key}>
                    <span>{clientSections.find((section) => section.key === key)?.label}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Move ${clientSections.find((section) => section.key === key)?.label} up`}
                      disabled={index === 0}
                      onClick={() => arrange(moveSection(layout, key, -1))}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Move ${clientSections.find((section) => section.key === key)?.label} down`}
                      disabled={index === layout.length - 1}
                      onClick={() => arrange(moveSection(layout, key, 1))}
                    >
                      <ArrowDown size={14} />
                    </Button>
                  </li>
                ))}
              </ol>
              <footer className="form-footer">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={isDefaultLayout(layout)}
                  onClick={() => arrange(defaultClientLayout)}
                >
                  Reset to default
                </Button>
                <Button type="button" onClick={() => setCustomizing(false)}>
                  Done
                </Button>
              </footer>
            </Modal>
          )}
          <div className="client-layout-bar">
            {tabs.length > 1 && (
              <div className="history-tabs client-tabs" role="tablist" aria-label="Client sections">
                {tabs.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.key}
                    className={tab === item.key ? 'selected' : ''}
                    onClick={() => setTab(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            {tab !== 'communication' && tab !== 'files' && (
              <Button type="button" variant="ghost" onClick={() => setCustomizing(true)}>
                <LayoutList size={15} />
                Customize view
              </Button>
            )}
          </div>
          {communicationsAllowed && tab === 'communication' ? (
            <ClientCommunicationList resource={communications} clientId={client.id} />
          ) : filesAllowed && tab === 'files' ? (
            <ClientFilesCard
              clientId={client.id}
              clientName={client.name}
              canUpload={can(user, { area: 'clients', level: 'EDIT' })}
              refresh={refresh}
              notify={notify}
            />
          ) : (
            <>
              {/* Customize view: the sections in the order this user chose. */}
              {layout.map((key) => (
                <Fragment key={key}>{sectionViews[key]}</Fragment>
              ))}
            </>
          )}
        </div>
      </div>
      {modal === 'edit' && (
        <ClientForm client={client} onClose={() => setModal(null)} onSaved={() => saved('Client updated.')} />
      )}
      {modal === 'property' && (
        <PropertyForm
          clientId={client.id}
          canAddField={user.role === 'ADMIN'}
          onClose={() => setModal(null)}
          onSaved={() => saved('Service property added.')}
        />
      )}
      {modal === 'contact' && (
        <ContactForm
          client={client}
          contact={editingContact || undefined}
          onClose={() => setModal(null)}
          onSaved={() => saved('Contact saved.')}
        />
      )}
      {modal === 'invoice' && (
        <ClientInvoiceDialog
          client={client}
          onClose={() => {
            setModal(null);
            if (invoiced.current) {
              invoiced.current = false;
              notify('Draft invoices created from the selected jobs.');
            }
          }}
          onCreated={() => {
            invoiced.current = true;
          }}
        />
      )}
      {modal === 'archive' && (
        <ArchiveClientDialog
          client={client}
          archived={!!client.archived}
          onClose={() => setModal(null)}
          onDone={saved}
        />
      )}
      {modal === 'email' && <EmailClientDialog client={client} onClose={() => setModal(null)} onDone={saved} />}
      {modal === 'login-email' && <LoginEmailDialog client={client} onClose={() => setModal(null)} onDone={saved} />}
      {modal === 'merge' && (
        <MergeClientDialog
          client={client}
          onClose={() => setModal(null)}
          onMerged={(primaryId, message) => {
            if (primaryId === client.id) {
              saved(message);
              return;
            }
            // This client was merged into the other one and deleted, so the toast waits for the primary client's page.
            try {
              sessionStorage.setItem(toastKey, toastRecord(message, Date.now()));
            } catch {
              notify(message);
            }
            router.push(`/clients/${encodeURIComponent(primaryId)}`);
          }}
        />
      )}
      {modal === 'delete' && (
        <DeleteClientDialog
          client={client}
          onClose={() => setModal(null)}
          onDeleted={(message) => {
            // The workspace shows a stored toast after navigating; notify() would first reload this profile and ask for the deleted client.
            try {
              sessionStorage.setItem(toastKey, toastRecord(message, Date.now()));
            } catch {
              notify(message);
            }
            router.push('/clients');
          }}
        />
      )}
    </>
  );
}

function ClientHistory({ client, user }: { client: Client; user: User }) {
  // Only the areas this user can view.
  const kinds = (['requests', 'quotes', 'jobs', 'invoices'] as const).filter(
    (item) => user.role !== 'OFFICE' || can(user, { area: item, level: 'VIEW' }),
  );
  const [chosen, setKind] = useState<WorkKind>('jobs');
  const kind = kinds.includes(chosen as (typeof kinds)[number]) ? chosen : kinds[0];
  if (!kind) return null;
  const rows = (client[kind] || []).map((record) => ({ ...record, client: record.client || client }));
  return (
    <section className="card table-card">
      <div className="section-title padded">
        <h2>Client work history</h2>
      </div>
      <div className="history-tabs">
        {kinds.map((item) => (
          <button
            key={item}
            className={kind === item ? 'selected' : ''}
            aria-pressed={kind === item}
            onClick={() => setKind(item)}
          >
            {item.charAt(0).toUpperCase() + item.slice(1)}
            <span>{client[item]?.length || 0}</span>
          </button>
        ))}
      </div>
      {rows.length ? (
        <WorkTable kind={kind} rows={rows} />
      ) : (
        <Empty title={`No ${kind} yet`} text={`Work for this client will appear here as you create ${kind}.`} />
      )}
    </section>
  );
}
