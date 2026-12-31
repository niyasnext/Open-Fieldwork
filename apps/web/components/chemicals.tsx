'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Download, FlaskConical, Mail, Pencil, Plus, Trash2 } from 'lucide-react';
import { calendarDate, companyDateKey, date, reachServer, save, type Client, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { can } from '@/lib/permissions';
import {
  chemicalsLine,
  choosableChemicals,
  mixtureRows,
  suggestedPest,
  timeRange,
  treatmentBody,
  treatmentTextFields,
  type Chemical,
  type ChemicalRow,
  type ChemicalTracking,
  type TankMixture,
  type Treatment,
  type TreatmentSort,
} from '@/lib/chemicals';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle } from './ui';
import { EmailMessageEditor, emptyMessageState, type MessageState } from './email-templates';
import { changedMessage, messageProblem } from '@/lib/email-templates';
import type { PageProps } from './workspace';
import { mailNotDelivered, mailOnly, mailQueued } from '@/lib/mail-delivery';

export type TreatmentList = { enabled: boolean; total: number; items: Treatment[] };
const sortLabels: [TreatmentSort, string][] = [
  ['date', 'Date'],
  ['client', 'Client'],
  ['applicator', 'Applicator'],
];
const appliedLabel = (treatment: Treatment) =>
  [
    calendarDate(treatment.appliedOn, { month: 'short', day: 'numeric', year: 'numeric' }),
    timeRange(treatment.startTime, treatment.endTime),
  ]
    .filter(Boolean)
    .join(' · ');

