'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronRight, Download } from 'lucide-react';
import { alertPercent, alertRows, reportAlertText } from '@/lib/profit-alerts';
import { date, money } from '@/lib/api';
import { csvFile } from '@/lib/csv';
import { useResource } from '@/lib/hooks';
import { can } from '@/lib/permissions';
import { findReports, reportTopic } from '@/lib/report-list';
import { JobFollowUpReportCard } from '../job-follow-ups';
import { RevenueGoalCard } from '../revenue-goal';
import { TaxationReportCard } from '../taxation-report';
import { ClientBalanceCard } from './client-balance';
import { ClientCommunicationsCard } from './client-communications';
import { ReengagementCard } from './client-reengagement';
import { ClientsReportCard } from './clients';
import { ContactInfoCard } from './contact-info';
import { DeleteLogCard } from './delete-log';
import { InvoicesReportCard } from './invoices';
import { LeadSourceCard } from './lead-sources';
import { OneOffJobsReportCard } from './one-off-jobs';
import { ProductsReportCard } from './products';
import { QuotesReportCard } from './quotes';
import { ReceivablesCard } from './receivables';
import { RecurringJobsReportCard } from './recurring-jobs';
import { RequestsReportCard } from './requests';
import { SalespersonPerformanceCard } from './salesperson-performance';
import { TeamProductivityCard } from './team-productivity';
import { TimesheetsReportCard } from './timesheets';
import { TransactionsCard } from './transactions';
import { VisitsReportCard } from './visits';
import { Button, Empty, ErrorMessage, Loading, SearchField, SectionTitle, Select } from '../ui';
import type { PageProps } from '../workspace';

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

const cards: Record<string, (props: { refresh: number }) => ReactNode> = {
  invoices: InvoicesReportCard,
  receivables: ReceivablesCard,
  aging: AgingReport,
  'client-balances': ClientBalanceCard,
  transactions: TransactionsCard,
  taxation: TaxationReportCard,
  'job-profitability': ProfitReport,
  visits: VisitsReportCard,
  'one-off-jobs': OneOffJobsReportCard,
  'recurring-jobs': RecurringJobsReportCard,
  products: ProductsReportCard,
  'lead-sources': LeadSourceCard,
  requests: RequestsReportCard,
  quotes: QuotesReportCard,
  'salesperson-performance': SalespersonPerformanceCard,
  clients: ClientsReportCard,
  'contact-info': ContactInfoCard,
  'client-reengagement': ReengagementCard,
  'client-communications': ClientCommunicationsCard,
  'job-follow-ups': JobFollowUpReportCard,
  'team-productivity': TeamProductivityCard,
  timesheets: TimesheetsReportCard,
  'delete-log': DeleteLogCard,
};

/** The list of reports by subject, or one report with its own address. */
export function Reports({ refresh, user, report }: PageProps & { report?: string }) {
  const router = useRouter();
  const groups = findReports(user);
  if (!report) return <ReportsOverview refresh={refresh} user={user} />;
  const Card = groups.some((group) => group.reports.some((item) => item.key === report)) ? cards[report] : undefined;
  if (!Card)
    return (
      <section className="card">
        <Empty
          title={reportTopic(report) ? 'This report is not part of your permissions' : 'This report does not exist'}
          text={
            reportTopic(report)
              ? 'An administrator can change what you see in Team.'
              : 'The address may be mistyped or out of date.'
          }
          action={
            <Link className="button secondary" href="/reports">
              All reports
            </Link>
          }
        />
      </section>
    );
  return (
    <div className="report-page">
      <div className="report-switch">
        <Select aria-label="Report" value={report} onChange={(event) => router.push(`/reports/${event.target.value}`)}>
          {groups.map((group) => (
            <optgroup key={group.name} label={group.name}>
              {group.reports.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.name}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </div>
      <Card refresh={refresh} />
    </div>
  );
}

function ReportsOverview({ refresh, user }: Pick<PageProps, 'refresh' | 'user'>) {
  const [search, setSearch] = useState('');
  const groups = findReports(user, search);
  const totals = can(user, { area: 'jobs', level: 'VIEW' }) && can(user, { area: 'invoices', level: 'VIEW' });
  return (
    <>
      {totals && <Totals refresh={refresh} />}
      <div className="settings-overview report-overview">
        <SearchField value={search} onChange={setSearch} placeholder="Search reports…" />
        {!groups.length && (
          <section className="card">
            <Empty title="No report found" text="Try another word, such as tax, hours or late." />
          </section>
        )}
        {groups.map((group) => (
          <section key={group.name}>
            <h2>{group.name}</h2>
            <ul>
              {group.reports.map((item) => (
                <li key={item.key}>
                  <Link href={`/reports/${item.key}`} className="settings-topic">
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.description}</small>
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!search && <RevenueGoalCard refresh={refresh} />}
      </div>
    </>
  );
}

/** The figures of the whole company since the start. */
function Totals({ refresh }: { refresh: number }) {
  const resource = useResource<ReportsData>('reports', refresh);
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  const totals = resource.data?.totals;
  return (
    <div className="summary-strip" aria-label="All time">
      {[
        { label: 'Invoiced, all time', value: totals?.revenueCents },
        { label: 'Received', value: totals?.receivedCents },
        { label: 'Outstanding', value: totals?.outstandingCents },
        ...(resource.data?.jobCostingHidden ? [] : [{ label: 'Job profit', value: totals?.profitCents }]),
      ].map((item) => (
        <div key={item.label}>
          <div>
            <small>{item.label}</small>
            <strong>{item.value === undefined ? '—' : money(item.value)}</strong>
          </div>
        </div>
      ))}
    </div>
  );
}

function AgingReport({ refresh }: { refresh: number }) {
  const resource = useResource<ReportsData>('reports', refresh);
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
  return (
    <div className="report-stack">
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
    </div>
  );
}

function ProfitReport({ refresh }: { refresh: number }) {
  const resource = useResource<ReportsData>('reports', refresh);
  const [belowOnly, setBelowOnly] = useState(false);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  if (!resource.data) return <Empty />;
  const report = resource.data;
  const { totals } = report;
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
    const url = URL.createObjectURL(new Blob([csvFile(rows)], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'open-fieldwork-job-profitability.csv';
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="report-stack">
      <section className="card table-card">
        <div className="section-title padded">
          <div>
            <h2>Job profitability</h2>
            <p>
              {alertOn
                ? `Profit alert: ${alertPercent(report.profitAlertBps!)} minimum margin on one-off jobs (job costing basis).`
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
          <Empty title="No jobs yet" text="Jobs with their revenue and costs appear here." />
        )}
      </section>
      {!report.jobCostingHidden && (
        <section className="card">
          <SectionTitle title="Recorded costs" description="All jobs together." />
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
      )}
    </div>
  );
}
