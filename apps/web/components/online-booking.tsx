'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  CalendarCheck,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MapPin,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { api, date, getTimeZone, humanize, money, save, time, type User, type Work } from '@/lib/api';
import { hoursFromRows, hoursRows, hoursSummary, weekdays, type HoursRow, type Weekday } from '@/lib/company-settings';
import { useResource } from '@/lib/hooks';
import { can } from '@/lib/permissions';
import {
  areaCodes,
  bookableFirst,
  bookingSummary,
  bufferOptions,
  dayLabel,
  declineNote,
  durationOptions,
  intervalOptions,
  longDayLabel,
  minutesLabel,
  newBooking,
  newJobBooking,
  nextWeek,
  pickedTotals,
  priceLabel,
  serviceFromItem,
  setPick,
  type AssessmentBooking,
  type Availability,
  type BookingChoice,
  type BookingMember,
  type BookingSettings,
  type BookingSettingsView,
  type CatalogItem,
  type JobBooking,
  type JobService,
  type PublicBooking,
  type ServicePick,
} from '@/lib/booking';
import { Button, ErrorMessage, Field, Form, Loading, Modal, useUnsaved } from './ui';

export { bookingSummary };

/**
 * Business hours, the postal-code service area and when each member can be booked online,
 * under Settings → Requests and bookings.
 */
