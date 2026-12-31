'use client';
import { ClientHubSettingsCard } from './client-hub-settings';
import { LegalDocumentsSettings } from './legal/legal-settings';
import { OnlinePaymentsSettings } from './online-payments';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Clock3, DollarSign, Download, ShieldCheck, TrendingUp, Wallet } from 'lucide-react';
import { alertPercent, alertRows, profitAlertActivity, reportAlertText } from '@/lib/profit-alerts';
import {
  date,
  humanize,
  money,
  save,
  time,
  setCurrency,
  setRegionalFormat,
  setTimeZone,
  type Audit,
  type Company,
} from '@/lib/api';
import { regionalFormat } from '@/lib/company-settings';
import { BrandingSettings } from './branding-settings';
import { DocumentSettingsCard } from './document-settings';
import { PaymentTermsSettings } from './payment-terms';
import { StatementSettingsCard } from './statement-settings';
import type { DocumentSettings } from '@/lib/document-settings';
import { ChemicalSettings } from './chemicals';
import { AutomationSettings } from './automations';
import { RequestFormSettings } from './request-forms';
import { CustomFieldSettings } from './custom-fields';
import { EmailTemplateSettings } from './email-templates';
import { JobFollowUpReportCard, JobFollowUpSettings } from './job-follow-ups';
import { EmailReplyToSettings } from './email-reply-to';
import { EmailDeliverabilitySettings } from './email-deliverability';
import { RevenueGoalCard } from './revenue-goal';
import { TaxationReportCard } from './taxation-report';
import { ClientBalanceCard } from './reports/client-balance';
import { ClientCommunicationsCard } from './reports/client-communications';
import { ReengagementCard } from './reports/client-reengagement';
import { ClientsReportCard } from './reports/clients';
import { ContactInfoCard } from './reports/contact-info';
import { DeleteLogCard } from './reports/delete-log';
import { InvoicesReportCard } from './reports/invoices';
import { LeadSourceCard } from './reports/lead-sources';
import { OneOffJobsReportCard } from './reports/one-off-jobs';
import { ProductsReportCard } from './reports/products';
import { QuotesReportCard } from './reports/quotes';
import { ReceivablesCard } from './reports/receivables';
import { RecurringJobsReportCard } from './reports/recurring-jobs';
import { RequestsReportCard } from './reports/requests';
import { SalespersonPerformanceCard } from './reports/salesperson-performance';
import { TeamProductivityCard } from './reports/team-productivity';
import { TimesheetsReportCard } from './reports/timesheets';
import { TransactionsCard } from './reports/transactions';
import { VisitsReportCard } from './reports/visits';
import {
  BusinessHoursFields,
  CompanyDetailsFields,
  companyDetailsPayload,
  CountryCurrencyFields,
} from './company-settings';
import { DefaultTaxField, TaxSettings } from './taxes';
import { useResource } from '@/lib/hooks';
import { changedFields } from '@/lib/changed-fields';
import { timeZoneOptions } from '@/lib/time-zones';
import { Button, Empty, ErrorMessage, Field, Form, Loading, SearchField, SectionTitle, value } from './ui';
import type { PageProps } from './workspace';
import { Operations } from './operations';
import { Catalog } from './catalog';
import { ReminderSettingsPanel } from './reminders/settings';
import { AppointmentReminderSettingsPanel } from './reminders/appointment-reminders';

export function Administration(props: PageProps & { page: string }) {
  if (props.page === 'settings') return <Settings {...props} />;
  if (props.page === 'reports') return <Reports {...props} />;
  if (props.page === 'audit') return <AuditLog {...props} />;
  if (props.page === 'products') return <Catalog {...props} />;
  return <Operations {...props} />;
}

