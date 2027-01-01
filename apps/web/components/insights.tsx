'use client';
import Link from 'next/link';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  averageTrendBps,
  axisLabel,
  barHeights,
  daysText,
  funnelSteps,
  labelKind,
  methodPeriods,
  overviewPeriods,
  percentText,
  periodQuery,
  revenueRanges,
  trend,
  type Average,
  type Cashflow,
  type LeadConversion,
  type LeadSourceRevenue,
  type Overview,
  type Period,
  type Revenue,
  type RevenueRange,
} from '@/lib/insights';
import { dateLabel } from '@/lib/time-presentation';
import { ErrorMessage, Loading, SectionTitle, Select } from './ui';
import type { PageProps } from './workspace';
import { can } from '@/lib/permissions';
import { JobsSection, ProfitSection } from './insights-jobs';
import { RevenueHeatmapWidget } from './insights-heatmap';

type Resource<T> = { data: T | null; error: string; loading: boolean; reload: () => void };
const rangeText = (range: { from: string; to: string }) =>
  `${dateLabel(range.from, { year: 'numeric' })} – ${dateLabel(range.to, { year: 'numeric' })}`;
const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

function Widget<T>({
  title,
  description,
  action,
  resource,
  className = '',
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  resource: Resource<T>;
  className?: string;
  children: (data: T) => ReactNode;
}) {
  return (
    <section className={`card insight-card ${className}`}>
      <SectionTitle title={title} description={description} action={action} />
      {resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : resource.data ? (
        children(resource.data)
      ) : (
        <Loading />
      )}
    </section>
  );
}

function Trend({ bps, lowerIsBetter, title }: { bps: number | null; lowerIsBetter?: boolean; title?: string }) {
  const shown = trend(bps, lowerIsBetter);
  return (
    <span className={`insight-trend ${shown.tone}`} title={title}>
      {shown.text}
    </span>
  );
}

