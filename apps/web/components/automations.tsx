'use client';

import { useState } from 'react';
import { History, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { date, save, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  actionText,
  conditionText,
  draftOf,
  emptyDraft,
  newCondition,
  ruleBody,
  runLabel,
  runsText,
  statusLabel,
  timings,
  triggers,
  type Condition,
  type Draft,
  type Entity,
  type Options,
  type Rule,
  type Run,
} from '@/lib/automations';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle } from './ui';
import { mailVia } from '@/lib/mail-delivery';

type AutomationList = { rules: Rule[]; options: Options };

/** Settings → Automations, for administrators. */
export function AutomationSettings({ notify }: { notify: (message: string) => void }) {
  const [changed, setChanged] = useState(0);
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [history, setHistory] = useState<Rule | null>(null);
  const resource = useResource<AutomationList>('automations', changed);
  const done = (message: string) => {
    setEditing(null);
    setChanged((value) => value + 1);
    notify(message);
  };
  const toggle = async (rule: Rule) => {
    try {
      await save(`automations/${rule.id}/${rule.active ? 'deactivate' : 'activate'}`, {});
      done(rule.active ? 'Automation deactivated' : 'Automation activated');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The automation could not be changed.');
    }
  };
  if (resource.loading && !resource.data)
    return (
      <section className="card">
        <Loading />
      </section>
    );
  if (resource.error || !resource.data)
    return (
      <section className="card">
        <ErrorMessage message={resource.error || 'Automations could not be loaded.'} retry={resource.reload} />
      </section>
    );
  const { rules, options } = resource.data;
  return (
    <section className="card automation-settings">
      <SectionTitle
        title="Automations"
        description="When this happens, and only if the conditions hold, then do this. Rules act on new events only; they never reach back to earlier quotes or invoices."
        action={
          <Button variant="secondary" onClick={() => setEditing('new')}>
            <Plus size={14} />
            New automation
          </Button>
        }
      />
      {rules.length ? (
        <ul className="settings-list automation-list">
          {rules.map((rule) => (
            <li key={rule.id} className={rule.active ? '' : 'inactive'}>
              <div>
                <strong>{rule.title}</strong>
                <span className={`automation-state ${rule.active ? 'on' : 'off'}`}>
                  {rule.active ? 'Active' : 'Inactive'}
                </span>
                <small>
                  <Zap size={11} aria-hidden="true" /> {rule.label}
                  {rule.conditions.length
                    ? ` · only if ${rule.conditions.map((condition) => conditionText(condition, options)).join(' and ')}`
                    : ''}
                </small>
                <small>
                  Then: {actionText(rule)} · {runsText(rule.runs)}
                  {rule.runs.lastRunAt ? ` · last ${date(rule.runs.lastRunAt)}` : ''}
                </small>
              </div>
              <div className="action-group">
                <Button variant="ghost" onClick={() => setHistory(rule)}>
                  <History size={14} />
                  Activity
                </Button>
                <Button variant="ghost" onClick={() => setEditing(rule)}>
                  <Pencil size={14} />
                  Edit
                </Button>
                <Button variant="ghost" onClick={() => void toggle(rule)}>
                  {rule.active ? 'Deactivate' : 'Activate'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          No automations yet. For example: archive quotes 30 days after sending while they await a response, or tag
          clients when invoices fall due.
        </p>
      )}
      {editing && (
        <AutomationDialog
          rule={editing === 'new' ? null : editing}
          options={options}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      )}
      {history && <RunHistory rule={history} onClose={() => setHistory(null)} />}
    </section>
  );
}

function AutomationDialog({
  rule,
  options,
  onClose,
  onSaved,
}: {
  rule: Rule | null;
  options: Options;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(rule ? draftOf(rule) : emptyDraft());
  const entity = draft.trigger.split(':')[0] as Entity;
  const statuses = entity === 'QUOTE' ? options.quoteStatuses : options.invoiceStatuses;
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  // A different kind of record resets status conditions and an action that does not apply (archiving is for quotes).
  const setTrigger = (trigger: string) => {
    const next = trigger.split(':')[0] as Entity;
    const nextStatuses = next === 'QUOTE' ? options.quoteStatuses : options.invoiceStatuses;
    set({
      trigger,
      conditions: draft.conditions.map((condition) =>
        condition.type === 'STATUS' && !nextStatuses.includes(condition.value)
          ? { ...condition, value: nextStatuses[0] }
          : condition,
      ),
      action: next === 'INVOICE' && draft.action === 'ARCHIVE_QUOTE' ? 'NOTIFY' : draft.action,
    });
  };
  const setCondition = (index: number, condition: Condition) =>
    set({ conditions: draft.conditions.map((row, at) => (at === index ? condition : row)) });
  return (
    <Modal
      title={rule ? 'Edit automation' : 'New automation'}
      subtitle={
        rule
          ? 'Saving starts the rule again from now; it does not act on triggers that have already passed.'
          : 'The automation is live once saved and acts on new events only.'
      }
      onClose={onClose}
      wide
    >
      <Form
        submitLabel={rule ? 'Save automation' : 'Create automation'}
        onCancel={onClose}
        onSubmit={async () => {
          const body = ruleBody(draft);
          if (rule) await save(`automations/${rule.id}`, body, 'PATCH');
          else await save('automations', body);
          onSaved(rule ? 'Automation saved' : 'Automation created');
        }}
      >
        <Field label="Title" required>
          <input
            value={draft.title}
            onChange={(event) => set({ title: event.target.value })}
            required
            maxLength={120}
            placeholder="e.g. Archive quotes after 30 days of no response"
          />
        </Field>
        <fieldset className="automation-step">
          <legend>When this happens</legend>
          <div className="chemical-form-grid">
            <Field label="Trigger">
              <select value={draft.trigger} onChange={(event) => setTrigger(event.target.value)}>
                {triggers.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="When">
              <select value={draft.timing} onChange={(event) => set({ timing: event.target.value as Rule['timing'] })}>
                {timings.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            {draft.timing === 'DAYS_AFTER' && (
              <Field label="Days after" required hint={`1–${options.maxDays} days; it runs at 8:00 that day.`}>
                <input
                  type="number"
                  min={1}
                  max={options.maxDays}
                  value={draft.days}
                  onChange={(event) => set({ days: event.target.value })}
                  required
                />
              </Field>
            )}
          </div>
        </fieldset>
        <fieldset className="automation-step">
          <legend>And only if</legend>
          {draft.conditions.map((condition, index) => (
            <div className="automation-condition" key={index}>
              <select
                aria-label={`Condition ${index + 1} type`}
                value={condition.type}
                onChange={(event) =>
                  setCondition(index, newCondition(event.target.value as Condition['type'], entity, options))
                }
              >
                <option value="STATUS">Status</option>
                <option value="CLIENT_TAG" disabled={!options.tags.length}>
                  Client tag
                </option>
                <option value="LINE_ITEM" disabled={!options.products.length}>
                  Line items
                </option>
              </select>
              {condition.type === 'STATUS' ? (
                <>
                  <select
                    aria-label={`Condition ${index + 1} comparison`}
                    value={condition.op}
                    onChange={(event) =>
                      setCondition(index, { ...condition, op: event.target.value as 'IS' | 'IS_NOT' })
                    }
                  >
                    <option value="IS">is</option>
                    <option value="IS_NOT">is not</option>
                  </select>
                  <select
                    aria-label={`Condition ${index + 1} status`}
                    value={condition.value}
                    onChange={(event) => setCondition(index, { ...condition, value: event.target.value })}
                  >
                    {statuses.map((status) => (
                      <option key={status} value={status}>
                        {statusLabel(status)}
                      </option>
                    ))}
                  </select>
                </>
              ) : condition.type === 'CLIENT_TAG' ? (
                <>
                  <select
                    aria-label={`Condition ${index + 1} comparison`}
                    value={condition.op}
                    onChange={(event) =>
                      setCondition(index, { ...condition, op: event.target.value as 'INCLUDES' | 'EXCLUDES' })
                    }
                  >
                    <option value="INCLUDES">includes</option>
                    <option value="EXCLUDES">does not include</option>
                  </select>
                  <select
                    aria-label={`Condition ${index + 1} tag`}
                    value={condition.tagId}
                    onChange={(event) => setCondition(index, { ...condition, tagId: event.target.value })}
                  >
                    {options.tags.map((tag) => (
                      <option key={tag.id} value={tag.id}>
                        {tag.name}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <>
                  <select
                    aria-label={`Condition ${index + 1} comparison`}
                    value={condition.op}
                    onChange={(event) =>
                      setCondition(index, { ...condition, op: event.target.value as 'INCLUDES' | 'EXCLUDES' })
                    }
                  >
                    <option value="INCLUDES">include</option>
                    <option value="EXCLUDES">do not include</option>
                  </select>
                  <select
                    aria-label={`Condition ${index + 1} product`}
                    value={condition.productId}
                    onChange={(event) => setCondition(index, { ...condition, productId: event.target.value })}
                  >
                    {options.products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove condition ${index + 1}`}
                onClick={() => set({ conditions: draft.conditions.filter((_, at) => at !== index) })}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          {draft.conditions.length < 6 ? (
            <button
              type="button"
              className="text-link"
              onClick={() => set({ conditions: [...draft.conditions, newCondition('STATUS', entity, options)] })}
            >
              <Plus size={14} />
              Add a condition
            </button>
          ) : (
            <p className="muted">Six conditions at most.</p>
          )}
        </fieldset>
        <fieldset className="automation-step">
          <legend>Then do this</legend>
          <Field label="Action">
            <select value={draft.action} onChange={(event) => set({ action: event.target.value as Rule['action'] })}>
              <option value="NOTIFY">Email the client</option>
              <option value="ADD_TAG" disabled={!options.tags.length}>
                Add a client tag
              </option>
              {entity === 'QUOTE' && <option value="ARCHIVE_QUOTE">Archive the quote</option>}
            </select>
          </Field>
          {draft.action === 'NOTIFY' && (
            <>
              <Field label="Subject" required>
                <input
                  value={draft.subject}
                  onChange={(event) => set({ subject: event.target.value })}
                  required
                  maxLength={200}
                />
              </Field>
              <Field
                label="Message"
                required
                hint={`Sent to the billing contacts ${mailVia()}; the quote or invoice number is added below it.`}
              >
                <textarea
                  value={draft.message}
                  onChange={(event) => set({ message: event.target.value })}
                  required
                  rows={4}
                  maxLength={5000}
                />
              </Field>
            </>
          )}
          {draft.action === 'ADD_TAG' && (
            <Field label="Tag" required>
              <select value={draft.tagId} onChange={(event) => set({ tagId: event.target.value })} required>
                <option value="">Choose a tag</option>
                {options.tags.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </fieldset>
      </Form>
    </Modal>
  );
}

function RunHistory({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const runs = useResource<{ items: Run[] }>(`automations/${rule.id}/runs`);
  return (
    <Modal title={`Activity: ${rule.title}`} subtitle="The latest 50 runs, newest first." onClose={onClose} wide>
      {runs.loading && !runs.data ? (
        <Loading />
      ) : runs.error || !runs.data ? (
        <ErrorMessage message={runs.error || 'The activity could not be loaded.'} retry={runs.reload} />
      ) : runs.data.items.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Ran</th>
                <th scope="col">{rule.entity === 'QUOTE' ? 'Quote' : 'Invoice'}</th>
                <th scope="col">Client</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.items.map((run) => (
                <tr key={run.id}>
                  <td>
                    {date(run.ranAt)} <span className="muted">{time(run.ranAt)}</span>
                  </td>
                  <td>
                    {run.record ? (
                      <a
                        className="text-link"
                        href={`/${rule.entity === 'QUOTE' ? 'quotes' : 'invoices'}/${run.record.id}`}
                      >
                        #{run.record.number}
                      </a>
                    ) : (
                      <span className="muted">Removed</span>
                    )}
                  </td>
                  <td className="wrap-cell">{run.record?.clientName ?? '—'}</td>
                  <td>{runLabel(run)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="Not run yet" text="Runs appear here once a trigger time comes after the automation was saved." />
      )}
    </Modal>
  );
}
