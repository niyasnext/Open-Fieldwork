'use client';
import Link from 'next/link';
import { ArrowRight, ChevronRight, MapPin } from 'lucide-react';
import { activityHref, activityText, isNews } from '@/lib/activity';
import { companyDateKey, date, money, time, type Audit, type Visit, visitTime } from '@/lib/api';
import { visitDays } from '@/lib/home';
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

/** Home: the next visits by day, what waits for the office, and for those who may see it, money and news. */
export function Dashboard({ refresh, user }: PageProps) {
  const resource = useResource<DashboardData>('dashboard', refresh);
  if (resource.loading && !resource.data) return <Loading />;
  if (resource.error) return <ErrorMessage message={resource.error} retry={resource.reload} />;
  if (!resource.data) return <Empty />;
  const { stats, upcomingVisits, recentActivity, revenueByMonth } = resource.data;
  // With client access at NAME_ADDRESS there is no job page; their visits open from the schedule.
  const jobsOff = nameAndAddressOnly(user);
  const office = user.role !== 'FIELD' && !jobsOff;
  const maximum = Math.max(1, ...revenueByMonth.map((month) => month.amountCents));
  const days = visitDays(upcomingVisits, companyDateKey(new Date()), companyDateKey);
  const news = recentActivity.filter(isNews).slice(0, 5);
  // The API leaves out figures from areas that are off for this user.
  const waiting = [
    {
      title: 'Bookings to approve',
      value: stats.requestsNeedingApproval || undefined,
      href: '/requests?status=NEEDS_APPROVAL',
    },
    { title: 'Open requests', value: stats.requests, href: '/requests' },
    { title: 'Quotes awaiting an answer', value: stats.quotes, href: '/quotes?status=AWAITING_RESPONSE' },
    { title: 'Active jobs', value: stats.activeJobs, href: '/jobs' },
    { title: 'Jobs to invoice', value: stats.requiresInvoicingJobs, href: '/invoicing' },
    {
      title: 'Unpaid invoices',
      value: stats.outstandingCents === undefined ? undefined : money(stats.outstandingCents),
      href: '/invoices',
    },
  ].filter((item) => item.value !== undefined);
  return (
    <>
      <div className={`home-grid${office ? '' : ' single'}`}>
        <section className="card home-visits">
          <SectionTitle
            title={user.role === 'FIELD' || jobsOff ? 'Your visits' : 'Visits'}
            action={
              <Link className="text-link" href="/schedule">
                Schedule
                <ArrowRight size={15} />
              </Link>
            }
          />
          {days.map((day) => (
            <div key={day.key} className={`home-day${day.key === 'late' ? ' late' : ''}`}>
              <h3>{day.name ?? date(day.visits[0]?.startAt, { weekday: 'long', month: 'short', day: 'numeric' })}</h3>
              {day.visits.length ? (
                <ul>
                  {day.visits.map((visit) => {
                    const team = visit.assignments
                      ?.map((item) => item.user?.name)
                      .filter(Boolean)
                      .join(', ');
                    return (
                      <li key={visit.id}>
                        <Link href={jobsOff ? '/schedule' : `/jobs/${visit.jobId}`} className="home-visit">
                          <time dateTime={visit.startAt ?? undefined}>
                            {day.key === 'late'
                              ? date(visit.startAt, { month: 'short', day: 'numeric' })
                              : visitTime(visit)}
                          </time>
                          <span className="home-visit-body">
                            <strong>{visit.job?.title || visit.title || 'Visit'}</strong>
                            <span>{visit.job?.client?.name}</span>
                            {visit.job?.property?.address && (
                              <small>
                                <MapPin size={13} aria-hidden="true" />
                                {visit.job.property.address}
                              </small>
                            )}
                          </span>
                          <span className="home-visit-side">
                            {visit.status !== 'SCHEDULED' && <Badge status={visit.status} />}
                            {user.role !== 'FIELD' && <small>{team || 'Nobody assigned'}</small>}
                          </span>
                          <ChevronRight size={17} aria-hidden="true" />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">No visits today.</p>
              )}
            </div>
          ))}
        </section>
        {office && waiting.length > 0 && (
          <section className="card home-waiting">
            <SectionTitle title="Open work" />
            <ul>
              {waiting.map((item) => (
                <li key={item.title}>
                  <Link href={item.href}>
                    <span>{item.title}</span>
                    <b>{item.value}</b>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {office && (
        <div className="home-grid lower">
          {stats.collectedCents !== undefined && (
            <section className="card">
              <SectionTitle
                title="Money received"
                description={`${money(revenueByMonth.reduce((total, month) => total + month.amountCents, 0))} in the months shown`}
                action={
                  <Link className="text-link" href="/payments">
                    Payments
                    <ArrowRight size={15} />
                  </Link>
                }
              />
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
                <p className="muted">Payments you record appear here by month.</p>
              )}
            </section>
          )}
          <section className="card">
            <SectionTitle
              title="Recent activity"
              action={
                user.role === 'ADMIN' && (
                  <Link className="text-link" href="/audit">
                    View all
                    <ArrowRight size={15} />
                  </Link>
                )
              }
            />
            {news.length ? (
              <ul className="home-news">
                {news.map((item) => {
                  const alert = profitAlertActivity(item);
                  const href = activityHref(item);
                  return (
                    <li key={item.id}>
                      {href ? <Link href={href}>{activityText(item)}</Link> : <span>{activityText(item)}</span>}
                      <small>
                        {alert
                          ? `${alert.detail} · Automatic check`
                          : item.user?.name || item.actor?.name || 'Your team'}{' '}
                        · {date(item.createdAt, { month: 'short', day: 'numeric' })}, {time(item.createdAt)}
                      </small>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">What your team does appears here.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
