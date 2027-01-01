'use client';

import Link from 'next/link';
import { RecordProblem } from './record-problem';
import { useState } from 'react';
import { ArrowLeft, ChevronRight, Mail, MapPin, Pencil, Phone, Trash2 } from 'lucide-react';
import { DeletePropertyDialog } from './property-delete';
import { PropertyChemicalTreatments, type TreatmentList } from './chemicals';
import { date, money, type Property, type Work, visitTimeRange } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { assessmentBadge } from '@/lib/request-status';
import { Badge, Button, Empty, Loading, SectionTitle } from './ui';
import { PropertyForm } from './crm-forms';
import { WorkTable, type WorkKind } from './work';
import type { PageProps } from './workspace';
import { CustomFieldsCard } from './custom-fields';
import { can, canCreate, onMenu } from '@/lib/permissions';
import { PropertyLocationCard } from './maps';

type HistoryTab = WorkKind | 'visits' | 'assessments' | 'treatments';
const pricedSource = { QUOTE: ['Quote', 'quotes'], JOB: ['Job', 'jobs'], INVOICE: ['Invoice', 'invoices'] } as const;

export function Properties({ id, refresh, notify, user }: PageProps & { id?: string }) {
  const resource = useResource<Property>(id ? `properties/${id}` : null, refresh);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [tab, setTab] = useState<HistoryTab>('visits');
  // The property page's Treatments tab, shown while tracking is on or treatments exist.
  const [treated, setTreated] = useState(0);
  const treatments = useResource<TreatmentList>(
    id && user.role !== 'FIELD' ? `chemical-treatments?propertyId=${encodeURIComponent(id)}` : null,
    refresh + treated,
  );
  const showTreatments = !!treatments.data && (treatments.data.enabled || treatments.data.items.length > 0);
  if (!id)
    return (
      <Empty
        title="Choose a service property"
        text="Open a client to view their service properties."
        action={
          <Link className="button primary" href="/clients">
            Go to clients
          </Link>
        }
      />
    );
  // A refresh after a change (notify) keeps this property on screen instead of flashing the loading screen.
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
  const property = resource.data;
  const clientId = property.clientId || property.client?.id || '';
  return (
    <>
      <Link className="back-link" href={`/clients/${clientId}`}>
        <ArrowLeft size={15} />
        {property.client?.name || 'Back to client'}
      </Link>
      <div className="detail-heading">
        <div className="detail-identity">
          <span className="avatar large">
            <MapPin size={25} />
          </span>
          <div>
            <div className="eyebrow">SERVICE PROPERTY</div>
            <h1>{property.name || property.address}</h1>
            <p>
              {property.address}
              {property.city && `, ${property.city}`}
              {property.postalCode && ` ${property.postalCode}`}
            </p>
          </div>
        </div>
        <div className="action-group">
          {can(user, { area: 'clients', level: 'EDIT' }) && (
            <Button variant="secondary" onClick={() => setEditing(true)}>
              <Pencil size={14} />
              Edit property
            </Button>
          )}
          {can(user, { area: 'clients', level: 'DELETE' }) && (
            <Button variant="secondary" onClick={() => setDeleting(true)}>
              <Trash2 size={14} />
              Delete property
            </Button>
          )}
        </div>
      </div>
      <div className="detail-grid">
        <aside className="detail-sidebar">
          <section className="card">
            <SectionTitle title="Property details" />
            <Link className="client-heading" href={`/clients/${clientId}`}>
              {property.client?.name || 'View client'}
              <ChevronRight size={16} />
            </Link>
            <div className="property-compact">
              <MapPin size={17} />
              <div>
                <small>Service address</small>
                <p>{property.address}</p>
                <p>
                  {property.city} {property.postalCode}
                </p>
              </div>
            </div>
            <div className="notes-block">
              <small>ACCESS NOTES</small>
              <p>{property.accessNotes || 'No access notes provided.'}</p>
            </div>
            <div className="stack-links">
              {(['requests', 'quotes', 'jobs', 'invoices'] as const)
                .filter((kind) => canCreate(user, kind))
                .map((kind) => (
                  <Link key={kind} href={`/${kind}?new=1&clientId=${clientId}&propertyId=${property.id}`}>
                    New {kind.slice(0, -1)}
                    <ChevronRight size={15} />
                  </Link>
                ))}
            </div>
          </section>
          <PropertyLocationCard property={property} user={user} notify={notify} />
          {user.role !== 'FIELD' && (
            <CustomFieldsCard
              entityType="PROPERTY"
              entityId={property.id}
              canEdit={can(user, { area: 'clients', level: 'EDIT' })}
              canAddField={user.role === 'ADMIN'}
            />
          )}
          <section className="card">
            <SectionTitle title="Property contacts" />
            {property.contacts?.length ? (
              <div className="property-contacts">
                {property.contacts.map((contact) => (
                  <div key={contact.id}>
                    <strong>{contact.name}</strong>
                    <small>
                      {contact.role || 'Client contact'}
                      {contact.active === false ? ' · Inactive' : ''}
                    </small>
                    {contact.email && (
                      <a href={`mailto:${contact.email}`}>
                        <Mail size={12} />
                        {contact.email}
                      </a>
                    )}
                    {contact.phone && (
                      <a href={`tel:${contact.phone}`}>
                        <Phone size={12} />
                        {contact.phone}
                      </a>
                    )}
                    {contact.isBillingContact && <span className="tag-chip">Billing contact</span>}
                  </div>
                ))}
              </div>
            ) : (
              <Empty title="No property contacts" text="Assign contacts to this property from the client profile." />
            )}
          </section>
          {property.recentPricing && (
            <section className="card recent-pricing">
              <SectionTitle
                title="Recent pricing"
                description="The price each product or service last had at this property."
              />
              {property.recentPricing.length ? (
                <ul>
                  {property.recentPricing.map((item) => (
                    <li key={`${item.source.kind}:${item.source.id}:${item.name}`}>
                      <span>
                        <strong>{item.name}</strong>
                        <small>
                          <Link className="text-link" href={`/${pricedSource[item.source.kind][1]}/${item.source.id}`}>
                            {pricedSource[item.source.kind][0]} #{item.source.number}
                          </Link>{' '}
                          · {date(item.at)}
                        </small>
                      </span>
                      <b>{money(item.unitPriceCents)}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No quotes, jobs or invoices with prices at this property yet.</p>
              )}
            </section>
          )}
        </aside>
        <section className="card table-card">
          <div className="section-title padded">
            <div>
              <h2>Property service history</h2>
              <p>Work and appointments connected to this address.</p>
            </div>
          </div>
          <div className="history-tabs property-history-tabs">
            {(['visits', 'assessments', 'requests', 'quotes', 'jobs', 'invoices'] as const).map((kind) => (
              <button
                key={kind}
                aria-pressed={tab === kind}
                className={tab === kind ? 'selected' : ''}
                onClick={() => setTab(kind)}
              >
                {kind.charAt(0).toUpperCase() + kind.slice(1)}
                <span>{property[kind]?.length || 0}</span>
              </button>
            ))}
            {showTreatments && (
              <button
                aria-pressed={tab === 'treatments'}
                className={tab === 'treatments' ? 'selected' : ''}
                onClick={() => setTab('treatments')}
              >
                Treatments<span>{treatments.data?.items.length ?? 0}</span>
              </button>
            )}
          </div>
          {tab === 'treatments' ? (
            <PropertyChemicalTreatments
              list={treatments}
              user={user}
              onChanged={() => setTreated((value) => value + 1)}
            />
          ) : tab === 'visits' ? (
            property.visits?.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Service visit</th>
                      <th scope="col">Status</th>
                      <th scope="col">Assigned team</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {property.visits.map((visit) => (
                      <tr key={visit.id}>
                        <td>
                          <div className="record-link">
                            <strong>{date(visit.startAt)}</strong>
                            <small>{visitTimeRange(visit)}</small>
                          </div>
                        </td>
                        <td>
                          <Badge status={visit.status} />
                        </td>
                        <td>
                          {visit.assignments?.map((assignment) => assignment.user.name).join(', ') || 'Unassigned'}
                        </td>
                        <td>
                          <Link className="text-link" href={`/jobs/${visit.jobId}`}>
                            View job
                            <ChevronRight size={14} />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No visits for this property" text="Scheduled job visits will appear here." />
            )
          ) : tab === 'assessments' ? (
            property.assessments?.length ? (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Assessment</th>
                      <th scope="col">Status</th>
                      <th scope="col">Assigned team</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {property.assessments.map((assessment) => (
                      <tr key={assessment.id}>
                        <td>
                          <div className="record-link">
                            <strong>{assessment.startAt ? date(assessment.startAt) : 'Not scheduled yet'}</strong>
                            <small>{visitTimeRange(assessment)}</small>
                          </div>
                        </td>
                        <td>
                          <Badge status={assessmentBadge(assessment)} />
                        </td>
                        <td>
                          {assessment.assignments?.map((assignment) => assignment.user.name).join(', ') || 'Unassigned'}
                        </td>
                        <td>
                          <Link
                            className="text-link"
                            href={`/requests/${assessment.requestId || assessment.request?.id}`}
                          >
                            View request
                            <ChevronRight size={14} />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="No assessments for this property" text="Assessments of client requests will appear here." />
            )
          ) : property[tab]?.length ? (
            <WorkTable
              kind={tab}
              rows={(property[tab] as Work[]).map((record) => ({
                ...record,
                client: record.client || property.client,
              }))}
            />
          ) : (
            <Empty title={`No ${tab} for this property`} text="New work linked to this address will appear here." />
          )}
        </section>
      </div>
      {editing && (
        <PropertyForm
          clientId={clientId}
          property={property}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            notify('Property updated.');
          }}
        />
      )}
      {deleting && (
        <DeletePropertyDialog
          property={property}
          clientId={clientId}
          onClose={() => setDeleting(false)}
          notify={notify}
        />
      )}
    </>
  );
}
