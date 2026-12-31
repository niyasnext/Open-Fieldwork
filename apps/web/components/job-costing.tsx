'use client';

import { useState } from 'react';
import { AlertTriangle, BellRing, Clock3 } from 'lucide-react';
import { calendarDate, money, save, type Work } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { costingSegments, headline, windowNote, type JobCosting } from '@/lib/job-costing';
import { alertInputBps, alertPercent, type ProfitAlertSetting } from '@/lib/profit-alerts';
import { Button, ErrorMessage, Field, Form, Loading, Modal, SectionTitle } from './ui';

/** The job's profit bar, for staff with job costing. Clients never see costs or profit. */
export function JobCostingCard({ job, refresh }: { job: Work; refresh: number }) {
  const [changed, setChanged] = useState(0);
  const [saved, setSaved] = useState<ProfitAlertSetting | null>(null);
  const resource = useResource<JobCosting>(`jobs/${job.id}/costing`, refresh + changed);
  const costing = resource.data;
  return (
    <section className="card job-costing">
      <SectionTitle
        title="Job costing"
        description="Internal: line item costs, labor and expenses against the job's price."
      />
      {resource.loading && !costing ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        costing && (
          <JobCostingBody
            costing={costing}
            saved={saved}
            onAlertSaved={(setting) => {
              setSaved(setting);
              setChanged((value) => value + 1);
            }}
          />
        )
      )}
    </section>
  );
}

function JobCostingBody({
  costing,
  saved,
  onAlertSaved,
}: {
  costing: JobCosting;
  saved: ProfitAlertSetting | null;
  onAlertSaved: (setting: ProfitAlertSetting) => void;
}) {
  const [editing, setEditing] = useState(false);
  const segments = costingSegments(costing);
  const top = headline(costing);
  const range =
    costing.fromDate && costing.toDate
      ? `${calendarDate(costing.fromDate, { month: 'short', day: 'numeric' })} – ${calendarDate(costing.toDate, { month: 'short', day: 'numeric' })}`
      : '';
  const rows: [string, number, string][] = [
    ['Total price', costing.revenueCents, 'before tax, after discounts'],
    ['Line item costs', -costing.lineItemCostCents, ''],
    ['Labor', -costing.laborCostCents, 'stopped timers'],
    ['Expenses', -costing.expenseCents, ''],
  ];
  // The alert covers one-off jobs only.
  const oneOff = costing.window === 'ALL_TIME';
  const alert = costing.profitAlert ?? null;
  return (
    <>
      <div className="costing-headline">
        <div>
          <small>{top.label}</small>
          <strong className={costing.profitCents < 0 ? 'loss' : undefined}>
            {top.value ?? money(costing.totalCostCents)}
          </strong>
        </div>
        <div>
          <small>Profit</small>
          <strong className={costing.profitCents < 0 ? 'loss' : undefined}>{money(costing.profitCents)}</strong>
        </div>
      </div>
      {alert?.below && alert.label && (
        <p className="costing-alert" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          {alert.label}
        </p>
      )}
      <div
        className="costing-bar"
        role="img"
        aria-label={`Line item costs ${money(costing.lineItemCostCents)}, labor ${money(costing.laborCostCents)}, expenses ${money(costing.expenseCents)}, profit ${money(costing.profitCents)}`}
      >
        <span className="items" style={{ width: `${segments.lineItems}%` }} />
        <span className="labor" style={{ width: `${segments.labor}%` }} />
        <span className="expenses" style={{ width: `${segments.expenses}%` }} />
        <span className="profit" style={{ width: `${segments.profit}%` }} />
      </div>
      <div className="costing-legend">
        <span>
          <i className="items" />
          Line items
        </span>
        <span>
          <i className="labor" />
          Labor
        </span>
        <span>
          <i className="expenses" />
          Expenses
        </span>
        <span>
          <i className="profit" />
          Profit
        </span>
      </div>
      <dl className="costing-rows">
        {rows.map(([label, cents, note]) => (
          <div key={label}>
            <dt>
              {label}
              {note && <small>{note}</small>}
            </dt>
            <dd>{cents < 0 ? `−${money(-cents)}` : money(cents)}</dd>
          </div>
        ))}
        <div className="costing-total">
          <dt>Profit</dt>
          <dd>{money(costing.profitCents)}</dd>
        </div>
      </dl>
      <p className="costing-note">
        {windowNote(costing, range)}
        {!costing.complete ? ' The job is still in progress, so this shows costs so far.' : ''}
      </p>
      {costing.runningTimers > 0 && (
        <p className="costing-note">
          <Clock3 size={13} /> {costing.runningTimers} running {costing.runningTimers === 1 ? 'timer is' : 'timers are'}{' '}
          not counted until stopped.
        </p>
      )}
      {oneOff && (
        <div className="costing-alert-setting">
          <span>
            {alert
              ? `Profit alert: ${alertPercent(alert.thresholdBps)} minimum margin, for all one-off jobs`
              : 'No profit alert. Set a minimum margin to flag one-off jobs that fall below it.'}
          </span>
          <Button variant="secondary" onClick={() => setEditing(true)}>
            <BellRing size={14} />
            {alert ? 'Change alert' : 'Set profit alert'}
          </Button>
        </div>
      )}
      {oneOff && saved && (
        <p className="costing-note" role="status">
          {saved.thresholdBps === null
            ? 'The profit alert is off.'
            : `Alert saved. ${saved.flaggedJobs} one-off ${saved.flaggedJobs === 1 ? 'job is' : 'jobs are'} below ${alertPercent(saved.thresholdBps)}.`}
        </p>
      )}
      {editing && (
        <ProfitAlertDialog
          current={alert?.thresholdBps ?? null}
          onClose={() => setEditing(false)}
          onSaved={(setting) => {
            setEditing(false);
            onAlertSaved(setting);
          }}
        />
      )}
    </>
  );
}

