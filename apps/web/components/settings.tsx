'use client';

import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import {
  BellRing,
  Building2,
  CalendarClock,
  ChevronRight,
  CreditCard,
  FileCog,
  FlaskConical,
  Globe,
  Inbox,
  ListPlus,
  Mail,
  MailCheck,
  MessageSquareHeart,
  MonitorSmartphone,
  Palette,
  Percent,
  Receipt,
  Scale,
  Settings2,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { save, setCurrency, setRegionalFormat, setTimeZone, type Company } from '@/lib/api';
import { changedFields } from '@/lib/changed-fields';
import { regionalFormat } from '@/lib/company-settings';
import type { DocumentSettings } from '@/lib/document-settings';
import { useResource } from '@/lib/hooks';
import { findSettings, settingsAddress, settingsGroups, settingsSection } from '@/lib/settings-sections';
import { timeZoneOptions } from '@/lib/time-zones';
import { AutomationSettings } from './automations';
import { BrandingSettings } from './branding-settings';
import { ChemicalSettings } from './chemicals';
import { ClientHubSettingsCard } from './client-hub-settings';
import {
  BusinessHoursFields,
  CompanyDetailsFields,
  companyDetailsPayload,
  CountryCurrencyFields,
  FormatFields,
  regionPayload,
} from './company-settings';
import { CustomFieldSettings } from './custom-fields';
import { DocumentSettingsCard } from './document-settings';
import { EmailDeliverabilitySettings } from './email-deliverability';
import { EmailReplyToSettings } from './email-reply-to';
import { EmailTemplateSettings } from './email-templates';
import { JobFollowUpSettings } from './job-follow-ups';
import { LegalDocumentsSettings } from './legal/legal-settings';
import { OnlinePaymentsSettings } from './online-payments';
import { PaymentTermsSettings } from './payment-terms';
import { AppointmentReminderSettingsPanel } from './reminders/appointment-reminders';
import { ReminderSettingsPanel } from './reminders/settings';
import { RequestFormSettings } from './request-forms';
import { StatementSettingsCard } from './statement-settings';
import { DefaultTaxField, TaxSettings } from './taxes';
import { Empty, ErrorMessage, Field, Form, Loading, SearchField, SectionTitle, UnsavedChanges, value } from './ui';
import type { PageProps } from './workspace';

const icons: Record<string, LucideIcon> = {
  company: Building2,
  region: Globe,
  branding: Palette,
  team: Users,
  requests: Inbox,
  'custom-fields': ListPlus,
  chemicals: FlaskConical,
  documents: FileCog,
  'payment-terms': Receipt,
  taxes: Percent,
  'online-payments': CreditCard,
  'client-hub': MonitorSmartphone,
  legal: Scale,
  email: MailCheck,
  'email-templates': Mail,
  reminders: BellRing,
  'appointment-reminders': CalendarClock,
  'follow-ups': MessageSquareHeart,
  automations: Zap,
};

/** Settings, for administrators: an overview with a search, and one page for each topic. */
export function Settings({ section, ...props }: PageProps & { section?: string }) {
  if (!section) return <SettingsOverview />;
  return (
    <SettingsFrame current={section}>
      <Topic {...props} section={section} />
    </SettingsFrame>
  );
}

function SettingsOverview() {
  const [search, setSearch] = useState('');
  const { groups, elsewhere } = findSettings(search);
  return (
    <div className="settings-overview">
      <SearchField value={search} onChange={setSearch} placeholder="Search settings…" />
      {!groups.length && !elsewhere.length && (
        <section className="card">
          <Empty title="No setting found" text="Try another word, such as tax, logo or reminder." />
        </section>
      )}
      {groups.map((group) => (
        <section key={group.name}>
          <h2>{group.name}</h2>
          <ul>
            {group.sections.map((item) => (
              <TopicLink
                key={item.key}
                href={settingsAddress(item.key)}
                icon={icons[item.key] ?? Settings2}
                name={item.name}
                description={item.description}
              />
            ))}
          </ul>
        </section>
      ))}
      {elsewhere.length > 0 && (
        <section>
          <h2>On other pages</h2>
          <ul>
            {elsewhere.map((item) => (
              <TopicLink
                key={item.href}
                href={item.href}
                icon={Settings2}
                name={item.name}
                description={item.description}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function TopicLink({
  href,
  icon: Icon,
  name,
  description,
}: {
  href: string;
  icon: LucideIcon;
  name: string;
  description: string;
}) {
  return (
    <li>
      <Link href={href} className="settings-topic">
        <Icon size={19} aria-hidden="true" />
        <span>
          <strong>{name}</strong>
          <small>{description}</small>
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </li>
  );
}

/** One topic with the list of all topics beside it; on a phone the header leads back to the list. */
export function SettingsFrame({ current, children }: { current: string; children: ReactNode }) {
  return (
    <div className="settings-frame">
      <nav className="settings-menu" aria-label="Settings">
        {settingsGroups.map((group) => (
          <div key={group.name}>
            <h2>{group.name}</h2>
            <ul>
              {group.sections.map((item) => (
                <li key={item.key}>
                  <Link href={settingsAddress(item.key)} aria-current={item.key === current ? 'page' : undefined}>
                    {item.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="settings-content">
        <UnsavedChanges>{children}</UnsavedChanges>
      </div>
    </div>
  );
}

/** The topics that show fields of the company record; the others load what they need themselves. */
const companyTopics = ['company', 'region', 'branding', 'documents', 'taxes', 'client-hub'];

function Topic({ section, refresh, notify }: PageProps & { section: string }) {
  if (companyTopics.includes(section)) return <CompanyTopic section={section} refresh={refresh} notify={notify} />;
  switch (section) {
    case 'requests':
      return <RequestFormSettings notify={notify} refresh={refresh} />;
    case 'custom-fields':
      return <CustomFieldSettings notify={notify} />;
    case 'chemicals':
      return <ChemicalSettings notify={notify} />;
    case 'payment-terms':
      return (
        <>
          <PaymentTermsSettings notify={notify} />
          <StatementSettingsCard notify={notify} />
        </>
      );
    case 'online-payments':
      return <OnlinePaymentsSettings notify={notify} />;
    case 'legal':
      return <LegalDocumentsSettings refresh={refresh} notify={notify} />;
    case 'email':
      return (
        <>
          <EmailReplyToSettings notify={notify} />
          <EmailDeliverabilitySettings notify={notify} />
        </>
      );
    case 'email-templates':
      return <EmailTemplateSettings notify={notify} />;
    case 'reminders':
      return <ReminderSettingsPanel refresh={refresh} notify={notify} />;
    case 'appointment-reminders':
      return <AppointmentReminderSettingsPanel refresh={refresh} notify={notify} />;
    case 'follow-ups':
      return <JobFollowUpSettings notify={notify} />;
    case 'automations':
      return <AutomationSettings notify={notify} />;
    default:
      return null;
  }
}

type SettingsCompany = Company & { timeZone?: string };

function CompanyTopic({ section, refresh, notify }: Pick<PageProps, 'refresh' | 'notify'> & { section: string }) {
  const resource = useResource<SettingsCompany>('settings', refresh);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  const company = resource.data;
  if (!company) return <Empty />;
  if (section === 'company') return <CompanyDetails company={company} notify={notify} />;
  if (section === 'region') return <Region company={company} refresh={refresh} notify={notify} />;
  if (section === 'branding') return <BrandingSettings company={company} notify={notify} />;
  if (section === 'client-hub') return <ClientHubSettingsCard company={company} notify={notify} />;
  if (section === 'taxes')
    return (
      <>
        <DefaultTax company={company} notify={notify} />
        <TaxSettings canEdit notify={notify} />
      </>
    );
  return (
    <>
      <DocumentSettingsCard company={company as Partial<DocumentSettings>} notify={notify} />
      <QuoteDisclaimer company={company} notify={notify} />
    </>
  );
}

/** Saves only the fields that differ from what the form showed, so that a change made elsewhere meanwhile stays. */
function useCompanyChanges(company: SettingsCompany) {
  const opened = useRef(company);
  return async (fields: Record<string, unknown>) => {
    const changes = changedFields(fields, opened.current as Record<string, unknown>);
    if (Object.keys(changes).length) await save('settings', changes, 'PATCH');
    opened.current = { ...opened.current, ...changes } as SettingsCompany;
  };
}
type CompanyFormProps = { company: SettingsCompany; notify: (message: string) => void };

function CompanyDetails({ company, notify }: CompanyFormProps) {
  const saveChanges = useCompanyChanges(company);
  return (
    <section className="card">
      <SectionTitle
        title="Company details"
        description="How your business is named and reached on quotes, invoices, emails and in the client hub."
      />
      <Form
        submitLabel="Save company details"
        onSubmit={async (data) => {
          await saveChanges({
            name: value(data, 'name'),
            email: value(data, 'email'),
            phone: value(data, 'phone'),
            address: value(data, 'address'),
            ...companyDetailsPayload(data),
          });
          notify('Company details saved.');
        }}
      >
        <Field label="Company name" required>
          <input name="name" defaultValue={company.name} required />
        </Field>
        <div className="form-row">
          <Field label="Company email">
            <input name="email" type="email" defaultValue={company.email} />
          </Field>
          <Field label="Phone">
            <input name="phone" type="tel" defaultValue={company.phone} />
          </Field>
        </div>
        <Field label="Business address">
          <textarea name="address" rows={3} defaultValue={company.address} />
        </Field>
        <CompanyDetailsFields company={company} />
      </Form>
    </section>
  );
}

function Region({ company, refresh, notify }: CompanyFormProps & { refresh: number }) {
  const saveChanges = useCompanyChanges(company);
  const timeSettings = useResource<{ version: number; weekStartsOn: number }>('time-settings', refresh);
  // A field that appears later would reset or move what is being typed.
  if (timeSettings.loading && !timeSettings.data) return <Loading />;
  return (
    <section className="card">
      <SectionTitle
        title="Region and hours"
        description="Every date, time and amount in the app and on documents follows these settings."
      />
      <Form
        submitLabel="Save region and hours"
        onSubmit={async (data) => {
          await saveChanges({
            currency: value(data, 'currency'),
            ...(value(data, 'country') ? { country: value(data, 'country') } : {}),
            timeZone: value(data, 'timeZone'),
            ...regionPayload(data),
          });
          const weekStartsOn = Number(value(data, 'weekStartsOn'));
          if (timeSettings.data && value(data, 'weekStartsOn') && weekStartsOn !== timeSettings.data.weekStartsOn)
            await save('time-settings', { version: timeSettings.data.version, weekStartsOn }, 'PATCH');
          setRegionalFormat(
            regionalFormat({
              dateFormat: value(data, 'dateFormat') || null,
              timeFormat: value(data, 'timeFormat') || null,
            }),
          );
          setCurrency(value(data, 'currency'));
          setTimeZone(value(data, 'timeZone'));
          notify('Region and hours saved.');
        }}
      >
        <CountryCurrencyFields company={company}>
          <Field label="Time zone" hint="Type a city or region, such as New_York or Kolkata.">
            <input
              name="timeZone"
              list="company-time-zones"
              defaultValue={company.timeZone || 'America/New_York'}
              autoComplete="off"
              required
            />
          </Field>
        </CountryCurrencyFields>
        <datalist id="company-time-zones">
          {timeZoneOptions(company.timeZone).map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <FormatFields company={company} weekStartsOn={timeSettings.data?.weekStartsOn} />
        <BusinessHoursFields company={company} />
      </Form>
    </section>
  );
}

function DefaultTax({ company, notify }: CompanyFormProps) {
  const saveChanges = useCompanyChanges(company);
  return (
    <section className="card">
      <SectionTitle title="Default tax" />
      <Form
        submitLabel="Save default tax"
        onSubmit={async (data) => {
          await saveChanges(
            value(data, 'defaultTax')
              ? { defaultTaxId: value(data, 'defaultTax') }
              : { defaultTaxId: null, taxBps: Math.round(Number(value(data, 'tax')) * 100) },
          );
          notify('Default tax saved.');
        }}
      >
        <DefaultTaxField key={company.defaultTaxId ?? 'custom'} company={company} />
      </Form>
    </section>
  );
}

function QuoteDisclaimer({ company, notify }: CompanyFormProps) {
  const saveChanges = useCompanyChanges(company);
  return (
    <section className="card">
      <SectionTitle title="Quote contract or disclaimer" />
      <Form
        submitLabel="Save quote disclaimer"
        onSubmit={async (data) => {
          await saveChanges({ quoteDisclaimer: String(data.get('quoteDisclaimer') || '').trim() || null });
          notify('Quote disclaimer saved.');
        }}
      >
        <Field
          label="Text on new quotes"
          hint="Each quote can change it. It is printed at the bottom of the quote PDF and shown in the client hub."
        >
          <textarea name="quoteDisclaimer" rows={4} maxLength={5000} defaultValue={company.quoteDisclaimer ?? ''} />
        </Field>
      </Form>
    </section>
  );
}

/** The heading of the page, for the header and the browser tab. */
export const settingsTitle = (page: string, id?: string) =>
  page === 'team' ? 'Team' : id ? settingsSection(id)?.name : 'Settings';