function Settings({ refresh, notify, user }: PageProps) {
  const resource = useResource<Company & { timeZone?: string }>('settings', refresh);
  const timeSettings = useResource<{ version: number; weekStartsOn: number }>('time-settings', refresh);
  // The settings as the form shows them; only fields that differ from them are saved.
  const opened = useRef<Company | null>(null);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  if (!resource.data) return <Empty />;
  const company = resource.data;
  opened.current ??= company;
  return (
    <>
      <div className="settings-grid">
        <section className="card">
          <SectionTitle title="Company profile" description="The details that identify your business." />
          <Form
            submitLabel="Save company settings"
            onSubmit={async (data) => {
              const changes = changedFields(
                {
                  name: value(data, 'name'),
                  email: value(data, 'email'),
                  phone: value(data, 'phone'),
                  address: value(data, 'address'),
                  currency: value(data, 'currency'),
                  ...(value(data, 'country') ? { country: value(data, 'country') } : {}),
                  timeZone: value(data, 'timeZone'),
                  ...(value(data, 'defaultTax')
                    ? { defaultTaxId: value(data, 'defaultTax') }
                    : { defaultTaxId: null, taxBps: Math.round(Number(value(data, 'tax')) * 100) }),
                  quoteDisclaimer: String(data.get('quoteDisclaimer') || '').trim() || null,
                  ...companyDetailsPayload(data),
                },
                opened.current ?? {},
              );
              if (Object.keys(changes).length) await save('settings', changes, 'PATCH');
              opened.current = { ...company, ...opened.current, ...changes } as Company;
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
              notify('Company settings updated.');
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
            <CompanyDetailsFields
              key={timeSettings.data ? 'week' : 'loading'}
              company={company}
              weekStartsOn={timeSettings.data?.weekStartsOn}
            />
            <CountryCurrencyFields company={company}>
              <DefaultTaxField key={company.defaultTaxId ?? 'custom'} company={company} />
            </CountryCurrencyFields>
            <Field label="Company time zone" hint="Type a city or region to search, such as New_York or Kolkata.">
              <input
                name="timeZone"
                list="company-time-zones"
                defaultValue={company.timeZone || 'America/New_York'}
                autoComplete="off"
                required
              />
            </Field>
            <datalist id="company-time-zones">
              {timeZoneOptions(company.timeZone).map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
            <p className="muted settings-moved">
              Where quote replies and new request notices go is set in Email replies and notifications.
            </p>
            <Field
              label="Default quote contract / disclaimer"
              hint="New quotes start with this text; each quote can change it. It is printed at the bottom of the quote PDF and shown in the client portal."
            >
              <textarea name="quoteDisclaimer" rows={4} maxLength={5000} defaultValue={company.quoteDisclaimer ?? ''} />
            </Field>
            <BusinessHoursFields company={company} />
          </Form>
        </section>
        <aside>
          <section className="card settings-note">
            <span className="square-icon">
              <ShieldCheck size={24} />
            </span>
            <h2>Your company. Your workspace.</h2>
            <p>Manage access to your business through your team’s assigned roles.</p>
            <Link href="/team" className="text-link">
              Manage your team
              <ArrowRight size={16} />
            </Link>
            <div className="divider" />
            <h3>Activity is recorded</h3>
            <p>Company changes and business actions are recorded in your activity log.</p>
            <Link href="/audit" className="text-link">
              View activity
              <ArrowRight size={16} />
            </Link>
          </section>
        </aside>
      </div>
      {user.role === 'ADMIN' && <BrandingSettings company={company} notify={notify} />}
      {user.role === 'ADMIN' && <DocumentSettingsCard company={company as Partial<DocumentSettings>} notify={notify} />}
      {user.role === 'ADMIN' && <PaymentTermsSettings notify={notify} />}
      {user.role === 'ADMIN' && <StatementSettingsCard notify={notify} />}
      {user.role === 'ADMIN' && <ClientHubSettingsCard company={company} notify={notify} />}
      {user.role === 'ADMIN' && <LegalDocumentsSettings refresh={refresh} notify={notify} />}
      {user.role === 'ADMIN' && <OnlinePaymentsSettings notify={notify} />}
      {user.role === 'ADMIN' && <CustomFieldSettings notify={notify} />}
      <TaxSettings canEdit={user.role === 'ADMIN'} notify={notify} />
      {user.role === 'ADMIN' && <ChemicalSettings notify={notify} />}
      {user.role === 'ADMIN' && <RequestFormSettings notify={notify} refresh={refresh} />}
      {user.role === 'ADMIN' && <AutomationSettings notify={notify} />}
      {user.role === 'ADMIN' && <EmailTemplateSettings notify={notify} />}
      {user.role === 'ADMIN' && <JobFollowUpSettings notify={notify} />}
      <EmailReplyToSettings notify={notify} />
      {user.role === 'ADMIN' && <EmailDeliverabilitySettings notify={notify} />}
      <ReminderSettingsPanel refresh={refresh} notify={notify} />
      <AppointmentReminderSettingsPanel refresh={refresh} notify={notify} />
    </>
  );
}

type ReportsData = {
  /** true when job costs and profit were left out for this user. */ jobCostingHidden?: boolean;
  badDebt: {
    id: string;
    number: number;
    clientName: string;
    totalCents: number;
    paidCents: number;
    badDebtCents: number;
    badDebtAt: string | null;
  }[];
  totals: {
    revenueCents: number;
    receivedCents: number;
    outstandingCents: number;
    overdueCents: number;
    badDebtCents: number;
    expenseCents: number;
    laborCostCents: number;
    materialCostCents: number;
    profitCents: number;
  };
  jobs: {
    id: string;
    number: number;
    title: string;
    clientName: string;
    revenueCents: number;
    expenseCents: number;
    laborCostCents: number;
    materialCostCents: number;
    profitCents: number;
    /** Set while the job is below the profit alert. */ profitAlert?: {
      marginBps: number;
      thresholdBps: number;
      label: string;
    } | null;
  }[];
  profitAlertBps?: number | null;
  invoiceAging: { currentCents: number; days1to30Cents: number; days31to60Cents: number; days61plusCents: number };
};

function Reports({ refresh }: PageProps) {
  const resource = useResource<ReportsData>('reports', refresh);
  const [belowOnly, setBelowOnly] = useState(false);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  if (!resource.data) return <Empty />;
  const report = resource.data;
  const { totals, invoiceAging } = report;
  const aging = [
    { label: 'Current', value: invoiceAging.currentCents, tone: 'green' },
    { label: '1–30 days overdue', value: invoiceAging.days1to30Cents, tone: 'amber' },
    { label: '31–60 days overdue', value: invoiceAging.days31to60Cents, tone: 'orange' },
    { label: '61+ days overdue', value: invoiceAging.days61plusCents, tone: 'red' },
  ];
  const maximum = Math.max(1, ...aging.map((item) => item.value));
  // A warning column and a filter for jobs below the profit alert.
  const alertOn = typeof report.profitAlertBps === 'number';
  const shown = alertRows(report.jobs, alertOn && belowOnly);
  const flaggedCount = report.jobs.filter((job) => job.profitAlert).length;
  function exportCsv() {
    const rows = [
      [
        'Job',
        'Client',
        'Revenue',
        'Expenses',
        'Labor cost',
        'Material cost',
        'Profit',
        ...(alertOn ? ['Profit alert'] : []),
      ],
      ...shown.map((job) => [
        job.title,
        job.clientName,
        job.revenueCents / 100,
        job.expenseCents / 100,
        job.laborCostCents / 100,
        job.materialCostCents / 100,
        job.profitCents / 100,
        ...(alertOn ? [job.profitAlert?.label ?? ''] : []),
      ]),
    ];
    const csv = rows
      .map((row) =>
        row
          .map(
            (cell) =>
              `"${String(cell)
                .replaceAll('"', '""')
                .replace(/^[=+@-]/, "'")}"`,
          )
          .join(','),
      )
      .join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'open-fieldwork-job-profitability.csv';
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <>
      <RevenueGoalCard refresh={refresh} />
      <div className="metric-grid">
        {[
          { label: 'Invoiced revenue', value: totals.revenueCents, icon: DollarSign, tone: 'green' },
          { label: 'Payments received', value: totals.receivedCents, icon: Wallet, tone: 'blue' },
          { label: 'Outstanding', value: totals.outstandingCents, icon: Clock3, tone: 'amber' },
          ...(report.jobCostingHidden
            ? []
            : [{ label: 'Job profit', value: totals.profitCents, icon: TrendingUp, tone: 'purple' }]),
        ].map((metric) => (
          <div className="metric-card" key={metric.label}>
            <div className="metric-top">
              <span>{metric.label}</span>
              <span className={`metric-icon ${metric.tone}`}>
                <metric.icon size={20} />
              </span>
            </div>
            <strong>{money(metric.value)}</strong>
            <div className="metric-bottom">
              <small>All time · your company</small>
            </div>
          </div>
        ))}
      </div>
      <div className="dashboard-grid">
        <section className="card">
          <SectionTitle title="Invoice aging" description="Unpaid balances, grouped by time overdue." />
          <div className="aging-chart">
            {aging.map((item) => (
              <div className="aging-row" key={item.label}>
                <div>
                  <span>{item.label}</span>
                  <strong>{money(item.value)}</strong>
                </div>
                <div className="aging-track">
                  <span className={item.tone} style={{ width: `${(item.value / maximum) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </section>
        <section className="card table-card">
          <div className="section-title padded">
            <div>
              <h2>Bad debt</h2>
              <p>
                {money(totals.badDebtCents)} written off as uncollectible; excluded from outstanding and aging, and
                subtracted from profit.
              </p>
            </div>
          </div>
          {report.badDebt.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Invoice</th>
                    <th scope="col">Client</th>
                    <th scope="col" className="numeric">
                      Paid
                    </th>
                    <th scope="col" className="numeric">
                      Written off
                    </th>
                    <th scope="col">Closed</th>
                  </tr>
                </thead>
                <tbody>
                  {report.badDebt.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link href={`/invoices/${row.id}`}>
                          <strong>#{row.number}</strong>
                        </Link>
                      </td>
                      <td>{row.clientName}</td>
                      <td className="numeric">{money(row.paidCents)}</td>
                      <td className="numeric">{money(row.badDebtCents)}</td>
                      <td>{date(row.badDebtAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="No bad debt" text="Invoices closed as bad debt appear here." />
          )}
        </section>
        <section className="card">
          <SectionTitle title="The cost of doing great work" description="Costs recorded against your jobs." />
          <div className="cost-breakdown">
            <div>
              <span>Expenses</span>
              <strong>{money(totals.expenseCents)}</strong>
            </div>
            <div>
              <span>Labor</span>
              <strong>{money(totals.laborCostCents)}</strong>
            </div>
            <div>
              <span>Products & materials</span>
              <strong>{money(totals.materialCostCents)}</strong>
            </div>
            <div className="cost-total">
              <span>Total recorded costs</span>
              <strong>{money(totals.expenseCents + totals.laborCostCents + totals.materialCostCents)}</strong>
            </div>
          </div>
        </section>
      </div>
      <TaxationReportCard refresh={refresh} />
      <InvoicesReportCard refresh={refresh} />
      <ClientBalanceCard refresh={refresh} />
      <ReceivablesCard refresh={refresh} />
      <TransactionsCard refresh={refresh} />
      <ProductsReportCard refresh={refresh} />
      <LeadSourceCard refresh={refresh} />
      <QuotesReportCard refresh={refresh} />
      <RequestsReportCard refresh={refresh} />
      <VisitsReportCard refresh={refresh} />
      <OneOffJobsReportCard refresh={refresh} />
      <RecurringJobsReportCard refresh={refresh} />
      <ClientsReportCard refresh={refresh} />
      <ContactInfoCard refresh={refresh} />
      <ClientCommunicationsCard refresh={refresh} />
      <JobFollowUpReportCard refresh={refresh} />
      <TeamProductivityCard refresh={refresh} />
      <SalespersonPerformanceCard refresh={refresh} />
      <TimesheetsReportCard refresh={refresh} />
      <ReengagementCard refresh={refresh} />
      <DeleteLogCard refresh={refresh} />
      <section className="card table-card">
        <div className="section-title padded">
          <div>
            <h2>Job profitability</h2>
            <p>
              Understand the work behind your numbers.
              {alertOn
                ? ` Profit alert: ${alertPercent(report.profitAlertBps!)} minimum margin on one-off jobs (job costing basis).`
                : ''}
            </p>
          </div>
          <div className="action-group">
            {alertOn && (
              <label className="report-filter">
                <input type="checkbox" checked={belowOnly} onChange={(event) => setBelowOnly(event.target.checked)} />
                Below profit alert only ({flaggedCount})
              </label>
            )}
            <Button variant="secondary" onClick={exportCsv} disabled={!shown.length}>
              <Download size={16} />
              Export CSV
            </Button>
          </div>
        </div>
        {shown.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Job</th>
                  <th scope="col">Client</th>
                  <th scope="col" className="numeric">
                    Revenue
                  </th>
                  <th scope="col" className="numeric">
                    Expenses
                  </th>
                  <th scope="col" className="numeric">
                    Labor
                  </th>
                  <th scope="col" className="numeric">
                    Materials
                  </th>
                  <th scope="col" className="numeric">
                    Profit
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((job) => (
                  <tr key={job.id}>
                    <td>
                      <Link className="record-link" href={`/jobs/${job.id}`}>
                        <strong>{job.title}</strong>
                        <small>Job #{job.number}</small>
                      </Link>
                      {alertOn && job.profitAlert && (
                        <span className="report-alert" title={job.profitAlert.label}>
                          <AlertTriangle size={12} aria-hidden="true" />
                          <span className="sr-only">Profit alert: {job.profitAlert.label}</span>
                          <span aria-hidden="true">{reportAlertText(job.profitAlert)}</span>
                        </span>
                      )}
                    </td>
                    <td>{job.clientName}</td>
                    <td className="numeric">{money(job.revenueCents)}</td>
                    <td className="numeric">{money(job.expenseCents)}</td>
                    <td className="numeric">{money(job.laborCostCents)}</td>
                    <td className="numeric">{money(job.materialCostCents)}</td>
                    <td className={`numeric strong ${job.profitCents < 0 ? 'negative' : 'positive'}`}>
                      {money(job.profitCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : alertOn && belowOnly && report.jobs.length ? (
          <Empty title="No jobs below the alert" text="Every one-off job is at or above your minimum profit margin." />
        ) : report.jobCostingHidden ? (
          <Empty
            title="Job costing is not included"
            text="Your permissions do not include job costs and profit. An administrator can turn on Job costing."
          />
        ) : (
          <Empty
            title="Your next job is a new insight"
            text="Create jobs and record costs to see profitability here."
          />
        )}
      </section>
      <div className="info-note">
        <ShieldCheck size={18} />
        <span>
          Figures reflect recorded invoices, payments, expenses, time, and line item costs. External accounting and
          payment processor data are not included.
        </span>
      </div>
    </>
  );
}

function AuditLog({ refresh }: PageProps) {
  const resource = useResource<Audit[]>('audit', refresh);
  const [search, setSearch] = useState('');
  const items = (resource.data || []).filter((item) =>
    `${item.action} ${item.entityType} ${item.user?.name || item.actor?.name}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <section className="card table-card">
      <div className="table-toolbar">
        <h2>Company activity</h2>
        <SearchField value={search} onChange={setSearch} placeholder="Search activity…" />
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : items.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Action</th>
                <th scope="col">Team member</th>
                <th scope="col">Record type</th>
                <th scope="col">Date & time</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{profitAlertActivity(item)?.title ?? humanize(item.action.replaceAll('.', ' '))}</strong>
                    {profitAlertActivity(item) && <small className="muted"> {profitAlertActivity(item)!.detail}</small>}
                  </td>
                  <td>
                    {item.user?.name || item.actor?.name || (profitAlertActivity(item) ? 'Automatic check' : 'System')}
                  </td>
                  <td>{humanize(item.entityType || 'Company')}</td>
                  <td>
                    {date(item.createdAt)} <span className="muted">{time(item.createdAt)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          title={search ? 'No matching activity' : 'No activity yet'}
          text="Changes made by your team will be recorded here."
        />
      )}
      <div className="table-footer">{items.length} events shown</div>
    </section>
  );
}