/** One account-wide alert; saving it checks every one-off job at once. */
function ProfitAlertDialog({
  current,
  onClose,
  onSaved,
}: {
  current: number | null;
  onClose: () => void;
  onSaved: (setting: ProfitAlertSetting) => void;
}) {
  const [turningOff, setTurningOff] = useState(false);
  return (
    <Modal
      title={current ? 'Change profit alert' : 'Set profit alert'}
      subtitle="One minimum profit margin for every one-off job. Jobs below it are flagged on the job, in Reports and in recent activity, and administrators get a daily summary email."
      onClose={onClose}
    >
      {turningOff ? (
        <Form
          submitLabel="Turn off alert"
          onCancel={() => setTurningOff(false)}
          onSubmit={async () =>
            onSaved(await save<ProfitAlertSetting>('settings/profit-alert', { thresholdBps: null }, 'PUT'))
          }
        >
          <p className="confirm-copy">
            Turn off the {alertPercent(current ?? 0)} profit alert? Jobs are no longer flagged and the daily summary
            stops. Job costs are not affected.
          </p>
        </Form>
      ) : (
        <Form
          submitLabel="Save alert"
          onCancel={onClose}
          onSubmit={async (form) => {
            const thresholdBps = alertInputBps(String(form.get('margin') || ''));
            if (!thresholdBps) throw new Error('Enter a margin between 0.01% and 100%, with at most two decimals.');
            onSaved(await save<ProfitAlertSetting>('settings/profit-alert', { thresholdBps }, 'PUT'));
          }}
        >
          <Field
            label="Minimum profit margin (%)"
            required
            hint="Profit as a share of the job's price, before tax and after discounts. Saving checks every one-off job now."
          >
            <input
              name="margin"
              inputMode="decimal"
              required
              defaultValue={current ? String(current / 100) : ''}
              placeholder="e.g. 30"
            />
          </Field>
          {current && (
            <button type="button" className="goal-remove" onClick={() => setTurningOff(true)}>
              Turn off the alert
            </button>
          )}
        </Form>
      )}
    </Modal>
  );
}
