'use client';
import { useState, useMemo } from 'react';
import type { Company } from '@/lib/api';
import {
  dateFormatOptions,
  hoursFromRows,
  hoursRows,
  timeFormatOptions,
  weekdays,
  type HoursRow,
  type Weekday,
} from '@/lib/company-settings';
import { Field, Select, value } from './ui';
import { countryOptions, currencyOf } from '@/lib/countries';

/** Website, private address and tax registration inside the company form. */
export function CompanyDetailsFields({ company }: { company: Company }) {
  return (
    <>
      <Field label="Website" hint="Shown on quotes, invoices, statements and the client portal.">
        <input
          name="website"
          type="url"
          placeholder="https://example.com"
          defaultValue={company.website ?? ''}
          maxLength={300}
        />
      </Field>
      <label className="inline-checkbox">
        <input type="checkbox" name="keepAddressPrivate" defaultChecked={company.keepAddressPrivate} />
        Keep address private (hide it from client documents and the portal)
      </label>
      <div className="form-row">
        <Field label="Tax registration type" hint="For example GSTIN, VAT or EIN.">
          <input name="taxRegistrationName" defaultValue={company.taxRegistrationName ?? ''} maxLength={40} />
        </Field>
        <Field label="Tax registration number" hint="Printed at the bottom of invoices.">
          <input name="taxRegistrationNumber" defaultValue={company.taxRegistrationNumber ?? ''} maxLength={60} />
        </Field>
      </div>
    </>
  );
}

/** How dates, times and weeks are shown. */
export function FormatFields({ company, weekStartsOn }: { company: Company; weekStartsOn?: number }) {
  return (
    <>
      <div className="form-row">
        <Field label="Date format">
          <Select name="dateFormat" defaultValue={company.dateFormat ?? ''}>
            {dateFormatOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Time format">
          <Select name="timeFormat" defaultValue={company.timeFormat ?? ''}>
            {timeFormatOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {weekStartsOn !== undefined && (
        <Field label="First day of the week" hint="Starts the schedule week and timesheet weeks.">
          <Select name="weekStartsOn" defaultValue={String(weekStartsOn)}>
            <option value="1">Monday</option>
            <option value="0">Sunday</option>
            {![0, 1].includes(weekStartsOn) && (
              <option value={weekStartsOn}>
                {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekStartsOn]}
              </option>
            )}
          </Select>
        </Field>
      )}
    </>
  );
}

/** Business hours per weekday; closed days have no times. Inputs are read from the form on save. */
export function BusinessHoursFields({ company }: { company: Company }) {
  const [enabled, setEnabled] = useState(!!company.businessHours);
  const [rows, setRows] = useState<Record<Weekday, HoursRow>>(() => hoursRows(company.businessHours));
  const update = (key: Weekday, patch: Partial<HoursRow>) =>
    setRows((current) => ({ ...current, [key]: { ...current[key], ...patch } }));
  return (
    <fieldset className="business-hours">
      <legend>Business hours</legend>
      <label className="inline-checkbox">
        <input
          type="checkbox"
          name="businessHoursEnabled"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        Set business hours
      </label>
      {enabled && (
        <>
          <div className="business-hours-rows">
            {weekdays.map(({ key, label }) => (
              <div key={key} className="business-hours-row">
                <label className="inline-checkbox">
                  <input
                    type="checkbox"
                    name={`hours-${key}-open`}
                    checked={rows[key].open}
                    onChange={(event) => update(key, { open: event.target.checked })}
                  />
                  {label}
                </label>
                {rows[key].open ? (
                  <span className="business-hours-times">
                    <input
                      type="time"
                      aria-label={`${label} opens`}
                      name={`hours-${key}-from`}
                      value={rows[key].from}
                      onChange={(event) => update(key, { from: event.target.value })}
                      required
                    />
                    <span aria-hidden="true">–</span>
                    <input
                      type="time"
                      aria-label={`${label} closes`}
                      name={`hours-${key}-to`}
                      value={rows[key].to}
                      onChange={(event) => update(key, { to: event.target.value })}
                      required
                    />
                  </span>
                ) : (
                  <span className="muted">Closed</span>
                )}
              </div>
            ))}
          </div>
          <label className="inline-checkbox">
            <input type="checkbox" name="showBusinessHours" defaultChecked={company.showBusinessHours} />
            Show business hours in the client portal
          </label>
        </>
      )}
    </fieldset>
  );
}

/** Request fields of the company details form. */
export function companyDetailsPayload(data: FormData) {
  return {
    website: value(data, 'website').trim() || null,
    keepAddressPrivate: data.get('keepAddressPrivate') === 'on',
    taxRegistrationName: value(data, 'taxRegistrationName').trim() || null,
    taxRegistrationNumber: value(data, 'taxRegistrationNumber').trim() || null,
  };
}

/** Request fields of the region form. */
export function regionPayload(data: FormData) {
  const enabled = data.get('businessHoursEnabled') === 'on';
  const rows = Object.fromEntries(
    weekdays.map(({ key }) => [
      key,
      {
        open: data.get(`hours-${key}-open`) === 'on',
        from: String(data.get(`hours-${key}-from`) ?? ''),
        to: String(data.get(`hours-${key}-to`) ?? ''),
      },
    ]),
  ) as Record<Weekday, HoursRow>;
  return {
    dateFormat: (value(data, 'dateFormat') || null) as Company['dateFormat'],
    timeFormat: (value(data, 'timeFormat') || null) as Company['timeFormat'],
    businessHours: enabled ? hoursFromRows(rows) : null,
    showBusinessHours: enabled && data.get('showBusinessHours') === 'on',
  };
}

/**
 * Country sets the currency. Until a company chooses its country, its currency stays as it was and can still be
 * chosen. Amounts are never converted, and the currency cannot change once quotes, jobs or invoices exist.
 */
export function CountryCurrencyFields({ company, children }: { company: Company; children?: React.ReactNode }) {
  const options = useMemo(() => countryOptions(), []);
  const [country, setCountry] = useState(company.country ?? '');
  const currency = country ? currencyOf(country) : null;
  return (
    <>
      <Field
        label="Country"
        hint="The country sets the currency. Amounts are not converted, and the currency cannot change once quotes, jobs or invoices exist."
      >
        <Select name="country" value={country} onChange={(event) => setCountry(event.target.value)}>
          {!company.country && <option value="">Not chosen</option>}
          <optgroup label="Common">
            {options.leading.map((option) => (
              <option key={option.code} value={option.code}>
                {option.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="All countries">
            {options.rest.map((option) => (
              <option key={option.code} value={option.code}>
                {option.name}
              </option>
            ))}
          </optgroup>
        </Select>
      </Field>
      <div className="form-row">
        {currency ? (
          <Field label="Currency" hint="Set by the country.">
            <input name="currency" value={currency} readOnly aria-readonly="true" />
          </Field>
        ) : (
          <Field label="Currency">
            <Select name="currency" defaultValue={company.currency || 'USD'}>
              {legacyCurrencies.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {children}
      </div>
    </>
  );
}
const legacyCurrencies: [string, string][] = [
  ['USD', 'USD · US dollar'],
  ['CAD', 'CAD · Canadian dollar'],
  ['GBP', 'GBP · British pound'],
  ['EUR', 'EUR · Euro'],
  ['AUD', 'AUD · Australian dollar'],
  ['INR', 'INR · Indian rupee'],
];
