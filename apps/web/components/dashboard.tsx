'use client';
import Link from 'next/link';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  ChevronRight,
  FileText,
  Leaf,
  MapPin,
  Receipt,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { date, humanize, money, time, type Audit, type Visit, visitTime } from '@/lib/api';
import { profitAlertActivity } from '@/lib/profit-alerts';
import { useResource } from '@/lib/hooks';
import { nameAndAddressOnly } from '@/lib/permissions';
import { Badge, Empty, ErrorMessage, Loading, SectionTitle } from './ui';
import type { PageProps } from './workspace';

type DashboardData = {
  stats: {
    requiresInvoicingJobs?: number;
    dueInvoicingReminders?: number;
    clients?: number;
    requests?: number;
    requestsNeedingApproval?: number;
    quotes?: number;
    activeJobs?: number;
    scheduledVisits?: number;
    outstandingCents?: number;
    collectedCents?: number;
  };
  upcomingVisits: Visit[];
  recentActivity: Audit[];
  revenueByMonth: { month: string; amountCents: number }[];
};

export function Dashboard({ refresh, user }: PageProps) {
  const resource = useResource<DashboardData>('dashboard', refresh);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  if (!resource.data) return <Empty />;
  const { stats, upcomingVisits, recentActivity, revenueByMonth } = resource.data;
  // With client access at NAME_ADDRESS there is no job page; their visits open from the schedule.
  const jobsOff = nameAndAddressOnly(user);
  const metrics = [
    // The API leaves out figures from areas that are off for this user.
    ...(stats.activeJobs !== undefined
      ? [
          {
            label: 'Active jobs',
            value: stats.activeJobs,
            detail: 'Work currently in progress',
            icon: BriefcaseBusiness,
            href: '/jobs',
            tone: 'green',
          },
        ]
      : []),
    ...(stats.scheduledVisits !== undefined
      ? [
          {
            label: 'Scheduled visits',
            value: stats.scheduledVisits,
            detail: 'Your team’s upcoming work',
            icon: CalendarDays,
            href: '/schedule',
            tone: 'blue',
          },
        ]
      : []),
    ...(stats.outstandingCents !== undefined
      ? [
          {
            label: 'Awaiting payment',
            value: money(stats.outstandingCents),
            detail: 'Outstanding invoice balance',
            icon: Wallet,
            href: '/invoices',
            tone: 'amber',
          },
        ]
      : []),
    ...(stats.collectedCents !== undefined
      ? [
          {
            label: 'Payments collected',
            value: money(stats.collectedCents),
            detail: 'Recorded payments to date',
            icon: TrendingUp,
            href: '/reports',
            tone: 'purple',
          },
        ]
      : []),
  ];
  const maximum = Math.max(1, ...revenueByMonth.map((month) => month.amountCents));
  return (
    <>
      <div className="welcome-banner">
        <div className="welcome-banner-copy">
          <span className="banner-icon">
            <Leaf size={21} />
          </span>
          <div>
            <strong>A fresh perspective on your workday.</strong>
            <p>
              You have{' '}
              {stats.activeJobs !== undefined
                ? `${stats.activeJobs} active ${stats.activeJobs === 1 ? 'job' : 'jobs'} and `
                : ''}
              {stats.scheduledVisits || 0} scheduled {(stats.scheduledVisits || 0) === 1 ? 'visit' : 'visits'}. Let’s
              make it a good one.
            </p>
          </div>
        </div>
        <Link href="/schedule">
          View schedule
          <ArrowUpRight size={17} />
        </Link>
      </div>
      <div className="metric-grid">
        {metrics.map((metric) => (
          <Link href={metric.href} className="metric-card" key={metric.label}>
            <div className="metric-top">
              <span>{metric.label}</span>
              <span className={`metric-icon ${metric.tone}`}>
                <metric.icon size={19} />
              </span>
            </div>
            <strong>{metric.value}</strong>
            <div className="metric-bottom">
              <small>{metric.detail}</small>
              <ArrowUpRight size={16} />
            </div>
          </Link>
        ))}
      </div>
      <div className="dashboard-grid">
        <section className="card schedule-panel">
          <SectionTitle
            title="Coming up next"
            description="A clear view of what’s on the calendar."
            action={
              <Link className="text-link" href="/schedule">
                Full schedule
                <ArrowRight size={15} />
              </Link>
            }
          />
          {upcomingVisits.length ? (
            <div className="upcoming-list">
              {upcomingVisits.slice(0, 5).map((visit, index) => (
                <Link href={jobsOff ? '/schedule' : `/jobs/${visit.jobId}`} className="upcoming-row" key={visit.id}>
                  <div className="upcoming-time">
                    <strong>{visitTime(visit)}</strong>
                    <span>{date(visit.startAt, { month: 'short', day: 'numeric' })}</span>
                  </div>
                  <span className={`visit-line line-${index % 3}`} />
                  <div className="upcoming-body">
                    <strong>{visit.job?.title || visit.title || 'Service visit'}</strong>
                    <span>{visit.job?.client?.name || 'View job details'}</span>
                    {visit.job?.property?.address && (
                      <small>
                        <MapPin size={12} />
                        {visit.job.property.address}
                      </small>
                    )}
                  </div>
                  <div className="upcoming-side">
                    <Badge status={visit.status} />
                    <span>
                      {visit.assignments
                        ?.map((item) => item.user?.name)
                        .filter(Boolean)
                        .join(', ') || 'Unassigned'}
                    </span>
                  </div>
                  <ChevronRight size={17} />
                </Link>
              ))}
            </div>
          ) : (
            <Empty
              title="Make room for great work"
              text="Schedule a job visit and it will appear here."
              action={
                <Link href="/jobs" className="button secondary">
                  View jobs
                  <ArrowRight size={15} />
                </Link>
              }
            />
          )}
        </section>
        {!jobsOff && (
          <section className="card workflow-panel">
            <SectionTitle title="Keep work moving" description="From the first hello to the final payment." />
            <div className="workflow-list">
              {[
                {
                  title: 'New requests',
                  subtitle: stats.requestsNeedingApproval
                    ? `${stats.requestsNeedingApproval} ${stats.requestsNeedingApproval === 1 ? 'booking needs' : 'bookings need'} approval`
                    : 'Find your next opportunity',
                  count: stats.requests,
                  icon: ArrowDownLeft,
                  href: stats.requestsNeedingApproval ? '/requests?status=NEEDS_APPROVAL' : '/requests',
                  tone: 'blue',
                },
                {
                  title: 'Quotes',
                  subtitle: 'Turn estimates into booked work',
                  count: stats.quotes,
                  icon: FileText,
                  href: '/quotes',
                  tone: 'purple',
                },
                {
                  title: 'To invoice',
                  subtitle: `${stats.dueInvoicingReminders ?? 0} internal reminders due`,
                  count: stats.requiresInvoicingJobs,
                  icon: Receipt,
                  href: '/invoicing',
                  tone: 'amber',
                },
                {
                  title: 'Active jobs',
                  subtitle: 'Deliver work you’re proud of',
                  count: stats.activeJobs,
                  icon: BriefcaseBusiness,
                  href: '/jobs',
                  tone: 'green',
                },
                {
                  title: 'Client relationships',
                  subtitle: 'The people behind your business',
                  count: stats.clients,
                  icon: Users,
                  href: '/clients',
                  tone: 'amber',
                },
              ]
                .filter((item) => item.count !== undefined)
                .map((item) => (
                  <Link href={item.href} key={item.title}>
                    <span className={`metric-icon ${item.tone}`}>
                      <item.icon size={19} />
                    </span>
                    <div>
                      <strong>{item.title}</strong>
                      <small>{item.subtitle}</small>
                    </div>
                    <b>{item.count}</b>
                    <ChevronRight size={16} />
                  </Link>
                ))}
            </div>
          </section>
        )}
      </div>
      <div className="dashboard-grid lower-grid">
        {stats.collectedCents !== undefined && (
          <section className="card">
            <SectionTitle
              title="Revenue overview"
              description="Payments recorded by month."
              action={
                <Link className="text-link" href="/reports">
                  View reports
                  <ArrowRight size={15} />
                </Link>
              }
            />
            <div className="chart-total">
              <strong>{money(revenueByMonth.reduce((total, month) => total + month.amountCents, 0))}</strong>
              <span>collected across displayed months</span>
            </div>
            {revenueByMonth.length ? (
              <div
                className="bar-chart"
                role="img"
                aria-label={`Monthly recorded payments: ${revenueByMonth.map((month) => `${month.month}: ${money(month.amountCents)}`).join(', ')}`}
              >
                <div className="chart-gridlines">
                  <span />
                  <span />
                  <span />
                  <span />
                </div>
                {revenueByMonth.map((month) => (
                  <div className="bar-column" key={month.month}>
                    <div className="bar-value">{money(month.amountCents)}</div>
                    <div
                      className="bar"
                      style={{
                        height: `${Math.max(month.amountCents > 0 ? 5 : 1, (month.amountCents / maximum) * 100)}%`,
                      }}
                    />
                    <span>
                      {new Date(`${month.month}-02T12:00:00`).toLocaleDateString(undefined, { month: 'short' })}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="Your story is still taking shape"
                text="Recorded payments will build your revenue picture here."
              />
            )}
          </section>
        )}
        {!jobsOff && (
          <section className="card">
            <SectionTitle
              title="Recent activity"
              description="The latest from across your workspace."
              action={
                user.role === 'ADMIN' && (
                  <Link className="text-link" href="/audit">
                    View all
                    <ArrowRight size={15} />
                  </Link>
                )
              }
            />
            {recentActivity.length ? (
              <div className="activity-list">
                {recentActivity.slice(0, 5).map((item) => {
                  const alert = profitAlertActivity(item);
                  return (
                    <div className="activity-row" key={item.id}>
                      <span className="activity-dot">
                        <Check size={12} />
                      </span>
                      <div>
                        <strong>{alert ? alert.title : humanize(item.action.replaceAll('.', ' '))}</strong>
                        <small>
                          {alert
                            ? `${alert.detail} · Automatic check`
                            : item.user?.name || item.actor?.name || 'Your team'}{' '}
                          · {date(item.createdAt, { month: 'short', day: 'numeric' })} at {time(item.createdAt)}
                        </small>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <Empty title="A clean slate" text="As your team works, recent activity will appear here." />
            )}
          </section>
        )}
      </div>
    </>
  );
}