export function BookingAvailabilitySettings({
  notify,
  refresh = 0,
}: {
  notify: (message: string) => void;
  refresh?: number;
}) {
  const [changed, setChanged] = useState(0);
  const resource = useResource<BookingSettingsView>('booking/settings', changed + refresh);
  const [area, setArea] = useState<string | null>(null);
  const [areaError, setAreaError] = useState('');
  const [busy, setBusy] = useState(false);
  useUnsaved(area !== null);
  const [member, setMember] = useState<BookingMember | null>(null);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error || !resource.data)
    return (
      <ErrorMessage message={resource.error || 'Booking availability could not be loaded.'} retry={resource.reload} />
    );
  const settings = resource.data;
  const text = area ?? settings.serviceArea.join('\n');
  async function saveArea() {
    setBusy(true);
    setAreaError('');
    try {
      const saved = await save<{ serviceArea: string[] }>('booking/service-area', { codes: areaCodes(text) }, 'PUT');
      setArea(null);
      setChanged((value) => value + 1);
      notify(
        saved.serviceArea.length
          ? `Service area saved: ${saved.serviceArea.length} postal ${saved.serviceArea.length === 1 ? 'code' : 'codes'}`
          : 'Service area cleared',
      );
    } catch (error) {
      setAreaError(error instanceof Error ? error.message : 'The service area could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="booking-availability">
      <h3>Availability</h3>
      <div className="booking-availability-grid">
        <div>
          <strong>Business hours</strong>
          {settings.businessHours ? (
            <p className="muted">
              {hoursSummary(settings.businessHours).join(' · ')} ({settings.timeZone})
            </p>
          ) : (
            <p className="info-note">
              Set your <Link href="/settings/region">business hours</Link> before taking bookings. Booking forms offer
              times only when you are open.
            </p>
          )}
        </div>
        <div>
          <strong>Service area</strong>
          <p className="muted">
            Postal codes you serve, one per line. End a code with * to cover every code starting with it (411* covers
            411001 to 411099). Forms set to accept only clients in the area check the client&apos;s postal code.
          </p>
          <textarea
            aria-label="Service area postal codes"
            value={text}
            onChange={(event) => setArea(event.target.value)}
            rows={4}
            placeholder={'411001\n4110*'}
          />
          {settings.areaForms.length > 0 && (
            <small className="muted">Used by {settings.areaForms.map((form) => `“${form.title}”`).join(', ')}.</small>
          )}
          {areaError && (
            <p className="field-error" role="alert">
              {areaError}
            </p>
          )}
          <div className="action-group">
            <Button variant="secondary" busy={busy} disabled={area === null} onClick={() => void saveArea()}>
              <MapPin size={14} />
              Save service area
            </Button>
          </div>
        </div>
        <div>
          <strong>Team members</strong>
          <p className="muted">
            When each member can be booked online. Members follow the business hours unless you set their own.
          </p>
          <ul className="settings-list compact">
            {settings.members.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{row.name}</strong>
                  <small className="muted">
                    {humanize(row.role)} · {row.hours ? hoursSummary(row.hours).join(' · ') : 'Follows business hours'}
                  </small>
                </div>
                <Button
                  variant="ghost"
                  onClick={() => setMember(row)}
                  aria-label={`Edit online booking hours for ${row.name}`}
                >
                  <Pencil size={14} />
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {member && (
        <MemberHours
          member={member}
          businessHours={settings.businessHours}
          onClose={() => setMember(null)}
          onSaved={(message) => {
            setMember(null);
            setChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
    </div>
  );
}

function MemberHours({
  member,
  businessHours,
  onClose,
  onSaved,
}: {
  member: BookingMember;
  businessHours: BookingSettingsView['businessHours'];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [own, setOwn] = useState(!!member.hours);
  // A member's own hours start from the business hours.
  const [rows, setRows] = useState<Record<Weekday, HoursRow>>(() => hoursRows(member.hours ?? businessHours));
  const update = (key: Weekday, patch: Partial<HoursRow>) =>
    setRows((current) => ({ ...current, [key]: { ...current[key], ...patch } }));
  return (
    <Modal
      title={`Online booking hours: ${member.name}`}
      subtitle="Bookings also stay within the business hours."
      onClose={onClose}
    >
      <Form
        submitLabel="Save hours"
        onCancel={onClose}
        onSubmit={async () => {
          await save(`booking/members/${member.id}/hours`, { hours: own ? hoursFromRows(rows) : null }, 'PUT');
          onSaved(own ? `Booking hours saved for ${member.name}` : `${member.name} follows the business hours`);
        }}
      >
        <label className="check-row">
          <input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} />
          Set hours for this member
        </label>
        {own && (
          <div className="business-hours-rows">
            {weekdays.map(({ key, label }) => (
              <div key={key} className="business-hours-row">
                <label className="inline-checkbox">
                  <input
                    type="checkbox"
                    checked={rows[key].open}
                    onChange={(event) => update(key, { open: event.target.checked })}
                  />
                  {label}
                </label>
                {rows[key].open ? (
                  <span className="business-hours-times">
                    <input
                      type="time"
                      aria-label={`${label} from`}
                      value={rows[key].from}
                      onChange={(event) => update(key, { from: event.target.value })}
                      required
                    />
                    <span aria-hidden="true">–</span>
                    <input
                      type="time"
                      aria-label={`${label} until`}
                      value={rows[key].to}
                      onChange={(event) => update(key, { to: event.target.value })}
                      required
                    />
                  </span>
                ) : (
                  <span className="muted">Not bookable</span>
                )}
              </div>
            ))}
          </div>
        )}
      </Form>
    </Modal>
  );
}

/** The builder's booking question (assessment or job booking) and service-area switch. */
export function BookingOptions({
  booking,
  serviceAreaOnly,
  onChange,
}: {
  booking: BookingSettings | null;
  serviceAreaOnly: boolean;
  onChange: (change: { booking?: BookingSettings | null; serviceAreaOnly?: boolean }) => void;
}) {
  const settings = useResource<BookingSettingsView>('booking/settings');
  const members = settings.data?.members ?? [];
  const set = (change: Partial<AssessmentBooking> | Partial<JobBooking>) =>
    booking && onChange({ booking: { ...booking, ...change } as BookingSettings });
  const number = (value: string) => Number(value);
  const kind = booking?.kind ?? 'REQUEST';
  const choose = (next: 'REQUEST' | 'ASSESSMENT' | 'JOB') => {
    const memberIds = booking?.memberIds ?? members.map((row) => row.id);
    onChange({
      booking:
        next === 'REQUEST'
          ? null
          : next === 'JOB'
            ? {
                ...newJobBooking(memberIds),
                ...(booking
                  ? { interval: booking.interval, earliestDays: booking.earliestDays, buffer: booking.buffer }
                  : {}),
              }
            : {
                ...newBooking(memberIds),
                ...(booking
                  ? { interval: booking.interval, earliestDays: booking.earliestDays, buffer: booking.buffer }
                  : {}),
              },
    });
  };
  return (
    <fieldset className="automation-step booking-options">
      <legend>Booking and service area</legend>
      <div className="choice-list" role="radiogroup" aria-label="Form type">
        <label className="check-row">
          <input type="radio" name="form-kind" checked={kind === 'REQUEST'} onChange={() => choose('REQUEST')} />
          Request form: clients describe the work and you schedule it
        </label>
        <label className="check-row">
          <input type="radio" name="form-kind" checked={kind === 'ASSESSMENT'} onChange={() => choose('ASSESSMENT')} />
          Assessment booking: clients pick a time for an on-site assessment
        </label>
        <label className="check-row">
          <input type="radio" name="form-kind" checked={kind === 'JOB'} onChange={() => choose('JOB')} />
          Job booking: clients pick services and book them straight into your schedule
        </label>
      </div>
      {booking && (
        <>
          {settings.data && !settings.data.businessHours && (
            <p className="info-note">
              Set business hours in Settings → Region and hours first: times are offered only when you are open.
            </p>
          )}
          {booking.kind === 'JOB' && (
            <ServicesEditor services={booking.services} onChange={(services) => set({ services })} />
          )}
          <div className="chemical-form-grid">
            {booking.kind === 'ASSESSMENT' && (
              <Field label="Assessment length">
                <select value={booking.minutes} onChange={(event) => set({ minutes: number(event.target.value) })}>
                  {durationOptions.map((value) => (
                    <option key={value} value={value}>
                      {minutesLabel(value)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Offer times every">
              <select value={booking.interval} onChange={(event) => set({ interval: number(event.target.value) })}>
                {intervalOptions.map((value) => (
                  <option key={value} value={value}>
                    {minutesLabel(value)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Earliest booking" hint="Open business days after today; 0 allows today.">
              <input
                type="number"
                min={0}
                max={30}
                value={booking.earliestDays}
                onChange={(event) =>
                  set({ earliestDays: Math.max(0, Math.min(30, Math.round(number(event.target.value) || 0))) })
                }
              />
            </Field>
            <Field label="Time between appointments">
              <select value={booking.buffer} onChange={(event) => set({ buffer: number(event.target.value) })}>
                {bufferOptions.map((value) => (
                  <option key={value} value={value}>
                    {value ? minutesLabel(value) : 'None'}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {booking.kind === 'ASSESSMENT' ? (
            <label className="check-row">
              <input
                type="checkbox"
                checked={booking.approval}
                onChange={(event) => set({ approval: event.target.checked })}
              />
              Review bookings before they are confirmed (the time is held until you accept or decline)
            </label>
          ) : (
            <p className="muted booking-note">
              Job bookings are confirmed at once: the request becomes a one-off job with a visit, and the client is
              emailed a confirmation.
            </p>
          )}
          <div className="field">
            <span>Who can be booked</span>
            {settings.loading ? (
              <Loading />
            ) : (
              <div className="choice-list">
                {members.map((row) => (
                  <label key={row.id} className="check-row">
                    <input
                      type="checkbox"
                      checked={booking.memberIds.includes(row.id)}
                      onChange={(event) =>
                        set({
                          memberIds: event.target.checked
                            ? [...booking.memberIds, row.id]
                            : booking.memberIds.filter((id) => id !== row.id),
                        })
                      }
                    />
                    {row.name}
                  </label>
                ))}
              </div>
            )}
            <small className="muted">
              Each booking goes to a free member, the one with the fewest booked hours that day first.
            </small>
          </div>
        </>
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={serviceAreaOnly}
          onChange={(event) => onChange({ serviceAreaOnly: event.target.checked })}
        />
        Only accept clients in the service area (checks the postal code)
      </label>
    </fieldset>
  );
}

/** Bookable services: services copied from the catalog, each with its duration, price and quantity range. */
function ServicesEditor({
  services,
  onChange,
}: {
  services: JobService[];
  onChange: (services: JobService[]) => void;
}) {
  const catalog = useResource<CatalogItem[]>('products');
  const [adding, setAdding] = useState('');
  // Items marked bookable in the catalog come first and bring their duration and quantity range.
  const items = bookableFirst(
    (catalog.data ?? []).filter(
      (item) => item.active !== false && !services.some((service) => service.productId === item.id),
    ),
  );
  const update = (index: number, change: Partial<JobService>) =>
    onChange(services.map((service, at) => (at === index ? { ...service, ...change } : service)));
  const add = () => {
    const item = items.find((row) => row.id === adding);
    if (item) {
      onChange([...services, serviceFromItem(item)]);
      setAdding('');
    }
  };
  return (
    <div className="field booking-services">
      <span>Bookable services</span>
      {!services.length && (
        <p className="info-note">Add the services clients can book from your products and services.</p>
      )}
      {services.map((service, index) => (
        <div className="booking-service" key={service.productId ?? `${service.name}-${index}`}>
          <div className="booking-service-head">
            <strong>{service.name}</strong>
            {!service.productId && <small className="muted">No longer in the catalog</small>}
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove ${service.name}`}
              onClick={() => onChange(services.filter((_, at) => at !== index))}
            >
              <Trash2 size={13} />
            </button>
          </div>
          <div className="booking-service-grid">
            <label>
              <small>Duration</small>
              <select
                aria-label={`${service.name} duration`}
                value={service.minutes}
                onChange={(event) => update(index, { minutes: Number(event.target.value) })}
              >
                {durationOptions.map((value) => (
                  <option key={value} value={value}>
                    {minutesLabel(value)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <small>Price</small>
              <PriceInput
                label={`${service.name} price`}
                cents={service.unitPriceCents}
                onChange={(unitPriceCents) => update(index, { unitPriceCents })}
              />
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={service.allowQuantity}
                onChange={(event) =>
                  update(
                    index,
                    event.target.checked
                      ? { allowQuantity: true, minQuantity: 1, maxQuantity: Math.max(service.maxQuantity, 5) }
                      : { allowQuantity: false, minQuantity: 1, maxQuantity: 1 },
                  )
                }
              />
              Clients choose a quantity
            </label>
            {service.allowQuantity && (
              <span className="booking-quantity">
                <input
                  aria-label={`${service.name} fewest`}
                  type="number"
                  min={1}
                  max={99}
                  value={service.minQuantity}
                  onChange={(event) =>
                    update(index, {
                      minQuantity: Math.max(1, Math.min(99, Math.round(Number(event.target.value)) || 1)),
                    })
                  }
                />
                <span>to</span>
                <input
                  aria-label={`${service.name} most`}
                  type="number"
                  min={1}
                  max={99}
                  value={service.maxQuantity}
                  onChange={(event) =>
                    update(index, {
                      maxQuantity: Math.max(1, Math.min(99, Math.round(Number(event.target.value)) || 1)),
                    })
                  }
                />
              </span>
            )}
          </div>
          <input
            aria-label={`${service.name} description for clients`}
            value={service.description ?? ''}
            onChange={(event) => update(index, { description: event.target.value || null })}
            maxLength={2000}
            placeholder="Description clients see (optional)"
          />
        </div>
      ))}
      {services.length < 100 && (
        <div className="form-add-question">
          <select aria-label="Service to add" value={adding} onChange={(event) => setAdding(event.target.value)}>
            <option value="">
              {catalog.loading
                ? 'Loading…'
                : items.length
                  ? 'Choose a product or service…'
                  : 'Every catalog item is added'}
            </option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {money(item.unitPriceCents)}
                {item.bookable ? ` · bookable, ${minutesLabel(item.bookingMinutes ?? 60)}` : ''}
              </option>
            ))}
          </select>
          <button type="button" className="text-link" disabled={!adding} onClick={add}>
            <Plus size={14} />
            Add service
          </button>
        </div>
      )}
    </div>
  );
}

/** A price typed in currency units; the text stays as typed until the field is left, then shows two decimals. */
function PriceInput({ cents, label, onChange }: { cents: number; label: string; onChange: (cents: number) => void }) {
  const [text, setText] = useState((cents / 100).toFixed(2));
  return (
    <input
      aria-label={label}
      type="number"
      min={0}
      step="0.01"
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        const value = Number(event.target.value);
        if (event.target.value !== '' && Number.isFinite(value) && value >= 0) onChange(Math.round(value * 100));
      }}
      onBlur={() => setText((cents / 100).toFixed(2))}
    />
  );
}

/** The services a client picks on a job booking form, with their prices, quantities and total length. */
export function ServicePicker({
  booking,
  picks,
  onChange,
  error,
}: {
  booking: PublicBooking;
  picks: ServicePick[];
  onChange: (picks: ServicePick[]) => void;
  error?: string;
}) {
  const services = booking.services ?? [];
  const totals = pickedTotals(services, picks);
  return (
    <section aria-label="Choose services" className="service-picker">
      <h2>Choose your services</h2>
      <ul className="service-choices">
        {services.map((service) => {
          const pick = picks.find((row) => row.id === service.id);
          return (
            <li key={service.id} className={pick ? 'selected' : ''}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={!!pick}
                  onChange={(event) =>
                    onChange(setPick(picks, service, event.target.checked ? service.minQuantity : null))
                  }
                />
                <span>
                  <strong>{service.name}</strong>
                  <small>
                    {minutesLabel(service.minutes)} · {priceLabel(service.unitPriceCents, booking.currency)}
                    {service.allowQuantity ? ' each' : ''}
                  </small>
                </span>
              </label>
              {service.description && <p className="muted">{service.description}</p>}
              {pick && service.allowQuantity && (
                <label className="service-quantity">
                  <small>Quantity</small>
                  <select
                    aria-label={`How many: ${service.name}`}
                    value={pick.quantity}
                    onChange={(event) => onChange(setPick(picks, service, Number(event.target.value)))}
                  >
                    {Array.from(
                      { length: service.maxQuantity - service.minQuantity + 1 },
                      (_, at) => service.minQuantity + at,
                    ).map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      {picks.length > 0 && (
        <p className="booking-choice">
          {minutesLabel(totals.minutes)} · {priceLabel(totals.cents, booking.currency)} before tax
        </p>
      )}
      {totals.tooLong && (
        <p className="field-error" role="alert">
          Choose services that take 12 hours or less in total.
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** The public form's time picker, a week at a time in the company's time zone. */
export function BookingPicker({
  slug,
  booking,
  minutes,
  choice,
  onChoose,
  error,
  refresh,
  companyName,
}: {
  slug: string;
  booking: PublicBooking;
  minutes?: number;
  choice: BookingChoice | null;
  onChoose: (choice: BookingChoice) => void;
  error?: string;
  refresh: number;
  companyName: string;
}) {
  // A job booking's length comes from the services picked above; an assessment has the form's own length.
  const length = booking.kind === 'JOB' ? (minutes ?? 0) : (booking.minutes ?? 0);
  const [from, setFrom] = useState(booking.earliest ?? '');
  const [data, setData] = useState<Availability | null>(null);
  const [loadError, setLoadError] = useState('');
  const [day, setDay] = useState<string | null>(choice?.date ?? null);
  useEffect(() => {
    if (!booking.available || !from || !length || length > 720) return;
    setLoadError('');
    api<Availability>(
      `public/request-forms/${encodeURIComponent(slug)}/availability?from=${from}&days=7${booking.kind === 'JOB' ? `&minutes=${length}` : ''}`,
    )
      .then((result) => {
        setData(result);
        setDay((current) =>
          current && result.days.some((row) => row.date === current && row.times.length)
            ? current
            : (result.days.find((row) => row.times.length)?.date ?? null),
        );
      })
      .catch((failure) => setLoadError(failure instanceof Error ? failure.message : 'Times could not be loaded.'));
  }, [slug, from, booking.available, booking.kind, length, refresh]);
  if (!booking.available)
    return (
      <section aria-label="Choose a time">
        <h2>Choose a date and time</h2>
        <p className="info-note">Online booking is not available right now. Contact {companyName} directly.</p>
      </section>
    );
  if (!length)
    return (
      <section aria-label="Choose a time">
        <h2>Choose a date and time</h2>
        <p className="info-note">Choose your services first. The times offered depend on how long they take.</p>
      </section>
    );
  const earliest = booking.earliest!,
    last = booking.last!;
  const selected = data?.days.find((row) => row.date === day);
  return (
    <section aria-label="Choose a time" className="booking-picker">
      <h2>Choose a date and time</h2>
      <p className="muted">
        {minutesLabel(length)} {booking.kind === 'JOB' ? 'appointment' : 'on-site assessment'}. Times are in{' '}
        {booking.timeZone}.{booking.approval ? ` ${companyName} confirms each booking.` : ''}
      </p>
      <div className="booking-week">
        <Button
          type="button"
          variant="ghost"
          disabled={from <= earliest}
          onClick={() => setFrom(nextWeek(from, -1, earliest, last))}
          aria-label="Earlier dates"
        >
          <ChevronLeft size={16} />
        </Button>
        <div className="booking-days" role="radiogroup" aria-label="Date">
          {data
            ? data.days.map((row) => (
                <button
                  type="button"
                  key={row.date}
                  role="radio"
                  aria-checked={day === row.date}
                  disabled={!row.times.length}
                  className={`booking-day${day === row.date ? ' selected' : ''}`}
                  onClick={() => setDay(row.date)}
                >
                  <span>{dayLabel(row.date)}</span>
                  <small>
                    {row.times.length
                      ? `${row.times.length} ${row.times.length === 1 ? 'time' : 'times'}`
                      : booking.openDays?.includes(row.weekday)
                        ? 'Full'
                        : 'Closed'}
                  </small>
                </button>
              ))
            : !loadError && <Loading />}
        </div>
        <Button
          type="button"
          variant="ghost"
          disabled={nextWeek(from, 1, earliest, last) === from}
          onClick={() => setFrom(nextWeek(from, 1, earliest, last))}
          aria-label="Later dates"
        >
          <ChevronRight size={16} />
        </Button>
      </div>
      {loadError && <ErrorMessage message={loadError} />}
      {data && !data.days.some((row) => row.times.length) && (
        <p className="info-note">No times are free this week. Try later dates.</p>
      )}
      {selected && (
        <div className="booking-times" role="radiogroup" aria-label={`Times on ${longDayLabel(selected.date)}`}>
          {selected.times.map((value) => (
            <button
              type="button"
              key={value}
              role="radio"
              aria-checked={choice?.date === selected.date && choice.time === value}
              className={`booking-time${choice?.date === selected.date && choice.time === value ? ' selected' : ''}`}
              onClick={() => onChoose({ date: selected.date, time: value })}
            >
              {value}
            </button>
          ))}
        </div>
      )}
      {choice && (
        <p className="booking-choice">
          <CalendarCheck size={15} />
          {longDayLabel(choice.date)} at {choice.time}
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** On a request booked online, the held time with Accept and Decline, or how the booking was confirmed. */
export function BookingApproval({
  request,
  user,
  notify,
}: {
  request: Work;
  user: User;
  notify: (message: string) => void;
}) {
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!request.bookedAt) return null;
  const assessment = request.assessment;
  const when = assessment?.startAt
    ? `${date(assessment.startAt, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} at ${time(assessment.startAt)}`
    : 'no time';
  const who = assessment?.assignments?.map((row) => row.user.name).join(', ');
  const may = user.role !== 'FIELD' && can(user, { area: 'requests', level: 'EDIT' });
  async function accept() {
    setBusy(true);
    setError('');
    try {
      const result = await save<{ emailed: boolean }>(`requests/${request.id}/booking/accept`, {});
      notify(result.emailed ? 'Booking accepted. The client was sent a confirmation.' : 'Booking accepted.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The booking could not be accepted.');
    } finally {
      setBusy(false);
    }
  }
  if (!request.approvalPending) {
    const declined = request.lostReason === 'Booking declined';
    return (
      <section className="card booking-banner">
        <div className="booking-banner-icon">
          <CalendarCheck size={18} />
        </div>
        <div>
          <strong>{declined ? 'Booking declined' : 'Booked online'}</strong>
          <p className="muted">
            {declined
              ? 'The held time was freed and the request was marked lost.'
              : request.approvedAt
                ? `Accepted ${date(request.approvedAt)}. The client was sent a booking confirmation.`
                : 'Confirmed automatically when the client booked.'}
          </p>
        </div>
      </section>
    );
  }
  return (
    <section className="card booking-banner pending" aria-label="Booking awaiting approval">
      <div className="booking-banner-icon">
        <Clock3 size={18} />
      </div>
      <div>
        <strong>Needs approval</strong>
        <p>
          The client booked {when}
          {who ? ` with ${who}` : ''} ({getTimeZone()}). The time is held until you accept or decline the booking.
        </p>
        {error && <ErrorMessage message={error} />}
        {may && (
          <div className="action-group">
            <Button busy={busy} onClick={() => void accept()}>
              <CalendarDays size={15} />
              Accept and schedule
            </Button>
            <Button variant="secondary" onClick={() => setDeclining(true)}>
              <X size={15} />
              Decline
            </Button>
          </div>
        )}
      </div>
      {declining && (
        <DeclineBooking
          request={request}
          when={when}
          onClose={() => setDeclining(false)}
          onDone={(message) => {
            setDeclining(false);
            notify(message);
          }}
        />
      )}
    </section>
  );
}

function DeclineBooking({
  request,
  when,
  onClose,
  onDone,
}: {
  request: Work;
  when: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const company = useResource<{ name?: string }>('settings');
  const email = request.client?.email;
  const [message, setMessage] = useState<string | null>(null);
  const [notify, setNotify] = useState(!!email);
  const note = message ?? declineNote(request.client?.name ?? 'there', company.data?.name ?? 'Our team', when);
  return (
    <Modal
      title="Decline this booking"
      subtitle="The request is marked lost and the held time is freed for other bookings."
      onClose={onClose}
    >
      <Form
        submitLabel="Decline booking"
        onCancel={onClose}
        onSubmit={async () => {
          const result = await save<{ emailed: boolean }>(`requests/${request.id}/booking/decline`, {
            notify,
            ...(notify ? { message: note } : {}),
          });
          onDone(result.emailed ? 'Booking declined. The client was emailed your note.' : 'Booking declined.');
        }}
      >
        <label className="check-row">
          <input
            type="checkbox"
            checked={notify}
            disabled={!email}
            onChange={(event) => setNotify(event.target.checked)}
          />
          {email ? `Email this note to ${email}` : 'The client has no email address'}
        </label>
        {notify && (
          <Field label="Note to the client">
            <textarea
              value={note}
              onChange={(event) => setMessage(event.target.value)}
              rows={7}
              maxLength={2000}
              required
            />
          </Field>
        )}
        {!company.data && company.loading && <Loading />}
      </Form>
    </Modal>
  );
}