function Segmented({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [Period, string][];
  value: Period;
  onChange: (value: Period) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          className={key === value ? 'selected' : ''}
          aria-pressed={key === value}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const subjects = [
  { key: 'revenue', name: 'Revenue' },
  { key: 'profit', name: 'Profit' },
  { key: 'cashflow', name: 'Cashflow' },
  { key: 'leads', name: 'Lead conversion' },
  { key: 'jobs', name: 'Jobs' },
] as const;

/** For office users with Reports: the overview, and one subject at a time below it. */
export function Insights({ refresh, user }: PageProps) {
  const [subject, setSubject] = useState<(typeof subjects)[number]['key']>('revenue');
  // Profit needs job costing.
  const shown = subjects.filter((item) => item.key !== 'profit' || can(user, { switch: 'jobCosting' }));
  return (
    <div className="insights-page">
      <OverviewSection refresh={refresh} />
      <div className="history-tabs insight-subjects" role="group" aria-label="Subject">
        {shown.map((item) => (
          <button
            key={item.key}
            type="button"
            aria-pressed={subject === item.key}
            className={subject === item.key ? 'selected' : ''}
            onClick={() => setSubject(item.key)}
          >
            {item.name}
          </button>
        ))}
      </div>
      {subject === 'revenue' && (
        <>
          <div className="insight-grid two">
            <RevenueWidget refresh={refresh} />
            <LeadSourceWidget refresh={refresh} />
          </div>
          <RevenueHeatmapWidget refresh={refresh} />
        </>
      )}
      {subject === 'profit' && <ProfitSection refresh={refresh} />}
      {subject === 'cashflow' && <CashflowSection refresh={refresh} />}
      {subject === 'leads' && <LeadConversionSection refresh={refresh} />}
      {subject === 'jobs' && <JobsSection refresh={refresh} />}
    </div>
  );
}

function OverviewSection({ refresh }: { refresh: number }) {
  const [period, setPeriod] = useState<Period>('MONTH_TO_DATE');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = periodQuery(period, from, to);
  const resource = useResource<Overview>(query ? `insights/overview?${query}` : null, refresh);
  return (
    <section className="card insight-card">
      <SectionTitle
        title="Overview"
        description="New work coming in, against the same dates last year."
        action={<Segmented label="Overview period" options={overviewPeriods} value={period} onChange={setPeriod} />}
      />
      {period === 'CUSTOM' && (
        <div className="insight-range">
          <label>
            From{' '}
            <input
              type="date"
              aria-label="From"
              value={from}
              max={to || undefined}
              onChange={(event) => setFrom(event.target.value)}
            />
          </label>
          <label>
            To{' '}
            <input
              type="date"
              aria-label="To"
              value={to}
              min={from || undefined}
              onChange={(event) => setTo(event.target.value)}
            />
          </label>
        </div>
      )}
      {!query ? (
        <p className="muted">Choose both dates to see the overview.</p>
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !resource.data ? (
        <Loading />
      ) : (
        <>
          <div className="insight-metrics">
            {resource.data.metrics.map((metric) => (
              <Link href="/reports" className="insight-metric" key={metric.key}>
                <span>{metric.label}</span>
                <strong>{metric.value}</strong>
                <Trend bps={metric.trendBps} title={`${rangeText(resource.data!.previous)}: ${metric.previous}`} />
                <small>{metric.previous} the same dates last year</small>
              </Link>
            ))}
          </div>
          <p className="muted insight-note">
            {rangeText(resource.data)}, compared with {rangeText(resource.data.previous)}.
          </p>
        </>
      )}
    </section>
  );
}

function RevenueWidget({ refresh }: { refresh: number }) {
  const [range, setRange] = useState<RevenueRange>('THIS_YEAR');
  const resource = useResource<Revenue>(`insights/revenue?range=${range}`, refresh);
  return (
    <Widget
      title="Revenue"
      description="Sent invoices after discounts, before tax."
      resource={resource}
      action={
        <Select
          aria-label="Revenue range"
          value={range}
          onChange={(event) => setRange(event.target.value as RevenueRange)}
        >
          {revenueRanges.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </Select>
      }
    >
      {(data) => {
        const yearly = data.range === 'THIS_YEAR';
        const scale = barHeights(
          data.buckets.map((bucket) => bucket.revenueCents),
          yearly ? data.buckets.map((bucket) => bucket.previousYearCents ?? 0) : [],
        );
        const columns = { '--bars': data.buckets.length } as CSSProperties;
        const name = revenueRanges.find(([key]) => key === data.range)?.[1] ?? '';
        return (
          <>
            <div className="goal-figures">
              {yearly ? (
                <>
                  <strong>{money(data.yearToDateCents)}</strong>
                  <span>this year to date · {money(data.previousYearToDateCents)} last year to date</span>
                  <Trend bps={data.yearToDateTrendBps ?? null} />
                </>
              ) : (
                <>
                  <strong>{money(data.totalCents)}</strong>
                  <span>{name.toLowerCase()}</span>
                </>
              )}
            </div>
            <div
              className="insight-chart"
              style={columns}
              role="img"
              aria-label={`Revenue, ${name.toLowerCase()}: ${data.buckets.map((bucket) => `${axisLabel(bucket.start, data.range)} ${money(bucket.revenueCents)}`).join(', ')}`}
            >
              {data.buckets.map((bucket, index) => (
                <div
                  key={bucket.start}
                  className="insight-bar"
                  title={`${data.unit === 'WEEK' ? `Week of ${axisLabel(bucket.start, data.range)}` : bucket.label}: ${money(bucket.revenueCents)}${yearly ? ` · last year ${money(bucket.previousYearCents ?? 0)}` : ''}`}
                >
                  {yearly && <span className="previous" style={{ height: `${scale.others[index]}%` }} />}
                  <span style={{ height: `${scale.bars[index]}%` }} />
                </div>
              ))}
            </div>
            <div className="insight-chart-labels" style={columns} aria-hidden="true">
              {data.buckets.map((bucket, index) => {
                const kind = labelKind(index, data.buckets.length, data.range);
                return (
                  <small key={bucket.start} className={kind}>
                    {kind === 'none' ? '' : axisLabel(bucket.start, data.range)}
                  </small>
                );
              })}
            </div>
            <div className="insight-foot">
              {yearly ? (
                <div className="insight-legend">
                  <span>
                    <i />
                    This year
                  </span>
                  <span>
                    <i className="previous" />
                    Last year
                  </span>
                </div>
              ) : (
                <span />
              )}
              <Link className="text-link" href="/reports/invoices">
                View invoices report
                <ArrowRight size={15} />
              </Link>
            </div>
          </>
        );
      }}
    </Widget>
  );
}

function LeadSourceWidget({ refresh }: { refresh: number }) {
  const resource = useResource<LeadSourceRevenue>('insights/revenue-by-lead-source', refresh);
  return (
    <Widget
      title="Revenue by lead source"
      description="First invoices of leads created in the last 90 days."
      resource={resource}
    >
      {(data) =>
        data.sources.length ? (
          <>
            <div className="goal-figures">
              <strong>{money(data.totalCents)}</strong>
              <span>{rangeText(data)}</span>
            </div>
            <ul className="insight-shares">
              {data.sources.map((source) => (
                <li key={source.leadSourceId ?? 'none'}>
                  <div>
                    <span>{source.name}</span>
                    <b>{money(source.cents)}</b>
                  </div>
                  <div className="insight-share-bar">
                    <span style={{ width: `${source.shareBps / 100}%` }} />
                  </div>
                  <small>
                    {percentText(source.shareBps)} · {plural(source.leads, 'lead')}
                  </small>
                </li>
              ))}
            </ul>
            <div className="insight-foot">
              <span />
              <Link className="text-link" href="/reports/lead-sources">
                View lead source report
                <ArrowRight size={15} />
              </Link>
            </div>
          </>
        ) : (
          <p className="muted">
            No sent invoices yet for leads created since {dateLabel(data.from, { year: 'numeric' })}.
          </p>
        )
      }
    </Widget>
  );
}

function CashflowSection({ refresh }: { refresh: number }) {
  const [period, setPeriod] = useState<Period>('LAST_30_DAYS');
  const resource = useResource<Cashflow>(`insights/cashflow?period=${period}`, refresh);
  return (
    <div className="insight-grid four">
      <Widget title="Receivables" description="What clients owe across all time." resource={resource}>
        {(data) => (
          <>
            <div className="goal-figures">
              <strong>{money(data.receivables.totalCents)}</strong>
              <span>{plural(data.receivables.clients, 'client')} owing</span>
            </div>
            {!data.receivables.top ? null : data.receivables.top.length ? (
              <ul className="insight-list">
                {data.receivables.top.map((row) => (
                  <li key={row.clientId}>
                    <Link href={`/clients/${row.clientId}`}>{row.name}</Link>
                    <span>
                      <b>{money(row.balanceCents)}</b>
                      {row.lateCents > 0 && <small className="late">{money(row.lateCents)} late</small>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">No client owes anything.</p>
            )}
            {data.receivables.top && (
              <Link className="text-link" href="/reports/client-balances">
                View client balance summary
                <ArrowRight size={15} />
              </Link>
            )}
          </>
        )}
      </Widget>
      <Widget
        title="Projected income"
        description="Invoices due in the next 7 days, today included."
        resource={resource}
      >
        {(data) => (
          <>
            <div className="goal-figures">
              <strong>{money(data.projectedIncome.balanceCents)}</strong>
              <span>
                {plural(data.projectedIncome.invoices, 'invoice')} due {dateLabel(data.projectedIncome.from)} –{' '}
                {dateLabel(data.projectedIncome.to)}
              </span>
            </div>
            <Link className="text-link" href="/reports/receivables">
              View projected income
              <ArrowRight size={15} />
            </Link>
          </>
        )}
      </Widget>
      <Widget
        title="Invoice payment time"
        description="From sent to paid in full, for invoices paid in the last 30 days."
        resource={resource}
      >
        {(data) => (
          <>
            <AverageFigure
              average={data.paymentTime}
              count={plural(data.paymentTime.invoices, 'invoice')}
              previousCount={plural(data.paymentTime.previousInvoices, 'invoice')}
            />
            <ul className="insight-list" aria-label="By client type">
              {(
                [
                  ['Residential', data.paymentTime.residential],
                  ['Commercial', data.paymentTime.commercial],
                ] as const
              ).map(([label, time]) => (
                <li key={label}>
                  <span>
                    {label} <small className="muted">({plural(time.invoices, 'invoice')})</small>
                  </span>
                  <span>
                    <b>{daysText(time.averageDays)}</b>
                    <Trend
                      bps={averageTrendBps(time)}
                      lowerIsBetter
                      title={`The 30 days before: ${daysText(time.previousAverageDays)}`}
                    />
                  </span>
                </li>
              ))}
            </ul>
            <p className="muted">Commercial clients use their company name as the primary name.</p>
          </>
        )}
      </Widget>
      <Widget title="Payment methods" description="Payments and deposits received." resource={resource}>
        {(data) => (
          <>
            <Segmented label="Payment methods period" options={methodPeriods} value={period} onChange={setPeriod} />
            <div className="goal-figures">
              <strong>{money(data.paymentMethods.collectedCents)}</strong>
              <span>{rangeText(data.paymentMethods)}</span>
            </div>
            {data.paymentMethods.methods.length ? (
              <ul className="insight-shares">
                {data.paymentMethods.methods.map((method) => (
                  <li key={method.method}>
                    <div>
                      <span>{method.label}</span>
                      <b>{money(method.cents)}</b>
                    </div>
                    <div className="insight-share-bar">
                      <span style={{ width: `${method.shareBps / 100}%` }} />
                    </div>
                    <small>{percentText(method.shareBps)}</small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing received in this period.</p>
            )}
          </>
        )}
      </Widget>
    </div>
  );
}

function AverageFigure({ average, count, previousCount }: { average: Average; count: string; previousCount: string }) {
  return (
    <>
      <div className="goal-figures">
        <strong>{daysText(average.averageDays)}</strong>
        <Trend
          bps={averageTrendBps(average)}
          lowerIsBetter
          title={`The 30 days before: ${daysText(average.previousAverageDays)}`}
        />
      </div>
      <p className="muted">
        {average.averageDays === null ? 'None in the last 30 days.' : `Average of ${count} in the last 30 days.`} The 30
        days before: {daysText(average.previousAverageDays)}
        {average.previousAverageDays === null ? '' : ` (${previousCount})`}.
      </p>
    </>
  );
}

function LeadConversionSection({ refresh }: { refresh: number }) {
  const resource = useResource<LeadConversion>('insights/lead-conversion', refresh);
  return (
    <div className="insight-grid three">
      <Widget
        title="Lead conversion time"
        description="From lead to client: a quote approved, a job created or an invoice sent."
        resource={resource}
      >
        {(data) => (
          <AverageFigure
            average={data.conversionTime}
            count={plural(data.conversionTime.clients, 'client')}
            previousCount={plural(data.conversionTime.previousClients, 'client')}
          />
        )}
      </Widget>
      <Widget
        title="Quote approval time"
        description="From sending a quote to its approval or conversion."
        resource={resource}
      >
        {(data) => (
          <AverageFigure
            average={data.quoteApprovalTime}
            count={plural(data.quoteApprovalTime.quotes, 'quote')}
            previousCount={plural(data.quoteApprovalTime.previousQuotes, 'quote')}
          />
        )}
      </Widget>
      <Widget title="Lead funnel" description="Leads created in the last 90 days." resource={resource}>
        {(data) => (
          <ul className="insight-shares">
            {funnelSteps(data.funnel).map((step) => (
              <li key={step.key}>
                <div>
                  <span>{step.label}</span>
                  <b>{step.count}</b>
                </div>
                <div className="insight-share-bar">
                  <span style={{ width: `${step.shareBps / 100}%` }} />
                </div>
                <small>{percentText(step.shareBps)} of leads</small>
              </li>
            ))}
          </ul>
        )}
      </Widget>
    </div>
  );
}
