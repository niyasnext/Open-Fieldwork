'use client';

import { LegalLinks } from './legal/legal-text';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, ExternalLink, Image as ImageIcon, Leaf, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, ApiError, save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  acceptedImages,
  allKeys,
  answerText,
  bySection,
  contactProblems,
  emptyContact,
  formLink,
  formPages,
  IMAGE_LIMITS,
  isChoice,
  missing,
  questionIds,
  moved,
  newKey,
  newQuestion,
  questionTypes,
  refusedStep,
  submissionAnswers,
  type Answer,
  type AreaValue,
  type Contact,
  type ImageValue,
  type PublicForm,
  type Question,
  type QuestionType,
  type RequestForm,
  type Section,
  type Value,
} from '@/lib/request-forms';
import { pickedTotals, type BookingChoice, type ServicePick } from '@/lib/booking';
import { trackingFromSearch } from '@/lib/link-tracking';
import { readableOn } from '@/lib/branding';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle } from './ui';
import {
  BookingAvailabilitySettings,
  BookingOptions,
  BookingPicker,
  bookingSummary,
  ServicePicker,
} from './online-booking';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

type FormList = { forms: RequestForm[]; starter: Section[] };
type Draft = Omit<RequestForm, 'id' | 'slug' | 'requestCount'>;
const origin = () => (typeof window === 'undefined' ? '' : window.location.origin);

