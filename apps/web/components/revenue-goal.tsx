'use client';

import { useState } from 'react';
import { Target } from 'lucide-react';
import { amountField, money, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { chartScale, goalCents, monthLabels, progressLabel, type RevenueGoalOverview } from '@/lib/revenue-goals';
import { Button, ErrorMessage, Field, Form, Loading, Modal, SectionTitle } from './ui';

/** The annual revenue goal and progress on Business reports. */
export function RevenueGoalCard({ refresh }: { refresh: number }) {
  const [year, setYear] = useState<number | null>(null);
  const [changed, setChanged] = useState(0);
  const [managing, setManaging] = useState(false);
  const resource = useResource<RevenueGoalOverview>(`revenue-goals${year ? `?year=${year}` : ''}`, refresh + changed);
  const data = resource.data;
  if (resource.loading && !data)
    return (
      <section className="card revenue-goal-card">
        <Loading />
      </section>
    );
  if (resource.error || !data)
    return (
      <section className="card revenue-goal-card">
        <ErrorMessage message={resource.error || 'The revenue goal could not be loaded.'} retry={resource.reload} />
      </section>
    );
  const scale = chartScale(data.months, data.monthlyTargetCents);
  return (
    <section className="card revenue-goal-card">
      <SectionTitle
        title={`Revenue goal ${data.year}`}
        description="Sent invoices after discounts, before tax."
        action={
          <div className="action-group">
            <div className="segmented" role="group" aria-label="Goal year">
              {[data.years.current, data.years.next].map((item) => (
                <button
                  key={item}
                  type="button"
                  className={item === data.year ? 'selected' : ''}
                  aria-pressed={item === data.year}
                  onClick={() => setYear(item)}
                >
                  {item}
                </button>
              ))}
            </div>
            {data.canManage && (
              <Button variant="secondary" onClick={() => setManaging(true)}>
                <Target size={15} />
                {data.goal ? 'Manage goal' : 'Set goal'}
              </Button>
            )}
          </div>
        }
      />
      {data.goal && data.progressBps !== null ? (
        <>
          <div className="goal-figures">
            <strong>{money(data.revenueCents)}</strong>
            <span>
              of {money(data.goal.amountCents)} · {progressLabel(data.progressBps)}
            </span>
          </div>
          <div
            className="goal-progress"
            role="progressbar"
            aria-label={`Revenue goal ${data.year}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.min(100, Math.floor(data.progressBps / 100))}
            aria-valuetext={`${progressLabel(data.progressBps)} of the goal`}
          >
            <span style={{ width: `${Math.min(100, data.progressBps / 100)}%` }} />
          </div>
          <p className="muted goal-targets">
            Monthly target {money(data.monthlyTargetCents ?? 0)} · Weekly target {money(data.weeklyTargetCents ?? 0)}
          </p>
        </>
      ) : (
        <p className="muted">
          No revenue goal for {data.year}.{data.canManage ? ' Set one to track progress through the year.' : ''}{' '}
          {data.year - 1} revenue: {money(data.previousYearRevenueCents)}.
        </p>
      )}
      <div className="goal-chart" aria-label={`Revenue by month, ${data.year}`}>
        {scale.target !== null && (
          <div className="goal-target-line" style={{ bottom: `${scale.target}%` }} aria-hidden="true">
            <span>Monthly target</span>
          </div>
        )}
        {data.months.map((month, index) => (
          <div key={month.month} className="goal-bar" title={`${monthLabels[index]}: ${money(month.revenueCents)}`}>
            <span style={{ height: `${scale.bars[index]}%` }} />
          </div>
        ))}
      </div>
      <div className="goal-chart-labels" aria-hidden="true">
        {monthLabels.map((label) => (
          <small key={label}>{label}</small>
        ))}
      </div>
      {managing && (
        <ManageGoal
          data={data}
          onClose={() => setManaging(false)}
          onSaved={() => {
            setManaging(false);
            setChanged((value) => value + 1);
          }}
        />
      )}
    </section>
  );
}

function ManageGoal({
  data,
  onClose,
  onSaved,
}: {
  data: RevenueGoalOverview;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  return (
    <Modal
      title={`${data.goal ? 'Manage' : 'Set'} revenue goal ${data.year}`}
      subtitle="One goal per calendar year, for this year or next. Progress counts sent invoices after discounts, before tax."
      onClose={onClose}
    >
      {removing ? (
        <Form
          submitLabel="Remove goal"
          onCancel={() => setRemoving(false)}
          onSubmit={async () => {
            await save(`revenue-goals/${data.year}`, {}, 'DELETE');
            onSaved();
          }}
        >
          <p className="confirm-copy">
            Remove the {data.year} goal of {money(data.goal?.amountCents ?? 0)}? Revenue is not affected.
          </p>
        </Form>
      ) : (
        <Form
          submitLabel={data.goal ? 'Save goal' : 'Set goal'}
          onCancel={onClose}
          onSubmit={async (form) => {
            const amountCents = goalCents(String(form.get('amount') || ''));
            if (!amountCents) throw new Error('Enter a goal greater than zero, such as 250000 or 250,000.50.');
            await save(`revenue-goals/${data.year}`, { amountCents }, 'PUT');
            onSaved();
          }}
        >
          <Field
            label={`Revenue goal for ${data.year}`}
            required
            hint={`${data.year - 1} revenue: ${money(data.previousYearRevenueCents)}.`}
          >
            <input
              name="amount"
              inputMode="decimal"
              required
              defaultValue={data.goal ? amountField(data.goal.amountCents) : ''}
              placeholder="e.g. 250000"
            />
          </Field>
          {data.goal && (
            <button type="button" className="goal-remove" onClick={() => setRemoving(true)}>
              Remove this goal
            </button>
          )}
        </Form>
      )}
    </Modal>
  );
}