/** Every chemical treatment, sorted by date, client or applicator, with a CSV download. */
export function ChemicalsPage({ refresh, notify, user }: PageProps) {
  const [sort, setSort] = useState<TreatmentSort>('date');
  const [changed, setChanged] = useState(0);
  const [recording, setRecording] = useState(false);
  const [open, setOpen] = useState<Treatment | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const list = useResource<TreatmentList>(`chemical-treatments?sort=${sort}`, refresh + changed);
  const tracking = useResource<ChemicalTracking>('chemical-tracking', refresh + changed);
  const canEdit = can(user, { area: 'clients', level: 'EDIT' });
  const saved = (message: string) => {
    setRecording(false);
    setOpen(null);
    setChanged((value) => value + 1);
    notify(message);
  };
  async function download() {
    setDownloadError('');
    try {
      const response = await reachServer(`/api/v1/chemical-treatments/export?sort=${sort}`, {
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error('The treatments could not be downloaded.');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = 'chemical-treatments.csv';
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : 'The treatments could not be downloaded.');
    }
  }
  if (list.loading && !list.data) return <Loading />;
  if (list.error || !list.data)
    return <ErrorMessage message={list.error || 'Chemical treatments could not be loaded.'} retry={list.reload} />;
  const data = list.data;
  return (
    <>
      {!data.enabled && (
        <div className="info-note">
          <FlaskConical size={18} />
          <span>
            Chemical tracking is off, so no new treatments can be recorded. Existing records stay available.
            {user.role === 'ADMIN' && (
              <>
                {' '}
                <Link href="/settings/chemicals">Turn it on in Settings</Link>.
              </>
            )}
          </span>
        </div>
      )}
      <section className="card table-card chemical-list">
        <div className="table-toolbar">
          <h2>
            {data.total} chemical {data.total === 1 ? 'treatment' : 'treatments'}
          </h2>
          <div className="action-group">
            <div className="segmented" role="group" aria-label="Sort treatments by">
              {sortLabels.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={sort === value ? 'selected' : ''}
                  aria-pressed={sort === value}
                  onClick={() => setSort(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button variant="secondary" onClick={download} disabled={!data.total}>
              <Download size={15} />
              Download CSV
            </Button>
            {canEdit && data.enabled && (
              <Button onClick={() => setRecording(true)}>
                <Plus size={15} />
                Record treatment
              </Button>
            )}
          </div>
        </div>
        {downloadError && <ErrorMessage message={downloadError} />}
        {data.items.length ? (
          <TreatmentTable items={data.items} onOpen={setOpen} showClient />
        ) : (
          <Empty
            title="No chemical treatments yet"
            text={
              data.enabled
                ? 'Record a treatment from here or from a client to keep the application, applicator and weather on file.'
                : 'Treatments appear here once chemical tracking is on and one is recorded.'
            }
          />
        )}
      </section>
      <div className="info-note">
        <FlaskConical size={18} />
        <span>
          Many places require pesticide and chemical applications to be kept on record for several years. Removed
          treatments stay on file. Check the rules that apply to your business.
        </span>
      </div>
      {recording && tracking.data && (
        <TreatmentDialog
          tracking={tracking.data}
          onClose={() => setRecording(false)}
          onSaved={() => saved('Chemical treatment recorded')}
        />
      )}
      {open && tracking.data && (
        <TreatmentDetail
          treatment={open}
          tracking={tracking.data}
          canEdit={canEdit}
          canEmail={can(user, { switch: 'clientCommunications' })}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      )}
    </>
  );
}

/** The client's treatments on the client page, with Record treatment while tracking is on. */
export function ClientChemicalTreatments({ client, user, refresh }: { client: Client; user: User; refresh: number }) {
  const [changed, setChanged] = useState(0);
  const [recording, setRecording] = useState(false);
  const [open, setOpen] = useState<Treatment | null>(null);
  const list = useResource<TreatmentList>(`chemical-treatments?clientId=${client.id}`, refresh + changed);
  const enabled = !!user.company?.chemicalTrackingEnabled;
  const tracking = useResource<ChemicalTracking>(
    enabled || list.data?.items.length ? 'chemical-tracking' : null,
    refresh + changed,
  );
  const canEdit = can(user, { area: 'clients', level: 'EDIT' });
  if (!list.data || (!list.data.enabled && !list.data.items.length)) return null;
  const saved = () => {
    setRecording(false);
    setOpen(null);
    setChanged((value) => value + 1);
  };
  return (
    <section className="card">
      <SectionTitle
        title="Chemical treatments"
        description="Applications recorded for this client."
        action={
          canEdit &&
          list.data.enabled && (
            <Button variant="secondary" onClick={() => setRecording(true)}>
              <Plus size={15} />
              Record treatment
            </Button>
          )
        }
      />
      {list.data.items.length ? (
        <ul className="treatment-list">
          {list.data.items.map((treatment) => (
            <li key={treatment.id}>
              <button type="button" className="text-link" onClick={() => setOpen(treatment)} aria-haspopup="dialog">
                {appliedLabel(treatment)}
              </button>
              <span>
                {chemicalsLine(treatment.items)}
                {treatment.targetedPest ? ` · for ${treatment.targetedPest}` : ''}
              </span>
              <small className="muted">
                {[
                  treatment.property?.name,
                  treatment.job ? `Job #${treatment.job.number}` : null,
                  treatment.applicator?.name ?? 'Applicator set later',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No treatments recorded for this client yet.</p>
      )}
      {recording && tracking.data && (
        <TreatmentDialog tracking={tracking.data} client={client} onClose={() => setRecording(false)} onSaved={saved} />
      )}
      {open && tracking.data && (
        <TreatmentDetail
          treatment={open}
          tracking={tracking.data}
          canEdit={canEdit}
          canEmail={can(user, { switch: 'clientCommunications' })}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      )}
    </section>
  );
}

/**
 * The treatments recorded at this address, newest first; each opens its record. Recording one stays on the client
 * page, where the client is known.
 */
export function PropertyChemicalTreatments({
  list,
  user,
  onChanged,
}: {
  list: { data: TreatmentList | null; loading: boolean; error: string; reload: () => void | Promise<void> };
  user: User;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState<Treatment | null>(null);
  const tracking = useResource<ChemicalTracking>(list.data?.items.length ? 'chemical-tracking' : null);
  const canEdit = can(user, { area: 'clients', level: 'EDIT' });
  if (list.loading && !list.data) return <Loading />;
  if (list.error || !list.data)
    return <ErrorMessage message={list.error || 'Treatments could not load.'} retry={list.reload} />;
  const saved = () => {
    setOpen(null);
    onChanged();
  };
  return (
    <>
      {list.data.items.length ? (
        <ul className="treatment-list property-treatments">
          {list.data.items.map((treatment) => (
            <li key={treatment.id}>
              <button type="button" className="text-link" onClick={() => setOpen(treatment)} aria-haspopup="dialog">
                {appliedLabel(treatment)}
              </button>
              <span>
                {chemicalsLine(treatment.items)}
                {treatment.targetedPest ? ` · for ${treatment.targetedPest}` : ''}
              </span>
              <small className="muted">
                {[
                  treatment.job ? `Job #${treatment.job.number}` : null,
                  treatment.applicator?.name ?? 'Applicator set later',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </li>
          ))}
        </ul>
      ) : (
        <Empty
          title="No treatments at this property"
          text="Chemical treatments recorded for this address will appear here."
        />
      )}
      {open && tracking.data && (
        <TreatmentDetail
          treatment={open}
          tracking={tracking.data}
          canEdit={canEdit}
          canEmail={can(user, { switch: 'clientCommunications' })}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      )}
    </>
  );
}

function TreatmentTable({
  items,
  onOpen,
  showClient,
}: {
  items: Treatment[];
  onOpen: (treatment: Treatment) => void;
  showClient?: boolean;
}) {
  // The page table; the client card uses a compact list instead.
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Date</th>
            {showClient && <th scope="col">Client</th>}
            <th scope="col">Service address</th>
            <th scope="col">Job</th>
            <th scope="col">Applicator</th>
            <th scope="col">Chemicals</th>
            <th scope="col">Targeted pest</th>
          </tr>
        </thead>
        <tbody>
          {items.map((treatment) => (
            <tr key={treatment.id}>
              <td>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => onOpen(treatment)}
                  aria-haspopup="dialog"
                  aria-label={`Open the treatment of ${appliedLabel(treatment)}`}
                >
                  {calendarDate(treatment.appliedOn, { month: 'short', day: 'numeric', year: 'numeric' })}
                </button>
                {(treatment.startTime || treatment.endTime) && (
                  <small className="muted cell-detail">{timeRange(treatment.startTime, treatment.endTime)}</small>
                )}
              </td>
              {showClient && (
                <td className="wrap-cell">
                  <Link className="text-link" href={`/clients/${treatment.client.id}`}>
                    {treatment.client.name}
                  </Link>
                </td>
              )}
              <td className="wrap-cell">
                {treatment.property ? (
                  <>
                    {treatment.property.name}
                    <small className="muted cell-detail">{treatment.property.address}</small>
                  </>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td>
                {treatment.job ? (
                  <Link className="text-link" href={`/jobs/${treatment.job.id}`}>
                    #{treatment.job.number}
                  </Link>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td className="wrap-cell">{treatment.applicator?.name ?? <span className="muted">Set later</span>}</td>
              <td className="chemical-cell">{chemicalsLine(treatment.items)}</td>
              <td className="wrap-cell">{treatment.targetedPest ?? <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TreatmentDetail({
  treatment,
  tracking,
  canEdit,
  canEmail,
  onClose,
  onSaved,
}: {
  treatment: Treatment;
  tracking: ChemicalTracking;
  canEdit: boolean;
  canEmail: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [mode, setMode] = useState<'view' | 'edit' | 'remove' | 'email'>('view');
  const [sent, setSent] = useState('');
  if (mode === 'edit')
    return (
      <TreatmentDialog
        tracking={tracking}
        treatment={treatment}
        onClose={() => setMode('view')}
        onSaved={() => onSaved('Chemical treatment updated')}
      />
    );
  const rows: [string, string | null][] = [
    ['Client', treatment.client.name],
    ['Service address', treatment.property ? `${treatment.property.name}, ${treatment.property.address}` : null],
    ['Job', treatment.job ? `#${treatment.job.number} ${treatment.job.title}` : null],
    ['Applied', appliedLabel(treatment)],
    [
      'Applicator',
      treatment.applicator
        ? `${treatment.applicator.name}${treatment.applicatorLicenseNo ? ` · license ${treatment.applicatorLicenseNo}` : ''}`
        : 'Set later',
    ],
    ['Company license', treatment.companyLicenseNo],
    ...treatmentTextFields.map(([key, label]) => [label, treatment[key]] as [string, string | null]),
    ['Recorded by', `${treatment.recordedBy} · ${date(treatment.createdAt)}`],
  ];
  return (
    <Modal
      title="Chemical treatment"
      subtitle="License numbers and chemical names are kept as they were recorded."
      onClose={onClose}
      wide
    >
      {mode === 'remove' ? (
        <Form
          submitLabel="Remove treatment"
          onCancel={() => setMode('view')}
          onSubmit={async () => {
            await save(`chemical-treatments/${treatment.id}`, {}, 'DELETE');
            onSaved('Chemical treatment removed');
          }}
        >
          <p className="confirm-copy">
            Remove the treatment of {appliedLabel(treatment)} for {treatment.client.name}? It leaves the list and the
            download, but stays on file with who removed it. This cannot be undone.
          </p>
        </Form>
      ) : mode === 'email' ? (
        <EmailTreatmentForm
          treatment={treatment}
          onCancel={() => setMode('view')}
          onSent={(message) => {
            setSent(message);
            setMode('view');
          }}
        />
      ) : (
        <>
          {sent && (
            <p className="treatment-sent" role="status">
              {sent}
            </p>
          )}
          <h3 className="treatment-heading">Chemicals</h3>
          <ul className="treatment-chemicals">
            {treatment.items.map((item) => (
              <li key={item.id ?? item.name}>
                <strong>{item.name}</strong>
                {item.registrationNo && <span> · registration {item.registrationNo}</span>}
                {item.concentration && <span> · {item.concentration}</span>}
              </li>
            ))}
          </ul>
          <dl className="treatment-facts">
            {rows
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
          {(canEdit || canEmail) && (
            <footer className="form-footer">
              {canEdit && (
                <Button variant="danger" onClick={() => setMode('remove')}>
                  <Trash2 size={15} />
                  Remove
                </Button>
              )}
              {canEmail && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSent('');
                    setMode('email');
                  }}
                >
                  <Mail size={15} />
                  Email record
                </Button>
              )}
              {canEdit && (
                <Button variant="secondary" onClick={() => setMode('edit')}>
                  <Pencil size={15} />
                  Edit
                </Button>
              )}
            </footer>
          )}
        </>
      )}
    </Modal>
  );
}

/**
 * The record emailed to the client's address (or another), opening with the company's template, which can be changed
 * for this email. Where it goes follows the mail mode.
 */
function EmailTreatmentForm({
  treatment,
  onCancel,
  onSent,
}: {
  treatment: Treatment;
  onCancel: () => void;
  onSent: (message: string) => void;
}) {
  const [recipient, setRecipient] = useState(treatment.client.email ?? '');
  const [message, setMessage] = useState<MessageState>(emptyMessageState);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const address = recipient.trim(),
    ready = !!message.filled && !messageProblem(message.edited) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
  async function send() {
    setBusy(true);
    setError('');
    const changed = changedMessage(message.filled, message.edited);
    try {
      await save(`chemical-treatments/${treatment.id}/email`, {
        recipient: address,
        ...(changed ? { message: changed } : {}),
      });
      onSent(`The treatment record was queued for ${address}${mailOnly()}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The record could not be sent.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="confirm-copy">{`The record is ${mailQueued()}.${mailNotDelivered('client')}`}</p>
      <Field label="Recipient email" required>
        <input
          type="email"
          value={recipient}
          maxLength={254}
          disabled={busy}
          onChange={(event) => setRecipient(event.target.value)}
        />
      </Field>
      <EmailMessageEditor
        kind="CHEMICAL_TREATMENT"
        documentId={treatment.id}
        value={message}
        onChange={setMessage}
        disabled={busy}
      />
      <p className="muted treatment-email-note">
        The date, address, applicator, chemicals, application details and weather follow your message.
      </p>
      {error && <ErrorMessage message={error} />}
      <footer className="form-footer">
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button busy={busy} disabled={!ready} onClick={() => void send()}>
          <Mail size={15} />
          Send record
        </Button>
      </footer>
    </>
  );
}

/** "New Chemical Treatment": where, which job, who and when, what was applied and how, and the weather. */
function TreatmentDialog({
  tracking,
  client: fixedClient,
  treatment,
  onClose,
  onSaved,
}: {
  tracking: ChemicalTracking;
  client?: Client;
  treatment?: Treatment;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [clientId, setClientId] = useState(treatment?.clientId ?? fixedClient?.id ?? '');
  const clients = useResource<Client[]>(treatment || fixedClient ? null : 'clients?status=all&limit=500');
  const detail = useResource<Client>(clientId ? `clients/${clientId}` : null);
  const kept = treatment?.items.map((item) => item.chemicalId) ?? [];
  const chemicals = choosableChemicals(tracking.chemicals, kept);
  const [rows, setRows] = useState<ChemicalRow[]>(
    treatment
      ? treatment.items.map((item) => ({ chemicalId: item.chemicalId ?? '', concentration: item.concentration ?? '' }))
      : [{ chemicalId: '', concentration: '' }],
  );
  const [pest, setPest] = useState(treatment?.targetedPest ?? '');
  const [pestTouched, setPestTouched] = useState(!!treatment);
  const applicators = tracking.applicators.filter((person) => person.active || person.id === treatment?.applicatorId);
  const mixtures = tracking.mixtures.filter((mixture) => mixture.active && mixture.items.some((item) => item.active));
  const setRow = (index: number, change: Partial<ChemicalRow>) => {
    const next = rows.map((row, at) => (at === index ? { ...row, ...change } : row));
    setRows(next);
    if (!pestTouched) setPest(suggestedPest(next, tracking.chemicals));
  };
  const fillFromMixture = (mixture: TankMixture | undefined) => {
    if (!mixture) return;
    const next = mixtureRows(mixture);
    setRows(next);
    if (!pestTouched) setPest(suggestedPest(next, tracking.chemicals));
  };
  const properties = detail.data?.properties ?? [];
  const jobs =
    (detail.data as (Client & { jobs?: { id: string; number: number; title: string }[] }) | null)?.jobs ?? [];
  return (
    <Modal
      title={treatment ? 'Edit chemical treatment' : 'Record chemical treatment'}
      subtitle={`Chemical treatment for ${treatment?.client.name ?? fixedClient?.name ?? 'a client'}`}
      onClose={onClose}
      wide
    >
      <Form
        submitLabel={treatment ? 'Save treatment' : 'Record treatment'}
        onCancel={onClose}
        onSubmit={async (form) => {
          const values = Object.fromEntries([...form.entries()].map(([name, value]) => [name, String(value)]));
          if (!clientId) throw new Error('Choose the client.');
          const body = treatmentBody({ ...values, targetedPest: pest }, rows);
          if (!body.items.length) throw new Error('Add at least one chemical.');
          if (treatment) await save(`chemical-treatments/${treatment.id}`, body, 'PATCH');
          else await save('chemical-treatments', { clientId, ...body });
          onSaved();
        }}
      >
        {!treatment && !fixedClient && (
          <Field label="Client" required>
            {clients.loading ? (
              <Loading />
            ) : (
              <select value={clientId} onChange={(event) => setClientId(event.target.value)} required>
                <option value="">Select a client</option>
                {(clients.data ?? []).map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {clientId &&
          (detail.loading && !detail.data ? (
            <Loading />
          ) : detail.error ? (
            <ErrorMessage message={detail.error} retry={detail.reload} />
          ) : (
            <>
              <div className="chemical-form-grid">
                <Field label="Service address" required={properties.length > 0}>
                  {properties.length ? (
                    <select
                      name="propertyId"
                      defaultValue={treatment?.propertyId ?? (properties.length === 1 ? properties[0].id : '')}
                      required
                    >
                      <option value="">Select an address</option>
                      {properties.map((property) => (
                        <option key={property.id} value={property.id}>
                          {property.name ? `${property.name} · ` : ''}
                          {property.address}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="muted field-note">This client has no service address.</span>
                  )}
                </Field>
                <Field label="Job">
                  <select name="jobId" defaultValue={treatment?.jobId ?? ''}>
                    <option value="">Don’t attach to a job</option>
                    {jobs.map((job) => (
                      <option key={job.id} value={job.id}>
                        #{job.number} {job.title}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Applicator">
                  <select name="applicatorId" defaultValue={treatment?.applicatorId ?? ''}>
                    <option value="">Set later</option>
                    {applicators.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                        {person.licenseNo ? ` · ${person.licenseNo}` : ''}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Date" required>
                  <input
                    type="date"
                    name="appliedOn"
                    required
                    defaultValue={treatment?.appliedOn ?? companyDateKey(new Date())}
                  />
                </Field>
                <Field label="Start time">
                  <input type="time" name="startTime" defaultValue={treatment?.startTime ?? ''} />
                </Field>
                <Field label="End time">
                  <input type="time" name="endTime" defaultValue={treatment?.endTime ?? ''} />
                </Field>
              </div>
              <fieldset className="chemical-rows">
                <legend>Chemical information</legend>
                {mixtures.length > 0 && (
                  <Field label="Fill from a tank mixture">
                    <select
                      value=""
                      onChange={(event) =>
                        fillFromMixture(mixtures.find((mixture) => mixture.id === event.target.value))
                      }
                    >
                      <option value="">Choose a mixture</option>
                      {mixtures.map((mixture) => (
                        <option key={mixture.id} value={mixture.id}>
                          {mixture.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {rows.map((row, index) => (
                  <div className="chemical-row" key={index}>
                    <Field label={`Chemical ${index + 1}`} required={index === 0}>
                      <select
                        value={row.chemicalId}
                        onChange={(event) => setRow(index, { chemicalId: event.target.value })}
                        required={index === 0}
                      >
                        <option value="">Select a chemical</option>
                        {chemicals.map((chemical: Chemical) => (
                          <option key={chemical.id} value={chemical.id}>
                            {chemical.name}
                            {chemical.registrationNo ? ` (${chemical.registrationNo})` : ''}
                            {chemical.active ? '' : ' · inactive'}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Concentration">
                      <input
                        value={row.concentration}
                        maxLength={60}
                        onChange={(event) => setRow(index, { concentration: event.target.value })}
                        placeholder="e.g. 2%"
                      />
                    </Field>
                    {rows.length > 1 && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Delete chemical ${index + 1}`}
                        onClick={() => setRows(rows.filter((_, at) => at !== index))}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                ))}
                {rows.length < 20 && (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => setRows([...rows, { chemicalId: '', concentration: '' }])}
                  >
                    <Plus size={14} />
                    Add a chemical
                  </button>
                )}
                {!chemicals.length && (
                  <p className="muted">
                    Your chemicals list is empty. An administrator can add chemicals in Settings → Chemical tracking.
                  </p>
                )}
              </fieldset>
              <h3 className="treatment-heading">Application details</h3>
              <div className="chemical-form-grid">
                <Field label="Targeted pest">
                  <input
                    name="targetedPest"
                    value={pest}
                    maxLength={120}
                    onChange={(event) => {
                      setPest(event.target.value);
                      setPestTouched(true);
                    }}
                  />
                </Field>
                {treatmentTextFields.slice(1, 5).map(([key, label, max]) => (
                  <Field key={key} label={label}>
                    <input name={key} maxLength={max} defaultValue={treatment?.[key] ?? ''} />
                  </Field>
                ))}
              </div>
              <h3 className="treatment-heading">Weather conditions</h3>
              <div className="chemical-form-grid">
                {treatmentTextFields.slice(5, 8).map(([key, label, max]) => (
                  <Field key={key} label={label}>
                    <input name={key} maxLength={max} defaultValue={treatment?.[key] ?? ''} />
                  </Field>
                ))}
              </div>
              <h3 className="treatment-heading">Other information</h3>
              {treatmentTextFields.slice(8).map(([key, label, max]) => (
                <Field key={key} label={label}>
                  <textarea name={key} rows={3} maxLength={max} defaultValue={treatment?.[key] ?? ''} />
                </Field>
              ))}
            </>
          ))}
      </Form>
    </Modal>
  );
}

/** Chemical settings (administrators): the switch, license numbers, the chemicals list and tank mixtures. */
export function ChemicalSettings({ notify }: { notify: (message: string) => void }) {
  const [changed, setChanged] = useState(0);
  const [editing, setEditing] = useState<
    'licenses' | { chemical: Chemical | null } | { mixture: TankMixture | null } | null
  >(null);
  const resource = useResource<ChemicalTracking>('chemical-tracking', changed);
  const done = (message: string) => {
    setEditing(null);
    setChanged((value) => value + 1);
    notify(message);
  };
  if (resource.loading && !resource.data)
    return (
      <section className="card">
        <Loading />
      </section>
    );
  if (resource.error || !resource.data)
    return (
      <section className="card">
        <ErrorMessage
          message={resource.error || 'Chemical tracking settings could not be loaded.'}
          retry={resource.reload}
        />
      </section>
    );
  const data = resource.data;
  // The navigation shows Chemicals from the session, so the page reloads; the notice survives the reload.
  const toggle = async (enabled: boolean) => {
    try {
      await save('chemical-tracking', { enabled }, 'PUT');
      done(enabled ? 'Chemical tracking is on' : 'Chemical tracking is off');
      window.location.reload();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Chemical tracking could not be changed.');
    }
  };
  const removeChemical = async (chemical: Chemical) => {
    try {
      await save(`chemicals/${chemical.id}`, {}, 'DELETE');
      done(`${chemical.name} deleted`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The chemical could not be deleted.');
    }
  };
  return (
    <section className="card chemical-settings">
      <SectionTitle
        title="Chemical tracking"
        description="Record chemical and pesticide treatments for clients. Check the rules that apply to your business."
        action={
          <label className="switch-row">
            <input
              type="checkbox"
              aria-label="Chemical tracking on"
              checked={data.enabled}
              onChange={(event) => void toggle(event.target.checked)}
            />
            <span>{data.enabled ? 'On' : 'Off'}</span>
          </label>
        }
      />
      <div className="settings-subsection">
        <div className="subsection-head">
          <h3>Licensing</h3>
          <Button variant="secondary" onClick={() => setEditing('licenses')}>
            <Pencil size={14} />
            Edit licenses
          </Button>
        </div>
        <p className="muted">
          Company license: {data.companyLicenseNo ?? 'not set'} ·{' '}
          {data.applicators.filter((person) => person.active && person.licenseNo).length} of{' '}
          {data.applicators.filter((person) => person.active).length} team members have an applicator license.
        </p>
      </div>
      <div className="settings-subsection">
        <div className="subsection-head">
          <h3>Chemicals list</h3>
          <Button variant="secondary" onClick={() => setEditing({ chemical: null })}>
            <Plus size={14} />
            New chemical
          </Button>
        </div>
        {data.chemicals.length ? (
          <ul className="settings-list">
            {data.chemicals.map((chemical) => (
              <li key={chemical.id}>
                <div>
                  <strong>{chemical.name}</strong>
                  {!chemical.active && <span className="muted"> · inactive</span>}
                  <small className="muted">
                    {[
                      chemical.registrationNo && `Registration ${chemical.registrationNo}`,
                      chemical.defaultPest && `Targets ${chemical.defaultPest}`,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'No registration number or default pest'}
                  </small>
                </div>
                <div className="action-group">
                  <Button variant="ghost" onClick={() => setEditing({ chemical })}>
                    <Pencil size={14} />
                    Edit
                  </Button>
                  {!chemical.inUse && (
                    <Button
                      variant="ghost"
                      onClick={() => removeChemical(chemical)}
                      aria-label={`Delete ${chemical.name}`}
                    >
                      <Trash2 size={14} />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No chemicals yet. Add the chemicals you apply, with their registration numbers.</p>
        )}
      </div>
      <div className="settings-subsection">
        <div className="subsection-head">
          <h3>Tank mixtures</h3>
          <Button
            variant="secondary"
            onClick={() => setEditing({ mixture: null })}
            disabled={!data.chemicals.some((chemical) => chemical.active)}
          >
            <Plus size={14} />
            New mixture
          </Button>
        </div>
        {data.mixtures.length ? (
          <ul className="settings-list">
            {data.mixtures.map((mixture) => (
              <li key={mixture.id}>
                <div>
                  <strong>{mixture.name}</strong>
                  {!mixture.active && <span className="muted"> · inactive</span>}
                  <small className="muted">{chemicalsLine(mixture.items)}</small>
                </div>
                <Button variant="ghost" onClick={() => setEditing({ mixture })}>
                  <Pencil size={14} />
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">A tank mixture fills a treatment&apos;s chemicals in one step.</p>
        )}
      </div>
      {editing === 'licenses' && (
        <LicensesDialog data={data} onClose={() => setEditing(null)} onSaved={() => done('Licenses saved')} />
      )}
      {editing && typeof editing === 'object' && 'chemical' in editing && (
        <ChemicalDialog chemical={editing.chemical} onClose={() => setEditing(null)} onSaved={done} />
      )}
      {editing && typeof editing === 'object' && 'mixture' in editing && (
        <MixtureDialog
          mixture={editing.mixture}
          chemicals={data.chemicals}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      )}
    </section>
  );
}

function LicensesDialog({
  data,
  onClose,
  onSaved,
}: {
  data: ChemicalTracking;
  onClose: () => void;
  onSaved: () => void;
}) {
  const people = data.applicators.filter((person) => person.active);
  return (
    <Modal
      title="Licensing information"
      subtitle="Treatments keep the license numbers in effect when they were recorded."
      onClose={onClose}
    >
      <Form
        submitLabel="Save licenses"
        onCancel={onClose}
        onSubmit={async (form) => {
          await save(
            'chemical-tracking',
            {
              companyLicenseNo: String(form.get('company') ?? ''),
              applicators: people.map((person) => ({
                userId: person.id,
                licenseNo: String(form.get(`user-${person.id}`) ?? ''),
              })),
            },
            'PUT',
          );
          onSaved();
        }}
      >
        <Field label="Company license number">
          <input name="company" maxLength={60} defaultValue={data.companyLicenseNo ?? ''} />
        </Field>
        <h3 className="treatment-heading">Applicator license numbers</h3>
        {people.map((person) => (
          <Field key={person.id} label={person.name}>
            <input name={`user-${person.id}`} maxLength={60} defaultValue={person.licenseNo ?? ''} />
          </Field>
        ))}
      </Form>
    </Modal>
  );
}

function ChemicalDialog({
  chemical,
  onClose,
  onSaved,
}: {
  chemical: Chemical | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  return (
    <Modal
      title={chemical ? 'Edit chemical' : 'New chemical'}
      subtitle="Renaming a chemical does not change treatments already recorded."
      onClose={onClose}
    >
      <Form
        submitLabel={chemical ? 'Save chemical' : 'Add chemical'}
        onCancel={onClose}
        onSubmit={async (form) => {
          const body = {
            name: String(form.get('name') ?? '').trim(),
            registrationNo: String(form.get('registrationNo') ?? ''),
            defaultPest: String(form.get('defaultPest') ?? ''),
          };
          if (chemical)
            await save(`chemicals/${chemical.id}`, { ...body, active: form.get('active') === 'on' }, 'PATCH');
          else await save('chemicals', body);
          onSaved(chemical ? 'Chemical saved' : 'Chemical added');
        }}
      >
        <Field label="Chemical name" required>
          <input name="name" required maxLength={120} defaultValue={chemical?.name ?? ''} />
        </Field>
        <Field label="Registration number">
          <input name="registrationNo" maxLength={60} defaultValue={chemical?.registrationNo ?? ''} />
        </Field>
        <Field label="Targeted pest" hint="Suggested on new treatments that use this chemical.">
          <input name="defaultPest" maxLength={120} defaultValue={chemical?.defaultPest ?? ''} />
        </Field>
        {chemical && (
          <label className="check-row">
            <input type="checkbox" name="active" defaultChecked={chemical.active} />
            Active (inactive chemicals cannot be chosen for new treatments)
          </label>
        )}
      </Form>
    </Modal>
  );
}

function MixtureDialog({
  mixture,
  chemicals,
  onClose,
  onSaved,
}: {
  mixture: TankMixture | null;
  chemicals: Chemical[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [rows, setRows] = useState<ChemicalRow[]>(
    mixture
      ? mixture.items.map((item) => ({ chemicalId: item.chemicalId, concentration: item.concentration ?? '' }))
      : [{ chemicalId: '', concentration: '' }],
  );
  const [removing, setRemoving] = useState(false);
  const options = choosableChemicals(
    chemicals,
    mixture?.items.map((item) => item.chemicalId),
  );
  if (removing && mixture)
    return (
      <Modal title="Delete tank mixture" onClose={onClose}>
        <Form
          submitLabel="Delete mixture"
          onCancel={() => setRemoving(false)}
          onSubmit={async () => {
            await save(`tank-mixtures/${mixture.id}`, {}, 'DELETE');
            onSaved('Tank mixture deleted');
          }}
        >
          <p className="confirm-copy">Delete {mixture.name}? Treatments already recorded keep their chemicals.</p>
        </Form>
      </Modal>
    );
  return (
    <Modal
      title={mixture ? 'Edit tank mixture' : 'New tank mixture'}
      subtitle="Choosing the mixture on a treatment fills these chemicals and concentrations."
      onClose={onClose}
    >
      <Form
        submitLabel={mixture ? 'Save mixture' : 'Add mixture'}
        onCancel={onClose}
        onSubmit={async (form) => {
          const items = rows
            .filter((row) => row.chemicalId)
            .map((row) => ({ chemicalId: row.chemicalId, concentration: row.concentration }));
          if (!items.length) throw new Error('Add at least one chemical.');
          const body = { name: String(form.get('name') ?? '').trim(), items };
          if (mixture)
            await save(`tank-mixtures/${mixture.id}`, { ...body, active: form.get('active') === 'on' }, 'PATCH');
          else await save('tank-mixtures', body);
          onSaved(mixture ? 'Tank mixture saved' : 'Tank mixture added');
        }}
      >
        <Field label="Mixture name" required>
          <input name="name" required maxLength={120} defaultValue={mixture?.name ?? ''} />
        </Field>
        {rows.map((row, index) => (
          <div className="chemical-row" key={index}>
            <Field label={`Chemical ${index + 1}`} required={index === 0}>
              <select
                value={row.chemicalId}
                onChange={(event) =>
                  setRows(rows.map((item, at) => (at === index ? { ...item, chemicalId: event.target.value } : item)))
                }
                required={index === 0}
              >
                <option value="">Select a chemical</option>
                {options.map((chemical) => (
                  <option key={chemical.id} value={chemical.id}>
                    {chemical.name}
                    {chemical.active ? '' : ' · inactive'}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Concentration">
              <input
                value={row.concentration}
                maxLength={60}
                onChange={(event) =>
                  setRows(
                    rows.map((item, at) => (at === index ? { ...item, concentration: event.target.value } : item)),
                  )
                }
                placeholder="e.g. 2%"
              />
            </Field>
            {rows.length > 1 && (
              <button
                type="button"
                className="icon-button"
                aria-label={`Delete chemical ${index + 1}`}
                onClick={() => setRows(rows.filter((_, at) => at !== index))}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        ))}
        {rows.length < 20 && (
          <button
            type="button"
            className="text-link"
            onClick={() => setRows([...rows, { chemicalId: '', concentration: '' }])}
          >
            <Plus size={14} />
            Add a chemical
          </button>
        )}
        {mixture && (
          <label className="check-row">
            <input type="checkbox" name="active" defaultChecked={mixture.active} />
            Active
          </label>
        )}
        {mixture && (
          <button type="button" className="goal-remove" onClick={() => setRemoving(true)}>
            Delete this mixture
          </button>
        )}
      </Form>
    </Modal>
  );
}
