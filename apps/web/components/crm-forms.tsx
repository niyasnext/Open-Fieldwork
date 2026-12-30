'use client';

import { useState, type ChangeEvent } from 'react';
import { Pencil, Plus, Tags, X } from 'lucide-react';
import { save, type Classification, type Client, type Contact, type Property } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { Badge, Button, Empty, ErrorMessage, Field, Form, Loading, Modal, Select, value } from './ui';
import { ReminderPreferenceFields } from './reminders/shared';
import { PropertyTaxField } from './taxes';
import { hasParts, nameFromParts, namePayload, titles, type Title } from '@/lib/client-names';
import {
  emailRows,
  emailTypes,
  MAX_EXTRA,
  methodsPayload,
  phoneRows,
  phoneTypes,
  type EmailRow,
  type EmailType,
  type PhoneRow,
  type PhoneType,
} from '@/lib/contact-methods';
import { clientTermLabel, type PaymentTerms } from '@/lib/payment-terms';
import { CustomFieldInputs, customFieldsBody } from './custom-fields';

/** The primary contact's title, first and last name and company name. A client with a single name (created
 * before name parts) keeps it until a first, last or company name replaces it. */
function ClientNameFields({ client }: { client?: Client }) {
  const singleName = !!client && !hasParts(client);
  const [parts, setParts] = useState({
    title: client?.title ?? '',
    firstName: client?.firstName ?? '',
    lastName: client?.lastName ?? '',
    companyName: client?.companyName ?? '',
    companyNamePrimary: !!client?.companyNamePrimary,
  });
  const [single, setSingle] = useState(client?.name ?? '');
  const set = (key: keyof typeof parts) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const target = event.target;
    setParts((current) => ({
      ...current,
      [key]: target instanceof HTMLInputElement && target.type === 'checkbox' ? target.checked : target.value,
    }));
  };
  const company = parts.companyName.trim();
  const shown =
    nameFromParts({ ...parts, title: (parts.title || null) as Title | null }) || (singleName ? single.trim() : '');
  return (
    <fieldset className="name-fields">
      <legend>Primary contact</legend>
      {singleName && (
        <Field label="Name" hint="This client has a single name. Fill in a first, last or company name to replace it.">
          <input name="name" maxLength={500} value={single} onChange={(event) => setSingle(event.target.value)} />
        </Field>
      )}
      <div className="form-row">
        <Field label="Title">
          <Select name="title" value={parts.title} onChange={set('title')}>
            <option value="">No title</option>
            {titles.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="First name">
          <input
            name="firstName"
            maxLength={200}
            autoComplete="given-name"
            value={parts.firstName}
            onChange={set('firstName')}
            placeholder="e.g. Alex"
          />
        </Field>
        <Field label="Last name">
          <input
            name="lastName"
            maxLength={200}
            autoComplete="family-name"
            value={parts.lastName}
            onChange={set('lastName')}
            placeholder="e.g. Morgan"
          />
        </Field>
      </div>
      <Field label="Company name" hint="For commercial clients or business contacts.">
        <input
          name="companyName"
          maxLength={200}
          autoComplete="organization"
          value={parts.companyName}
          onChange={set('companyName')}
        />
      </Field>
      <label className="inline-checkbox">
        <input
          name="companyNamePrimary"
          type="checkbox"
          checked={parts.companyNamePrimary && !!company}
          disabled={!company}
          onChange={set('companyNamePrimary')}
        />
        Use the company name as the primary name
      </label>
      <p className="name-preview" aria-live="polite">
        Shown as <strong>{shown || '—'}</strong>
        {parts.companyNamePrimary && company ? ' · commercial client' : ''}
      </p>
    </fieldset>
  );
}

/** The client's own payment term, or the company default for its kind. */
function ClientTermField({ client }: { client?: Client }) {
  const terms = useResource<PaymentTerms>('payment-terms');
  const [key, setKey] = useState(client?.paymentTermKey ?? '');
  const fallback = terms.data ? clientTermLabel(terms.data, { companyNamePrimary: client?.companyNamePrimary }) : '';
  return (
    <Field label="Payment terms" hint="Sets the due date when an invoice is sent without one.">
      <Select name="paymentTermKey" value={key} onChange={(event) => setKey(event.target.value)} disabled={!terms.data}>
        <option value="">
          {fallback ? `Company default: ${fallback.replace(/ default \((.*)\)$/, ' ($1)')}` : 'Company default'}
        </option>
        {terms.data?.terms.map((term) => (
          <option key={term.key} value={term.key}>
            {term.name}
          </option>
        ))}
      </Select>
      {terms.error && <ErrorMessage message={terms.error} retry={terms.reload} />}
    </Field>
  );
}

