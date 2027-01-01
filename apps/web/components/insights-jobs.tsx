'use client';
import Link from 'next/link';
import { useState, type CSSProperties } from 'react';
import { ArrowRight } from 'lucide-react';
import { money } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { barHeights, percentText, trend } from '@/lib/insights';
import {
  monthLabel,
  profitText,
  scheduledLabel,
  scheduledRanges,
  type JobAverage,
  type JobsInsight,
  type ProfitInsight,
  type ScheduledRange,
  type ScheduledValue,
} from '@/lib/insights-jobs';
import { ErrorMessage, Loading, SectionTitle, Select } from './ui';

type Resource<T> = { data: T | null; error: string; reload: () => void };
function Card<T>({
  title,
  description,
  action,
  resource,
  children,
  className = '',
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  resource: Resource<T>;
  children: (data: T) => React.ReactNode;
  className?: string;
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
function Chip({ bps, lowerIsBetter }: { bps: number | null; lowerIsBetter?: boolean }) {
  const shown = trend(bps, lowerIsBetter);
  return <span className={`insight-trend ${shown.tone}`}>{shown.text}</span>;
}

/** Jobs. */
export function JobsSection({ refresh }: { refresh: number }) {
  const [range, setRange] = useState<ScheduledRange>('NEXT_4_WEEKS');
  const scheduled = useResource<ScheduledValue>(`insights/scheduled-value?range=${range}`, refresh);
  const jobs = useResource<JobsInsight>('insights/jobs', refresh);
  return (
    <>
      <div className="insight-grid two">
        <Card
          title="Scheduled job value"
          description="Booked work by visit start, before tax and discounts."
          resource={scheduled}
          action={
            <Select
              aria-label="Scheduled job value range"
              value={range}
              onChange={(event) => setRange(event.target.value as ScheduledRange)}
            >
              {scheduledRanges.map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
            </Select>
          }
        >
          {(data) => {
            const scale = barHeights(data.buckets.map((bucket) => bucket.cents)),
              columns = { '--bars': data.buckets.length } as CSSProperties;
            return (
              <>
                <div className="goal-figures">
                  <strong>{money(data.totalCents)}</strong>
                  <span>booked · average week (last 4 weeks) {money(data.averageWeeklyCents)}</span>
                </div>
                <div
                  className="insight-chart"
                  style={columns}
                  role="img"
                  aria-label={`Scheduled job value: ${data.buckets.map((bucket) => `${scheduledLabel(bucket, data.unit)} ${money(bucket.cents)}`).join(', ')}`}
                >
                  {data.buckets.map((bucket, index) => (
                    <div
                      key={bucket.start}
                      className="insight-bar"
                      title={`${scheduledLabel(bucket, data.unit)}: ${money(bucket.cents)}`}
                    >
                      <span style={{ height: `${scale.bars[index]}%` }} />
                    </div>
                  ))}
                </div>
                <div className="insight-chart-labels" style={columns} aria-hidden="true">
                  {data.buckets.map((bucket, index) => (
                    <small key={bucket.start} className={data.unit === 'DAY' && index % 2 ? 'minor' : 'major'}>
                      {scheduledLabel(bucket, data.unit)}
                    </small>
                  ))}
                </div>
                <p className="muted">
                  One-off jobs, per-visit recurring jobs by visit and fixed-price recurring jobs by invoicing reminder
                  date.
                </p>
              </>
            );
          }}
        </Card>
        <Card title="Recurring vs one-off" description="Visits that started in the last 30 days." resource={jobs}>
          {(data) => {
            const { oneOff, recurring, recurringShareBps } = data.recurringVsOneOff;
            return (
              <>
                <ul className="insight-shares">
                  {[
                    ['One-off', oneOff, recurringShareBps === null ? 0 : 10000 - recurringShareBps],
                    ['Recurring', recurring, recurringShareBps ?? 0],
                  ].map(([label, row, share]) => {
                    const kind = row as { visits: number; cents: number };
                    return (
                      <li key={label as string}>
                        <div>
                          <span>{label as string}</span>
                          <b>{money(kind.cents)}</b>
                        </div>
                        <div className="insight-share-bar">
                          <span style={{ width: `${(share as number) / 100}%` }} />
                        </div>
                        <small>
                          {kind.visits} {kind.visits === 1 ? 'visit' : 'visits'} · {percentText(share as number)}
                        </small>
                      </li>
                    );
                  })}
                </ul>
                <Link className="text-link" href="/reports/visits">
                  View visits report
                  <ArrowRight size={15} />
                </Link>
              </>
            );
          }}
        </Card>
      </div>
      <div className="insight-grid three">
        <Card
          title="Average job value"
          description="Jobs with work in the last 30 days, against the 30 days before."
          resource={jobs}
        >
          {(data) => (
            <ul className="insight-list">
              {(
                [
                  ['One-off jobs', data.averageJobValue.oneOff],
                  ['Recurring jobs', data.averageJobValue.recurring],
                ] as [string, JobAverage][]
              ).map(([label, row]) => (
                <li key={label}>
                  <span>
                    {label} <small className="muted">({row.jobs})</small>
                  </span>
                  <span>
                    <b>{row.averageCents === null ? '—' : money(row.averageCents)}</b>
                    <Chip bps={row.trendBps} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Monthly recurring job value" description="Recurring work completed last month." resource={jobs}>
          {(data) => (
            <>
              <div className="goal-figures">
                <strong>{money(data.monthlyRecurringValue.cents)}</strong>
                <Chip bps={data.monthlyRecurringValue.trendBps} />
              </div>
              <p className="muted">
                {monthLabel(data.monthlyRecurringValue.month)}, against{' '}
                {money(data.monthlyRecurringValue.previousCents)} in{' '}
                {monthLabel(data.monthlyRecurringValue.previousMonth)}.
              </p>
              <Link className="text-link" href="/reports/recurring-jobs">
                View recurring jobs report
                <ArrowRight size={15} />
              </Link>
            </>
          )}
        </Card>
        <Card title="Top performing team members" description="Visit value in the last 30 days." resource={jobs}>
          {(data) =>
            !data.topPerformers.shown ? (
              <p className="muted">Shown once the account has at least three active users.</p>
            ) : data.topPerformers.rows.length ? (
              <>
                <ol className="insight-list top-performers">
                  {data.topPerformers.rows.map((row) => (
                    <li key={row.userId}>
                      <span>{row.name}</span>
                      <span>
                        <b>{money(row.cents)}</b>
                        <small className="muted">
                          {row.visits} {row.visits === 1 ? 'visit' : 'visits'}
                        </small>
                      </span>
                    </li>
                  ))}
                </ol>
                <Link className="text-link" href="/reports/team-productivity">
                  View team productivity
                  <ArrowRight size={15} />
                </Link>
              </>
            ) : (
              <p className="muted">No visits in the last 30 days.</p>
            )
          }
        </Card>
      </div>
    </>
  );
}

/** Profit and loss, for users with job costing. */
export function ProfitSection({ refresh }: { refresh: number }) {
  const [view, setView] = useState<'COMPLETED' | 'ACTIVE'>('COMPLETED');
  const resource = useResource<ProfitInsight>(`insights/profit?view=${view}`, refresh);
  return (
    <Card
      title="Recent one-off jobs"
      description={view === 'COMPLETED' ? 'Completed jobs with their profit.' : 'Active jobs with their costs so far.'}
      resource={resource}
      action={
        <div className="segmented" role="group" aria-label="Recent jobs">
          {(['COMPLETED', 'ACTIVE'] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={view === key ? 'selected' : ''}
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {key === 'COMPLETED' ? 'Completed' : 'Active'}
            </button>
          ))}
        </div>
      }
    >
      {(data) =>
        data.rows.length ? (
          <>
            <ul className="insight-list profit-list">
              {data.rows.map((row) => (
                <li key={row.jobId} className={row.alert?.below ? 'below-alert' : undefined}>
                  <div className="profit-job">
                    <Link href={`/jobs/${row.jobId}`}>
                      #{row.jobNumber} {row.title}
                    </Link>
                    <small className="muted">{row.clientName}</small>
                  </div>
                  <span>
                    {view === 'COMPLETED' ? (
                      <>
                        <b>{profitText(row) || '—'}</b>
                        <small className={row.alert?.below ? 'late' : 'muted'}>
                          {row.alert?.below ? row.alert.label : `${money(row.profitCents)} profit`}
                        </small>
                      </>
                    ) : (
                      <>
                        <b>{money(row.costCents)}</b>
                        <small className="muted">costs so far</small>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {data.profitAlertBps === null && view === 'COMPLETED' && (
              <p className="muted">Set a profit margin alert in job costing to highlight jobs below it.</p>
            )}
          </>
        ) : (
          <p className="muted">
            {view === 'COMPLETED'
              ? 'No one-off jobs completed in the last year.'
              : 'No active one-off jobs from the last year.'}
          </p>
        )
      }
    </Card>
  );
}