/** Settings → Requests and bookings: the company's online request forms. */
export function RequestFormSettings({ notify, refresh = 0 }: { notify: (message: string) => void; refresh?: number }) {
  const [changed, setChanged] = useState(0);
  const [editing, setEditing] = useState<RequestForm | 'new' | null>(null);
  const [removing, setRemoving] = useState<RequestForm | null>(null);
  const resource = useResource<FormList>('request-forms', changed);
  const done = (message: string) => {
    setEditing(null);
    setRemoving(null);
    setChanged((value) => value + 1);
    notify(message);
  };
  const copy = async (form: RequestForm) => {
    try {
      await navigator.clipboard.writeText(formLink(form.slug, origin()));
      notify('Form link copied');
    } catch {
      notify(formLink(form.slug, origin()));
    }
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
        <ErrorMessage message={resource.error || 'Request forms could not be loaded.'} retry={resource.reload} />
      </section>
    );
  const { forms, starter } = resource.data;
  return (
    <section className="card request-form-settings">
      <SectionTitle
        title="Requests and bookings"
        description="Online request forms: share a form's link on your website, in emails or as a QR code, and each submission arrives as a new request."
        action={
          <Button variant="secondary" onClick={() => setEditing('new')}>
            <Plus size={14} />
            Add new form
          </Button>
        }
      />
      {forms.length ? (
        <ul className="settings-list">
          {forms.map((form) => (
            <li key={form.id}>
              <div>
                <strong>{form.title}</strong>
                {form.isDefault && <span className="automation-state on">Default</span>}
                {!form.active && <span className="automation-state off">Not published</span>}
                <small className="muted">
                  {plural(form.sections.length, 'section')} ·{' '}
                  {plural(
                    form.sections.reduce((sum, row) => sum + row.questions.length, 0),
                    'question',
                  )}{' '}
                  · {plural(form.requestCount ?? 0, 'request')}
                  {form.serviceAreaOnly ? ' · service area only' : ''}
                </small>
                {form.booking && <small className="muted">{bookingSummary(form.booking)}</small>}
              </div>
              <div className="action-group">
                {form.active && (
                  <Button variant="ghost" onClick={() => void copy(form)} aria-label={`Copy the link to ${form.title}`}>
                    <Copy size={14} />
                    Copy link
                  </Button>
                )}
                {form.active && (
                  <a
                    className="button ghost"
                    href={`/request/${form.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${form.title}`}
                  >
                    <ExternalLink size={14} />
                    Open
                  </a>
                )}
                <Button variant="ghost" onClick={() => setEditing(form)} aria-label={`Edit ${form.title}`}>
                  <Pencil size={14} />
                  Edit
                </Button>
                <Button variant="ghost" onClick={() => setRemoving(form)} aria-label={`Delete ${form.title}`}>
                  <Trash2 size={14} />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          No request forms yet. A form collects the client's contact details and the questions you add, then creates a
          request.
        </p>
      )}
      <div className="settings-subsection">
        <BookingAvailabilitySettings notify={notify} refresh={refresh} />
      </div>
      {editing && (
        <FormBuilder
          form={editing === 'new' ? null : editing}
          starter={starter}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      )}
      {removing && (
        <Modal title="Delete request form" onClose={() => setRemoving(null)}>
          <Form
            submitLabel="Delete form"
            onCancel={() => setRemoving(null)}
            onSubmit={async () => {
              await save(`request-forms/${removing.id}`, {}, 'DELETE');
              done('Request form deleted');
            }}
          >
            <p className="confirm-copy">
              Delete “{removing.title}”? Its link stops working. Requests it created keep their answers.
            </p>
          </Form>
        </Modal>
      )}
    </section>
  );
}

function FormBuilder({
  form,
  starter,
  onClose,
  onSaved,
}: {
  form: RequestForm | null;
  starter: Section[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(
    form
      ? {
          title: form.title,
          description: form.description,
          sections: form.sections,
          pages: form.pages,
          active: form.active,
          isDefault: form.isDefault,
          confirmationTitle: form.confirmationTitle,
          confirmationMessage: form.confirmationMessage,
          confirmationUrl: form.confirmationUrl,
          serviceAreaOnly: form.serviceAreaOnly,
          booking: form.booking,
        }
      : {
          title: '',
          description: '',
          sections: starter,
          pages: true,
          active: true,
          isDefault: false,
          confirmationTitle: '',
          confirmationMessage: '',
          confirmationUrl: '',
          serviceAreaOnly: false,
          booking: null,
        },
  );
  const [adding, setAdding] = useState<Record<string, QuestionType>>({});
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const setSection = (index: number, change: Partial<Section>) =>
    set({ sections: draft.sections.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const setQuestion = (section: number, index: number, change: Partial<Question>) =>
    setSection(section, {
      questions: draft.sections[section].questions.map((item, at) => (at === index ? { ...item, ...change } : item)),
    });
  const leadSourceUsed = draft.sections.some((row) => row.questions.some((item) => item.type === 'LEAD_SOURCE'));
  return (
    <Modal
      title={form ? 'Edit request form' : 'New request form'}
      subtitle="Every form starts with the client's name, contact details, service address and consent to emails and texts; add sections and questions after them."
      onClose={onClose}
      wide
    >
      <Form
        submitLabel={form ? 'Save form' : 'Create form'}
        onCancel={onClose}
        onSubmit={async () => {
          // Services are sent without their stored ids; the API replaces the list.
          const booking =
            draft.booking?.kind === 'JOB'
              ? { ...draft.booking, services: draft.booking.services.map(({ id: _id, ...service }) => service) }
              : draft.booking;
          const body = {
            ...draft,
            booking,
            description: draft.description ?? '',
            confirmationTitle: draft.confirmationTitle ?? '',
            confirmationMessage: draft.confirmationMessage ?? '',
            confirmationUrl: draft.confirmationUrl?.trim() || null,
            sections: draft.sections.map((row) => ({
              ...row,
              questions: row.questions.map(({ help, options, ...item }) => ({
                ...item,
                ...(help?.trim() ? { help } : {}),
                ...(isChoice(item.type)
                  ? { options: (options ?? []).map((option) => option.trim()).filter(Boolean) }
                  : {}),
              })),
            })),
          };
          if (form) await save(`request-forms/${form.id}`, body, 'PATCH');
          else await save('request-forms', body);
          onSaved(form ? 'Request form saved' : 'Request form created');
        }}
      >
        <Field label="Form title" required>
          <input
            value={draft.title}
            onChange={(event) => set({ title: event.target.value })}
            required
            maxLength={120}
            placeholder="e.g. Lawn care request"
          />
        </Field>
        <Field label="Description" hint="Shown at the top of the form.">
          <textarea
            value={draft.description ?? ''}
            onChange={(event) => set({ description: event.target.value })}
            rows={2}
            maxLength={1000}
          />
        </Field>
        <div className="form-switches">
          <label className="check-row">
            <input type="checkbox" checked={draft.active} onChange={(event) => set({ active: event.target.checked })} />
            Published (the link accepts requests)
          </label>
          <label className="check-row">
            <input type="checkbox" checked={draft.pages} onChange={(event) => set({ pages: event.target.checked })} />
            Show each section as its own page
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={draft.isDefault}
              onChange={(event) => set({ isDefault: event.target.checked })}
            />
            Default form (one at a time)
          </label>
        </div>
        {draft.sections.map((row, sectionIndex) => (
          <fieldset className="automation-step form-section" key={row.id}>
            <legend>Section {sectionIndex + 1}</legend>
            <div className="form-section-head">
              <input
                aria-label={`Section ${sectionIndex + 1} title`}
                value={row.title}
                onChange={(event) => setSection(sectionIndex, { title: event.target.value })}
                required
                maxLength={80}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={`Move section ${sectionIndex + 1} up`}
                disabled={sectionIndex === 0}
                onClick={() => set({ sections: moved(draft.sections, sectionIndex, -1) })}
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Move section ${sectionIndex + 1} down`}
                disabled={sectionIndex === draft.sections.length - 1}
                onClick={() => set({ sections: moved(draft.sections, sectionIndex, 1) })}
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove section ${sectionIndex + 1}`}
                onClick={() => set({ sections: draft.sections.filter((_, at) => at !== sectionIndex) })}
              >
                <Trash2 size={14} />
              </button>
            </div>
            {row.questions.map((item, index) => (
              <div className="form-question" key={item.id}>
                <div className="form-question-head">
                  <small className="muted">{questionTypes.find(([value]) => value === item.type)?.[1]}</small>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={item.required}
                      onChange={(event) => setQuestion(sectionIndex, index, { required: event.target.checked })}
                    />
                    Required
                  </label>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move question ${item.label} up`}
                    disabled={index === 0}
                    onClick={() => setSection(sectionIndex, { questions: moved(row.questions, index, -1) })}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move question ${item.label} down`}
                    disabled={index === row.questions.length - 1}
                    onClick={() => setSection(sectionIndex, { questions: moved(row.questions, index, 1) })}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove question ${item.label}`}
                    onClick={() =>
                      setSection(sectionIndex, { questions: row.questions.filter((_, at) => at !== index) })
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <input
                  aria-label="Question"
                  value={item.label}
                  onChange={(event) => setQuestion(sectionIndex, index, { label: event.target.value })}
                  required
                  maxLength={200}
                />
                <input
                  aria-label="Help text"
                  value={item.help ?? ''}
                  onChange={(event) => setQuestion(sectionIndex, index, { help: event.target.value })}
                  maxLength={300}
                  placeholder="Help text (optional)"
                />
                {isChoice(item.type) && (
                  <textarea
                    aria-label="Options, one per line"
                    value={(item.options ?? []).join('\n')}
                    onChange={(event) => setQuestion(sectionIndex, index, { options: event.target.value.split('\n') })}
                    rows={3}
                    placeholder="One option per line"
                  />
                )}
              </div>
            ))}
            {row.questions.length < 30 && (
              <div className="form-add-question">
                <select
                  aria-label={`Question type for section ${sectionIndex + 1}`}
                  value={adding[row.id] ?? 'SHORT'}
                  onChange={(event) => setAdding({ ...adding, [row.id]: event.target.value as QuestionType })}
                >
                  {questionTypes
                    .filter(([value]) => value !== 'LEAD_SOURCE' || !leadSourceUsed)
                    .map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="text-link"
                  onClick={() =>
                    setSection(sectionIndex, {
                      questions: [...row.questions, newQuestion(adding[row.id] ?? 'SHORT', allKeys(draft.sections))],
                    })
                  }
                >
                  <Plus size={14} />
                  Add question
                </button>
              </div>
            )}
          </fieldset>
        ))}
        {draft.sections.length < 10 && (
          <button
            type="button"
            className="text-link"
            onClick={() =>
              set({
                sections: [
                  ...draft.sections,
                  { id: newKey(allKeys(draft.sections)), title: 'New section', questions: [] },
                ],
              })
            }
          >
            <Plus size={14} />
            Add section
          </button>
        )}
        <BookingOptions
          booking={draft.booking}
          serviceAreaOnly={draft.serviceAreaOnly}
          onChange={(change) => set(change)}
        />
        <fieldset className="automation-step">
          <legend>Confirmation</legend>
          <Field label="Message title">
            <input
              value={draft.confirmationTitle ?? ''}
              onChange={(event) => set({ confirmationTitle: event.target.value })}
              maxLength={120}
              placeholder="Thank you"
            />
          </Field>
          <Field label="Message">
            <textarea
              value={draft.confirmationMessage ?? ''}
              onChange={(event) => set({ confirmationMessage: event.target.value })}
              rows={2}
              maxLength={1000}
            />
          </Field>
          <Field
            label="Or send clients to your own page"
            hint="An https:// link; clients are told they are leaving the form first."
          >
            <input
              type="url"
              value={draft.confirmationUrl ?? ''}
              onChange={(event) => set({ confirmationUrl: event.target.value })}
              maxLength={500}
              placeholder="https://"
            />
          </Field>
        </fieldset>
      </Form>
    </Modal>
  );
}

/** The public form at /request/<slug>, without an account. Its booking step and service-area check. */
export function PublicRequestForm({ slug }: { slug: string }) {
  const [form, setForm] = useState<PublicForm | null>(null);
  const [loadError, setLoadError] = useState<'' | 'gone' | 'failed'>('');
  const [contact, setContact] = useState<Contact>(emptyContact());
  const [values, setValues] = useState<Record<string, Value>>({});
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Images still uploading; the form waits for them.
  const [uploading, setUploading] = useState(0);
  const [choice, setChoice] = useState<BookingChoice | null>(null);
  // The services picked on a job booking form; changing them clears the chosen time.
  const [picks, setPicks] = useState<ServicePick[]>([]);
  const [slots, setSlots] = useState(0);
  const [done, setDone] = useState<{
    title: string;
    message: string;
    url: string | null;
    companyName: string;
    booking: { label: string; pending: boolean } | null;
  } | null>(null);
  const [key] = useState(() =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`,
  );
  // The UTM tags of the link this form was opened from.
  const [tracking] = useState(() =>
    typeof window === 'undefined' ? null : trackingFromSearch(window.location.search),
  );
  useEffect(() => {
    api<PublicForm>(`public/request-forms/${encodeURIComponent(slug)}`)
      .then(setForm)
      .catch((error) => setLoadError(error instanceof ApiError && error.status === 404 ? 'gone' : 'failed'));
  }, [slug]);
  if (loadError === 'failed')
    return (
      <div className="public-form-shell">
        <div className="card public-form">
          <ErrorMessage
            message="This form could not be loaded. Check your connection."
            retry={() => window.location.reload()}
          />
        </div>
      </div>
    );
  if (loadError)
    return (
      <div className="public-form-shell">
        <div className="card public-form">
          <Empty title="This form is not available" text="The link may be out of date. Contact the company directly." />
        </div>
      </div>
    );
  if (!form)
    return (
      <div className="public-form-shell">
        <Loading />
      </div>
    );
  if (done)
    return (
      <div className="public-form-shell">
        <div className="card public-form public-confirmation" role="status">
          <span className="banner-icon">
            <Leaf size={20} />
          </span>
          <h1>{done.title}</h1>
          <p>{done.message}</p>
          {done.booking && !done.message.includes(done.booking.label) && (
            <p className="booking-choice">
              {done.booking.pending ? 'Requested time: ' : 'Booked: '}
              {done.booking.label}
            </p>
          )}
          {done.url && (
            <p className="leaving-notice">
              You are leaving {done.companyName}&apos;s request form.{' '}
              <a className="button primary" href={done.url} rel="noopener noreferrer">
                Continue to {new URL(done.url).host}
              </a>
            </p>
          )}
        </div>
      </div>
    );
  // The contact details come first; a booking form ends with its own step to pick a time.
  const pages = formPages(form);
  const page = pages[step];
  const current =
    page === 'booking' ? [] : form.pages ? (typeof page === 'number' ? [form.sections[page]] : []) : form.sections;
  const last = step === pages.length - 1;
  const setValue = (id: string, value: ValueChange) => {
    setValues((existing) => ({ ...existing, [id]: typeof value === 'function' ? value(existing[id]) : value }));
    setErrors((existing) => {
      const next = { ...existing };
      delete next[id];
      return next;
    });
  };
  const showContact = page === 'contact';
  const check = () => {
    const next: Record<string, string> = {};
    if (showContact) Object.assign(next, contactProblems(contact));
    if (showContact && form.serviceAreaOnly && !contact.postalCode.trim())
      next.postalCode = 'Enter the postal code of the service address';
    for (const id of missing(current, values)) next[id] = 'This question is required';
    if (uploading) next.form = 'Wait for the images to finish uploading';
    const totals = form?.booking?.kind === 'JOB' ? pickedTotals(form.booking.services ?? [], picks) : null;
    if (page === 'booking' && totals && (!picks.length || totals.tooLong))
      next.services = picks.length
        ? 'Choose services that take 12 hours or less in total'
        : 'Choose at least one service';
    else if (page === 'booking' && !choice) next.booking = 'Choose a date and time';
    setErrors(next);
    return !Object.keys(next).length;
  };
  /** A form for the service area only checks the postal code before going on. */
  async function inArea() {
    if (!showContact || !form!.serviceAreaOnly) return true;
    try {
      const result = await api<{ inArea: boolean }>(`public/request-forms/${encodeURIComponent(slug)}/service-area`, {
        method: 'POST',
        body: JSON.stringify({ postalCode: contact.postalCode }),
      });
      if (!result.inArea)
        setErrors({
          postalCode: `${form!.company.name} does not take online requests in this area. Contact them by phone or email instead.`,
        });
      return result.inArea;
    } catch {
      return true;
    }
  }
  async function next() {
    if (!check()) return;
    setBusy(true);
    try {
      if (await inArea()) setStep(step + 1);
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!check()) return;
    setBusy(true);
    try {
      if (!(await inArea())) return;
      const response = await fetch(`/api/v1/public/request-forms/${encodeURIComponent(slug)}/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contact,
          consent,
          answers: submissionAnswers(form!.sections, values),
          idempotencyKey: key,
          website,
          ...(tracking ? { tracking } : {}),
          ...(form!.booking && choice
            ? { booking: { ...choice, ...(form!.booking.kind === 'JOB' ? { services: picks } : {}) } }
            : {}),
        }),
      });
      const body = await response.json().catch(() => null);
      if (response.ok) {
        setDone(body);
        return;
      }
      if (response.status === 409 && body?.code === 'SLOT_TAKEN') {
        setChoice(null);
        setSlots((value) => value + 1);
        setErrors({ booking: body.message });
        return;
      }
      if (response.status === 400 && body && (body.contact || body.answers || body.booking)) {
        setErrors({
          ...(body.contact ?? {}),
          ...(body.answers ?? {}),
          ...(body.booking ? { booking: body.booking } : {}),
        });
        const refused = refusedStep(form!, body);
        if (refused >= 0) setStep(refused);
        else setErrors({ form: 'This form has changed. Reload the page to fill in the current one.' });
        return;
      }
      setErrors({ form: body?.message ?? 'The request could not be sent. Please try again.' });
    } catch {
      setErrors({
        form: 'The request could not be sent. Check your connection and try again; your answers are still here.',
      });
    } finally {
      setBusy(false);
    }
  }
  const text = (name: keyof Contact, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label}>
      <input
        value={contact[name]}
        onChange={(event) => setContact({ ...contact, [name]: event.target.value })}
        {...extra}
      />
    </Field>
  );
  // The company's main color is the form's button color, with readable text on it.
  const brand = form.company.brandColor
    ? ({
        '--form-brand': form.company.brandColor,
        '--form-brand-text': readableOn(form.company.brandColor),
      } as React.CSSProperties)
    : undefined;
  return (
    <div className="public-form-shell">
      <form
        className={`card public-form${brand ? ' branded' : ''}`}
        style={brand}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (last) void submit();
          else void next();
        }}
      >
        <header>
          {form.company.logo && (
            <img
              className="public-form-logo"
              src={`/api/v1/public/request-forms/${encodeURIComponent(slug)}/logo`}
              alt={`${form.company.name} logo`}
            />
          )}
          <small>{form.company.name}</small>
          <h1>{form.title}</h1>
          {form.description && <p>{form.description}</p>}
          {pages.length > 1 && (
            <span className="muted">
              Step {step + 1} of {pages.length}
            </span>
          )}
        </header>
        {showContact && (
          <section aria-label="Contact details">
            <h2>Contact details</h2>
            <div className="chemical-form-grid">
              {text('firstName', 'First name', { autoComplete: 'given-name', maxLength: 80 })}
              {text('lastName', 'Last name', { autoComplete: 'family-name', maxLength: 80 })}
              {text('companyName', 'Company name', { autoComplete: 'organization', maxLength: 120 })}
            </div>
            {errors.name && (
              <p className="field-error" role="alert">
                {errors.name}
              </p>
            )}
            <div className="chemical-form-grid">
              {text('email', 'Email', { type: 'email', autoComplete: 'email', maxLength: 254 })}
              {text('phone', 'Phone', { type: 'tel', autoComplete: 'tel', maxLength: 40 })}
            </div>
            {(errors.contact || errors.email || errors.phone) && (
              <p className="field-error" role="alert">
                {errors.contact ?? errors.email ?? errors.phone}
              </p>
            )}
            {text('address', 'Service address', { autoComplete: 'street-address', maxLength: 200 })}
            <div className="chemical-form-grid">
              {text('city', 'City', { autoComplete: 'address-level2', maxLength: 80 })}
              {text('postalCode', form.serviceAreaOnly ? 'Postal code *' : 'Postal code', {
                autoComplete: 'postal-code',
                maxLength: 20,
              })}
            </div>
            {(errors.address || errors.postalCode) && (
              <p className="field-error" role="alert">
                {errors.address ?? errors.postalCode}
              </p>
            )}
            <label className="check-row">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />I agree
              to receive emails and text messages from {form.company.name}.
            </label>
            <label className="hidden-field" aria-hidden="true">
              Website
              <input
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(event) => setWebsite(event.target.value)}
                name="website"
              />
            </label>
          </section>
        )}
        {current.map((row) => (
          <section key={row.id} aria-label={row.title}>
            <h2>{row.title}</h2>
            {row.questions.map((item) => (
              <QuestionField
                key={item.id}
                slug={slug}
                question={item}
                value={values[item.id]}
                error={errors[item.id]}
                leadSources={form.leadSources}
                onChange={(value) => setValue(item.id, value)}
                onUploading={(delta) => setUploading((count) => count + delta)}
              />
            ))}
          </section>
        ))}
        {page === 'booking' && form.booking?.kind === 'JOB' && (
          <ServicePicker
            booking={form.booking}
            picks={picks}
            onChange={(next) => {
              setPicks(next);
              setChoice(null);
              setErrors((existing) => {
                const rest = { ...existing };
                delete rest.services;
                delete rest.booking;
                return rest;
              });
            }}
            error={errors.services}
          />
        )}
        {page === 'booking' && form.booking && (
          <BookingPicker
            slug={slug}
            booking={form.booking}
            minutes={form.booking.kind === 'JOB' ? pickedTotals(form.booking.services ?? [], picks).minutes : undefined}
            choice={choice}
            onChoose={(value) => {
              setChoice(value);
              setErrors((existing) => {
                const next = { ...existing };
                delete next.booking;
                return next;
              });
            }}
            error={errors.booking}
            refresh={slots}
            companyName={form.company.name}
          />
        )}
        {errors.form && <ErrorMessage message={errors.form} />}
        <LegalLinks documents={form.legal} />
        <footer className="form-footer">
          {step > 0 && (
            <Button type="button" variant="secondary" onClick={() => setStep(step - 1)}>
              Back
            </Button>
          )}
          <Button type="submit" busy={busy} disabled={last && page === 'booking' && !form.booking?.available}>
            {last
              ? form.booking
                ? form.booking.kind === 'ASSESSMENT' && form.booking.approval
                  ? 'Request this time'
                  : 'Confirm booking'
                : 'Send request'
              : 'Next'}
          </Button>
        </footer>
      </form>
    </div>
  );
}

/** A new answer, or how it follows from the one there is when it is set: an image is added when its upload ends. */
type ValueChange = Value | ((current: Value) => Value);
const imagesOf = (value: Value) => (Array.isArray(value) ? value : []) as ImageValue[];

function QuestionField({
  slug,
  question,
  value,
  error,
  leadSources,
  onChange,
  onUploading,
}: {
  slug: string;
  question: Question;
  value: Value;
  error?: string;
  leadSources: { id: string; name: string }[];
  onChange: (value: ValueChange) => void;
  onUploading: (delta: number) => void;
}) {
  const label = `${question.label}${question.required ? ' *' : ''}`;
  const list = (Array.isArray(value) ? value : []) as string[];
  const area = (
    value && typeof value === 'object' && !Array.isArray(value) ? value : { length: '', width: '', unit: '' }
  ) as AreaValue;
  const ids = questionIds(question, error);
  const describedBy = ids.describedBy;
  const group = { role: ids.role, 'aria-labelledby': ids.label, 'aria-describedby': describedBy };
  let control: React.ReactNode;
  switch (question.type) {
    case 'LONG':
      control = (
        <textarea
          id={ids.field}
          value={(value as string) ?? ''}
          onChange={(event) => onChange(event.target.value)}
          rows={4}
          maxLength={5000}
          aria-describedby={describedBy}
        />
      );
      break;
    case 'SELECT':
    case 'LEAD_SOURCE':
      control = (
        <select
          id={ids.field}
          value={(value as string) ?? ''}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={describedBy}
        >
          <option value="">Choose…</option>
          {(question.type === 'LEAD_SOURCE'
            ? leadSources.map((row) => [row.id, row.name])
            : (question.options ?? []).map((option) => [option, option])
          ).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      );
      break;
    case 'MULTISELECT':
      control = (
        <select
          id={ids.field}
          multiple
          value={list}
          onChange={(event) => onChange([...event.target.selectedOptions].map((option) => option.value))}
          aria-describedby={describedBy}
        >
          {(question.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
      break;
    case 'CHECKBOXES':
      control = (
        <div className="choice-list" {...group}>
          {(question.options ?? []).map((option) => (
            <label key={option} className="check-row">
              <input
                type="checkbox"
                checked={list.includes(option)}
                onChange={(event) =>
                  onChange(event.target.checked ? [...list, option] : list.filter((item) => item !== option))
                }
              />
              {option}
            </label>
          ))}
        </div>
      );
      break;
    case 'RADIO':
      control = (
        <div className="choice-list" {...group}>
          {(question.options ?? []).map((option) => (
            <label key={option} className="check-row">
              <input type="radio" name={question.id} checked={value === option} onChange={() => onChange(option)} />
              {option}
            </label>
          ))}
        </div>
      );
      break;
    case 'NUMBER':
      control = (
        <input
          id={ids.field}
          type="number"
          value={(value as string) ?? ''}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={describedBy}
        />
      );
      break;
    case 'AREA':
      control = (
        <div className="area-inputs" {...group}>
          <input
            type="number"
            min={0}
            aria-label={`${question.label} length`}
            placeholder="Length"
            value={area.length}
            onChange={(event) => onChange({ ...area, length: event.target.value })}
          />
          <span>×</span>
          <input
            type="number"
            min={0}
            aria-label={`${question.label} width`}
            placeholder="Width"
            value={area.width}
            onChange={(event) => onChange({ ...area, width: event.target.value })}
          />
          <input
            aria-label={`${question.label} unit`}
            placeholder="Unit (e.g. m)"
            maxLength={20}
            value={area.unit}
            onChange={(event) => onChange({ ...area, unit: event.target.value })}
          />
        </div>
      );
      break;
    case 'YES_NO':
      control = (
        <div className="choice-list" {...group}>
          {[
            [true, 'Yes'],
            [false, 'No'],
          ].map(([option, text]) => (
            <label key={String(option)} className="check-row">
              <input
                type="radio"
                name={question.id}
                checked={value === option}
                onChange={() => onChange(option as boolean)}
              />
              {text as string}
            </label>
          ))}
        </div>
      );
      break;
    case 'DATE':
      control = (
        <input
          id={ids.field}
          type="date"
          value={(value as string) ?? ''}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={describedBy}
        />
      );
      break;
    case 'IMAGE':
      control = (
        <RequestImageField
          slug={slug}
          question={question}
          images={imagesOf(value)}
          onChange={(change) => onChange((current) => change(imagesOf(current)))}
          onUploading={onUploading}
          group={group}
        />
      );
      break;
    default:
      control = (
        <input
          id={ids.field}
          value={(value as string) ?? ''}
          onChange={(event) => onChange(event.target.value)}
          maxLength={200}
          aria-describedby={describedBy}
        />
      );
  }
  return (
    <div className="field public-question">
      {ids.role ? (
        <span id={ids.label}>{label}</span>
      ) : (
        <label id={ids.label} htmlFor={ids.field}>
          {label}
        </label>
      )}
      {question.help && <small id={ids.help}>{question.help}</small>}
      {control}
      {error && (
        <small id={ids.error} className="field-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}

/**
 * The client picks up to ten JPEG or PNG images; each uploads at once (start, send the bytes, finish with its token)
 * and shows a preview. Removing one only leaves it out: an image never sent is swept.
 */
function RequestImageField({
  slug,
  question,
  images,
  onChange,
  onUploading,
  group,
}: {
  slug: string;
  question: Question;
  images: ImageValue[];
  onChange: (change: (images: ImageValue[]) => ImageValue[]) => void;
  onUploading: (delta: number) => void;
  group: React.HTMLAttributes<HTMLDivElement>;
}) {
  const [pending, setPending] = useState<string[]>([]),
    [problem, setProblem] = useState('');
  const [previews, setPreviews] = useState<Record<string, string>>({});
  useEffect(
    () => () => {
      for (const url of Object.values(previews)) URL.revokeObjectURL(url);
    },
    [previews],
  );
  const send = (url: string, init: RequestInit) =>
    fetch(url, init).catch(() => {
      throw new Error('The image could not be uploaded. Check your connection and add it again.');
    });
  const post = async <T,>(path: string, body: unknown): Promise<T> => {
    const response = await send(`/api/v1/public/request-forms/${encodeURIComponent(slug)}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok)
      throw new Error(typeof data?.message === 'string' ? data.message : 'The image could not be uploaded');
    return data as T;
  };
  async function add(files: File[]) {
    const { accepted, problem } = acceptedImages(files, images.length + pending.length);
    setProblem(problem);
    setPending((names) => [...names, ...accepted.map((file) => file.name)]);
    onUploading(accepted.length);
    for (const file of accepted) {
      try {
        const started = await post<{ id: string; token: string; uploadUrl: string }>('images', {
          questionId: question.id,
          fileName: file.name,
          contentType: file.type,
          size: file.size,
        });
        const sent = await send(started.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        if (!sent.ok) throw new Error(`${file.name} could not be uploaded`);
        await post(`images/${encodeURIComponent(started.id)}/complete`, { token: started.token });
        setPreviews((urls) => ({ ...urls, [started.id]: URL.createObjectURL(file) }));
        onChange((current) => [...current, { id: started.id, token: started.token, fileName: file.name }]);
      } catch (cause) {
        setProblem(cause instanceof Error ? cause.message : `${file.name} could not be uploaded`);
      } finally {
        setPending((names) => {
          const index = names.indexOf(file.name);
          return index < 0 ? names : [...names.slice(0, index), ...names.slice(index + 1)];
        });
        onUploading(-1);
      }
    }
  }
  const full = images.length + pending.length >= IMAGE_LIMITS.files;
  return (
    <div className="request-images" {...group}>
      {!!images.length && (
        <ul className="request-image-list">
          {images.map((image) => (
            <li key={image.id}>
              {previews[image.id] ? <img src={previews[image.id]} alt="" /> : <ImageIcon size={18} />}
              <span>{image.fileName}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${image.fileName}`}
                onClick={() => onChange((current) => current.filter((item) => item.id !== image.id))}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!!pending.length && (
        <p className="cell-note" role="status">
          Uploading {pending.join(', ')}…
        </p>
      )}
      <label className={`button secondary${full ? ' disabled' : ''}`}>
        <ImageIcon size={15} />
        {images.length ? 'Add more images' : 'Add images'}
        <input
          type="file"
          accept={IMAGE_LIMITS.types.join(',')}
          multiple
          disabled={full}
          className="sr-only"
          aria-label={`${question.label}: add images`}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            void add(files);
          }}
        />
      </label>
      <small className="cell-note">JPEG or PNG, up to {IMAGE_LIMITS.files} images of at most 10 MB each.</small>
      {problem && (
        <small className="field-error" role="alert">
          {problem}
        </small>
      )}
    </div>
  );
}

/** An image the request's form submission included, opened through a one-minute link. */
function RequestFormImage({ requestId, image }: { requestId: string; image: { id: string; fileName: string } }) {
  const link = useResource<{ url: string }>(`requests/${requestId}/form-images/${image.id}`);
  return (
    <div className="checklist-asset">
      {link.data ? (
        <a href={link.data.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${image.fileName}`}>
          <img src={link.data.url} alt={image.fileName} />
        </a>
      ) : (
        <div className="checklist-asset-placeholder">
          <ImageIcon size={23} />
          <span>{link.loading ? 'Loading image…' : 'Image unavailable'}</span>
        </div>
      )}
      <div>
        <span>{image.fileName}</span>
        <Button
          type="button"
          variant="ghost"
          onClick={() => void link.reload()}
          aria-label={`Refresh ${image.fileName} link`}
        >
          Refresh
        </Button>
      </div>
      {link.error && <ErrorMessage message={link.error} retry={link.reload} />}
    </div>
  );
}

/** The answers an online request came with, on the request page. */
export function RequestFormAnswers({ request }: { request: Work }) {
  const record = request as Work & { answers?: Answer[] | null; consentGiven?: boolean | null };
  if (!record.answers) return null;
  return (
    <section className="card">
      <SectionTitle
        title="Online request"
        description={
          record.consentGiven
            ? 'Submitted through a request form. The client agreed to receive emails and texts.'
            : 'Submitted through a request form. The client did not agree to receive emails and texts.'
        }
      />
      {record.answers.length ? (
        bySection(record.answers).map((group) => (
          <div key={group.section} className="answer-group">
            <h3>{group.section}</h3>
            <dl className="treatment-facts">
              {group.answers.map((answer) => (
                <div key={answer.questionId}>
                  <dt>{answer.label}</dt>
                  <dd>
                    {answer.type === 'IMAGE' && typeof answer.value === 'object' && 'images' in answer.value ? (
                      <div className="request-form-images">
                        {answer.value.images.map((image) => (
                          <RequestFormImage key={image.id} requestId={request.id} image={image} />
                        ))}
                      </div>
                    ) : (
                      answerText(answer)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))
      ) : (
        <p className="muted">The client answered no optional questions.</p>
      )}
    </section>
  );
}