/** Typed phone numbers and email addresses; the first of each is the one messages and documents use. */
function ContactMethodFields({ client }: { client?: Client }) {
  const [phones, setPhones] = useState<PhoneRow[]>(() => {
    const rows = phoneRows(client);
    return rows.length ? rows : [{ number: '', type: 'MAIN', receivesMessages: false }];
  });
  const [emails, setEmails] = useState<EmailRow[]>(() => {
    const rows = emailRows(client);
    return rows.length ? rows : [{ address: '', type: 'MAIN' }];
  });
  const setPhone = (index: number, patch: Partial<PhoneRow>) =>
    setPhones((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const setEmail = (index: number, patch: Partial<EmailRow>) =>
    setEmails((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  return (
    <fieldset className="contact-methods">
      <legend>Communication</legend>
      <input type="hidden" name="contactPhones" value={JSON.stringify(phones)} />
      <input type="hidden" name="contactEmails" value={JSON.stringify(emails)} />
      {phones.map((row, index) => (
        <div className="method-row" key={`phone-${index}`}>
          <Field label={index ? 'Other phone' : 'Phone number'}>
            <input
              type="tel"
              maxLength={50}
              aria-label={`Phone number ${index + 1}`}
              value={row.number}
              onChange={(event) => setPhone(index, { number: event.target.value })}
            />
          </Field>
          <Field label="Type">
            <Select
              aria-label={`Phone number ${index + 1} type`}
              value={row.type}
              onChange={(event) => setPhone(index, { type: event.target.value as PhoneType })}
            >
              {phoneTypes.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <label className="inline-checkbox">
            <input
              type="checkbox"
              checked={row.receivesMessages}
              onChange={(event) => setPhone(index, { receivesMessages: event.target.checked })}
            />
            Receives messages
          </label>
          {phones.length > 1 && (
            <button
              type="button"
              className="method-remove"
              aria-label={`Remove phone number ${index + 1}`}
              onClick={() => setPhones((rows) => rows.filter((_, at) => at !== index))}
            >
              <X size={15} />
            </button>
          )}
        </div>
      ))}
      {phones.length <= MAX_EXTRA && (
        <button
          type="button"
          className="method-add"
          onClick={() => setPhones((rows) => [...rows, { number: '', type: 'MOBILE', receivesMessages: false }])}
        >
          <Plus size={14} />
          Add phone number
        </button>
      )}
      {emails.map((row, index) => (
        <div className="method-row" key={`email-${index}`}>
          <Field label={index ? 'Other email' : 'Email address'}>
            <input
              type="email"
              maxLength={320}
              aria-label={`Email address ${index + 1}`}
              value={row.address}
              placeholder={index ? undefined : 'alex@example.com'}
              onChange={(event) => setEmail(index, { address: event.target.value })}
            />
          </Field>
          <Field label="Type">
            <Select
              aria-label={`Email address ${index + 1} type`}
              value={row.type}
              onChange={(event) => setEmail(index, { type: event.target.value as EmailType })}
            >
              {emailTypes.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          {emails.length > 1 && (
            <button
              type="button"
              className="method-remove"
              aria-label={`Remove email address ${index + 1}`}
              onClick={() => setEmails((rows) => rows.filter((_, at) => at !== index))}
            >
              <X size={15} />
            </button>
          )}
        </div>
      ))}
      {emails.length <= MAX_EXTRA && (
        <button
          type="button"
          className="method-add"
          onClick={() => setEmails((rows) => [...rows, { address: '', type: 'WORK' }])}
        >
          <Plus size={14} />
          Add email address
        </button>
      )}
      <p className="name-preview">
        The first phone and email are the ones quotes, invoices and reminders use. Open Fieldwork sends no text
        messages; “Receives messages” is kept for your records.
      </p>
    </fieldset>
  );
}

/** `canAddField`: administrators can add a custom field from the create form. */
export function ClientForm({
  client,
  onClose,
  onSaved,
  canAddField = false,
}: {
  client?: Client;
  onClose: () => void;
  onSaved: (client: Client) => void;
  canAddField?: boolean;
}) {
  const [sourceId, setSourceId] = useState(client?.leadSourceId || client?.leadSource?.id || '');
  // The version these fields show, even if the page loads a newer one while the form is open.
  const [openedVersion] = useState(client?.updatedAt);
  const tags = useResource<Classification[]>('tags?status=all');
  const sources = useResource<Classification[]>('lead-sources?status=all');
  return (
    <Modal
      title={client ? 'Edit client' : 'A new relationship starts here'}
      subtitle="Keep the details that help you deliver great service."
      onClose={onClose}
    >
      <Form
        onCancel={onClose}
        submitLabel={client ? 'Save client' : 'Create client'}
        onSubmit={async (data) => {
          if (tags.loading || sources.loading) throw new Error('Please wait for tags and lead sources to load.');
          if (tags.error || sources.error)
            throw new Error('Tags and lead sources could not load. Retry before saving.');
          const naming = namePayload(
            {
              title: value(data, 'title'),
              firstName: value(data, 'firstName'),
              lastName: value(data, 'lastName'),
              companyName: value(data, 'companyName'),
              companyNamePrimary: data.get('companyNamePrimary') === 'on',
              name: value(data, 'name'),
            },
            !!client && !hasParts(client),
          );
          const methods = methodsPayload(
            JSON.parse(String(data.get('contactPhones') || '[]')),
            JSON.parse(String(data.get('contactEmails') || '[]')),
          );
          const result = await save<Client>(
            client ? `clients/${client.id}` : 'clients',
            {
              ...naming,
              ...methods,
              billingAddress: value(data, 'billingAddress'),
              notes: value(data, 'notes'),
              leadSourceId: value(data, 'leadSourceId') || null,
              paymentTermKey: value(data, 'paymentTermKey') || null,
              tagIds: data.getAll('tagIds').map(String),
              quoteFollowupsEnabled: data.get('quoteFollowupsEnabled') === 'on',
              invoiceRemindersEnabled: data.get('invoiceRemindersEnabled') === 'on',
              appointmentRemindersEnabled: data.get('appointmentRemindersEnabled') === 'on',
              jobFollowUpsEnabled: data.get('jobFollowUpsEnabled') === 'on',
              ...(client ? { expectedUpdatedAt: openedVersion } : customFieldsBody(data)),
            },
            client ? 'PATCH' : 'POST',
          );
          onSaved(result);
        }}
      >
        <ClientNameFields client={client} />
        <ContactMethodFields client={client} />
        <Field label="Billing address">
          <textarea name="billingAddress" rows={2} maxLength={5000} defaultValue={client?.billingAddress} />
        </Field>
        <Field label="Lead source">
          <Select
            name="leadSourceId"
            value={sourceId}
            onChange={(event) => setSourceId(event.target.value)}
            disabled={sources.loading || !!sources.error}
          >
            <option value="">No lead source</option>
            {sources.data
              ?.filter(
                (source) => source.active || source.id === client?.leadSourceId || source.id === client?.leadSource?.id,
              )
              .map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name}
                  {!source.active ? ' (inactive)' : ''}
                </option>
              ))}
          </Select>
          {sources.error && <ErrorMessage message={sources.error} retry={sources.reload} />}
        </Field>
        <ClientTermField client={client} />
        <div className="field">
          <span>Client tags</span>
          {tags.loading ? (
            <small>Loading tags…</small>
          ) : tags.error ? (
            <ErrorMessage message={tags.error} retry={tags.reload} />
          ) : tags.data?.some((tag) => tag.active || client?.tags?.some((existing) => existing.id === tag.id)) ? (
            <div className="checkbox-list">
              {tags.data
                .filter((tag) => tag.active || client?.tags?.some((existing) => existing.id === tag.id))
                .map((tag) => (
                  <label key={tag.id}>
                    <input
                      name="tagIds"
                      type="checkbox"
                      value={tag.id}
                      defaultChecked={client?.tags?.some((existing) => existing.id === tag.id)}
                    />
                    <span>
                      {tag.name}
                      {!tag.active && <small>Inactive label retained</small>}
                    </span>
                  </label>
                ))}
            </div>
          ) : (
            <small>No tags yet. Add tags through “Manage labels” in the client directory.</small>
          )}
        </div>
        <Field label="Internal notes">
          <textarea name="notes" rows={3} maxLength={5000} defaultValue={client?.notes} />
        </Field>
        {!client && <CustomFieldInputs target="CLIENT" canAddField={canAddField} />}
        <ReminderPreferenceFields
          quoteEnabled={client?.quoteFollowupsEnabled}
          invoiceEnabled={client?.invoiceRemindersEnabled}
          appointmentEnabled={client?.appointmentRemindersEnabled}
          followUpEnabled={client?.jobFollowUpsEnabled}
        />
      </Form>
    </Modal>
  );
}

export function PropertyForm({
  clientId,
  property,
  onClose,
  onSaved,
  canAddField = false,
}: {
  clientId: string;
  property?: Property;
  onClose: () => void;
  onSaved: () => void;
  canAddField?: boolean;
}) {
  const [openedVersion] = useState(property?.updatedAt);
  return (
    <Modal
      title={property ? 'Edit service property' : 'Add a service property'}
      subtitle="Give your team the right address and access details."
      onClose={onClose}
    >
      <Form
        onCancel={onClose}
        submitLabel={property ? 'Save property' : 'Add property'}
        onSubmit={async (data) => {
          await save(
            property ? `properties/${property.id}` : `clients/${clientId}/properties`,
            {
              name: value(data, 'name'),
              address: value(data, 'address'),
              city: value(data, 'city'),
              postalCode: value(data, 'postalCode'),
              accessNotes: value(data, 'accessNotes'),
              taxId: value(data, 'taxId') || null,
              ...(property ? { expectedUpdatedAt: openedVersion } : customFieldsBody(data)),
            },
            property ? 'PATCH' : 'POST',
          );
          onSaved();
        }}
      >
        <Field label="Property name" required>
          <input name="name" required defaultValue={property?.name} placeholder="e.g. Main residence" />
        </Field>
        <Field label="Street address" required>
          <input name="address" required defaultValue={property?.address} placeholder="123 Oak Street" />
        </Field>
        <div className="form-row">
          <Field label="City">
            <input name="city" defaultValue={property?.city} />
          </Field>
          <Field label="Postal code">
            <input name="postalCode" maxLength={30} defaultValue={property?.postalCode} />
          </Field>
        </div>
        <Field label="Access notes">
          <textarea
            name="accessNotes"
            rows={4}
            defaultValue={property?.accessNotes}
            placeholder="Gate codes, parking instructions, and details for the team"
          />
        </Field>
        <PropertyTaxField defaultValue={property?.taxId} />
        {!property && <CustomFieldInputs target="PROPERTY" canAddField={canAddField} />}
      </Form>
    </Modal>
  );
}

export function ContactForm({
  client,
  contact,
  onClose,
  onSaved,
}: {
  client: Client;
  contact?: Contact;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <Modal
      title={contact ? 'Edit contact' : 'Add a client contact'}
      subtitle="A person your team can reach for this client or property."
      onClose={onClose}
    >
      <Form
        onCancel={onClose}
        submitLabel={contact ? 'Save contact' : 'Add contact'}
        onSubmit={async (data) => {
          await save(
            contact ? `clients/${client.id}/contacts/${contact.id}` : `clients/${client.id}/contacts`,
            {
              name: value(data, 'name'),
              role: value(data, 'role'),
              email: value(data, 'email'),
              phone: value(data, 'phone'),
              isBillingContact: data.get('isBillingContact') === 'on',
              propertyIds: data.getAll('propertyIds').map(String),
              quoteFollowupsEnabled: data.get('quoteFollowupsEnabled') === 'on',
              invoiceRemindersEnabled: data.get('invoiceRemindersEnabled') === 'on',
              appointmentRemindersEnabled: data.get('appointmentRemindersEnabled') === 'on',
              jobFollowUpsEnabled: data.get('jobFollowUpsEnabled') === 'on',
              ...(contact ? { active: data.get('active') === 'on' } : {}),
            },
            contact ? 'PATCH' : 'POST',
          );
          onSaved();
        }}
      >
        <Field label="Full name" required>
          <input name="name" required defaultValue={contact?.name} />
        </Field>
        <Field label="Role or relationship">
          <input name="role" maxLength={100} defaultValue={contact?.role} placeholder="e.g. Property manager" />
        </Field>
        <div className="form-row">
          <Field label="Email">
            <input name="email" type="email" defaultValue={contact?.email} />
          </Field>
          <Field label="Phone">
            <input name="phone" type="tel" maxLength={50} defaultValue={contact?.phone} />
          </Field>
        </div>
        <label className="inline-checkbox">
          <input name="isBillingContact" type="checkbox" defaultChecked={contact?.isBillingContact} />
          Billing contact
        </label>
        {contact && (
          <label className="inline-checkbox">
            <input name="active" type="checkbox" defaultChecked={contact.active !== false} />
            Active contact
          </label>
        )}
        <ReminderPreferenceFields
          quoteEnabled={contact?.quoteFollowupsEnabled}
          invoiceEnabled={contact?.invoiceRemindersEnabled}
          appointmentEnabled={contact?.appointmentRemindersEnabled}
          followUpEnabled={contact?.jobFollowUpsEnabled}
        />
        {!!client.properties?.length && (
          <div className="field">
            <span>Associated service properties</span>
            <div className="checkbox-list">
              {client.properties.map((property) => (
                <label key={property.id}>
                  <input
                    name="propertyIds"
                    type="checkbox"
                    value={property.id}
                    defaultChecked={contact?.propertyIds?.includes(property.id)}
                  />
                  <span>
                    {property.name || property.address}
                    <small>{property.address}</small>
                  </span>
                </label>
              ))}
            </div>
            <small>Leave empty when this contact is associated with the client generally.</small>
          </div>
        )}
      </Form>
    </Modal>
  );
}

export function ClassificationManager({ onClose, notify }: { onClose: () => void; notify: (message: string) => void }) {
  const [kind, setKind] = useState<'tags' | 'lead-sources'>('tags');
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<Classification | 'new' | null>(null);
  const resource = useResource<Classification[]>(`${kind}?status=all`, revision);
  const label = kind === 'tags' ? 'tag' : 'lead source';
  return (
    <Modal
      title="Manage client labels"
      subtitle="Keep your directory organized and track where clients come from."
      onClose={onClose}
    >
      <div className="label-manager-toolbar">
        <div className="segmented">
          <button
            className={kind === 'tags' ? 'selected' : ''}
            aria-pressed={kind === 'tags'}
            onClick={() => setKind('tags')}
          >
            Tags
          </button>
          <button
            className={kind === 'lead-sources' ? 'selected' : ''}
            aria-pressed={kind === 'lead-sources'}
            onClick={() => setKind('lead-sources')}
          >
            Lead sources
          </button>
        </div>
        <Button variant="secondary" onClick={() => setEditing('new')}>
          <Plus size={14} />
          Add {label}
        </Button>
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : resource.data?.length ? (
        <div className="classification-list">
          {resource.data.map((item) => (
            <div key={item.id}>
              <span className="square-icon">
                <Tags size={15} />
              </span>
              <strong>{item.name}</strong>
              <Badge status={item.active ? 'ACTIVE' : 'INACTIVE'} />
              <button className="icon-button" aria-label={`Edit ${item.name}`} onClick={() => setEditing(item)}>
                <Pencil size={15} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          title={`No ${kind === 'tags' ? 'tags' : 'lead sources'} yet`}
          text={`Create a ${label} to organize your client directory.`}
        />
      )}
      <p className="confirm-copy">
        Inactive labels remain on existing clients. They cannot be assigned to new clients until reactivated.
      </p>
      {editing && (
        <Modal title={`${editing === 'new' ? 'Add' : 'Edit'} ${label}`} onClose={() => setEditing(null)}>
          <Form
            onCancel={() => setEditing(null)}
            submitLabel={editing === 'new' ? `Add ${label}` : 'Save label'}
            onSubmit={async (data) => {
              await save(
                editing === 'new' ? kind : `${kind}/${editing.id}`,
                { name: value(data, 'name'), ...(editing === 'new' ? {} : { active: data.get('active') === 'on' }) },
                editing === 'new' ? 'POST' : 'PATCH',
              );
              setEditing(null);
              setRevision((current) => current + 1);
              notify(`${kind === 'tags' ? 'Tag' : 'Lead source'} saved.`);
            }}
          >
            <Field label="Name" required>
              <input name="name" required maxLength={100} defaultValue={editing === 'new' ? '' : editing.name} />
            </Field>
            {editing !== 'new' && (
              <label className="inline-checkbox">
                <input name="active" type="checkbox" defaultChecked={editing.active} />
                Active label
              </label>
            )}
          </Form>
        </Modal>
      )}
    </Modal>
  );
}
