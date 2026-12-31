'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  Columns3,
  Plus,
  Search,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserRound,
  X,
} from 'lucide-react';
import { calendarDate, companyDateKey, date, money, save } from '@/lib/api';
import { useDebouncedValue, useResource } from '@/lib/hooks';
import {
  boardQuery,
  cardLabel,
  datePresets,
  lostReasons,
  placementFor,
  presetRange,
  recordHref,
  sortLabels,
  timeInStage,
  type BoardFilters,
  type DatePreset,
  type OpportunityBrief,
  type OpportunityTask,
  type OutcomeReport,
  type PipelineBoard,
  type PipelineCard,
} from '@/lib/pipeline';
import { forwardStages, moveCard, stageMove, type StageKey } from '@/lib/pipeline-moves';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal } from './ui';
import { useStageMoves } from './pipeline-moves';
import type { PageProps } from './workspace';
import type { User } from '@/lib/api';
import { NotesCard } from './notes-card';
import { EditStagesDialog } from './pipeline-stages';

const localToday = () => companyDateKey(new Date());
const shortDate = (value: string) => date(value, { month: 'short', day: 'numeric' });
const dueLabel = (dueOn: string) => calendarDate(dueOn, { month: 'short', day: 'numeric' });

/** The Sales Pipeline board, with won and lost totals and the Sales Outcomes report. */
export function PipelinePage({ refresh, notify, user }: PageProps) {
  const [view, setView] = useState<{ name: 'board' } | { name: 'outcomes'; type: 'won' | 'lost' | 'all' }>({
    name: 'board',
  });
  const [filters, setFilters] = useState<BoardFilters>({
    salespersonId: '',
    preset: 'all',
    from: '',
    to: '',
    sort: 'time_in_stage',
    search: '',
  });
  const [changed, setChanged] = useState(0);
  const [open, setOpen] = useState<PipelineCard | null>(null);
  const search = useDebouncedValue(filters.search);
  const query = boardQuery({ ...filters, search }, localToday());
  const board = useResource<PipelineBoard>(view.name === 'board' ? `pipeline${query}` : null, refresh + changed);
  const set = (change: Partial<BoardFilters>) => setFilters((current) => ({ ...current, ...change }));
  // A card dropped on a later stage starts that stage's action; the brief offers the same as "Move to".
  const moves = useStageMoves({
    onMoved: (message) => {
      setChanged((value) => value + 1);
      notify(message);
    },
    onRefused: notify,
  });
  const [dragging, setDragging] = useState<PipelineCard | null>(null),
    [over, setOver] = useState<string | null>(null);
  // Edit Stages, and cards dropped into a custom stage (or back to their built-in one).
  const [editingStages, setEditingStages] = useState(false);
  const place = async (card: PipelineCard, stageId: string | null, label: string) => {
    try {
      await save(`pipeline/${card.kind === 'request' ? 'requests' : 'quotes'}/${card.id}/stage`, { stageId }, 'PUT');
      setChanged((value) => value + 1);
      notify(stageId ? `Moved to ${label}` : `Back in ${label}`);
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : 'The card could not be moved.');
    }
  };
  if (view.name === 'outcomes')
    return <SalesOutcomes initialType={view.type} onBack={() => setView({ name: 'board' })} refresh={refresh} />;
  const data = board.data;
  return (
    <>
      <div className="pipeline-summary">
        <button
          type="button"
          className="metric-card pipeline-outcome won"
          aria-label={
            data
              ? `Won in the last 30 days: ${data.won30.count}, ${money(data.won30.valueCents)}. Open the Sales outcomes report`
              : 'Won in the last 30 days'
          }
          onClick={() => setView({ name: 'outcomes', type: 'won' })}
        >
          <span>
            <TrendingUp size={16} />
            Won · last 30 days
          </span>
          <strong>{data ? money(data.won30.valueCents) : '—'}</strong>
          <small>{data ? `${data.won30.count} ${data.won30.count === 1 ? 'opportunity' : 'opportunities'}` : ''}</small>
        </button>
        <button
          type="button"
          className="metric-card pipeline-outcome lost"
          aria-label={
            data
              ? `Lost in the last 30 days: ${data.lost30.count}, ${money(data.lost30.valueCents)}. Open the Sales outcomes report`
              : 'Lost in the last 30 days'
          }
          onClick={() => setView({ name: 'outcomes', type: 'lost' })}
        >
          <span>
            <TrendingDown size={16} />
            Lost · last 30 days
          </span>
          <strong>{data ? money(data.lost30.valueCents) : '—'}</strong>
          <small>
            {data ? `${data.lost30.count} ${data.lost30.count === 1 ? 'opportunity' : 'opportunities'}` : ''}
          </small>
        </button>
        <button
          type="button"
          className="text-link pipeline-report-link"
          onClick={() => setView({ name: 'outcomes', type: 'all' })}
        >
          Sales outcomes report
          <ArrowUpRight size={14} />
        </button>
      </div>
      <div className="card pipeline-toolbar">
        <label className="search-field">
          <Search size={16} />
          <input
            aria-label="Search opportunities"
            placeholder="Search title, client or #number"
            value={filters.search}
            onChange={(event) => set({ search: event.target.value })}
          />
        </label>
        <label className="toolbar-select">
          <UserRound size={15} />
          <select
            aria-label="Salesperson"
            value={filters.salespersonId}
            onChange={(event) => set({ salespersonId: event.target.value })}
          >
            <option value="">All salespeople</option>
            <option value="unassigned">Unassigned</option>
            {data?.salespeople.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
        <label className="toolbar-select">
          <CalendarDays size={15} />
          <select
            aria-label="Created"
            value={filters.preset}
            onChange={(event) => set({ preset: event.target.value as DatePreset })}
          >
            {datePresets.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {filters.preset === 'custom' && (
          <>
            <input
              type="date"
              aria-label="Created from"
              value={filters.from}
              onChange={(event) => set({ from: event.target.value })}
            />
            <input
              type="date"
              aria-label="Created to"
              value={filters.to}
              onChange={(event) => set({ to: event.target.value })}
            />
          </>
        )}
        <label className="toolbar-select">
          <span className="muted">Sort</span>
          <select
            aria-label="Sort by"
            value={filters.sort}
            onChange={(event) => set({ sort: event.target.value as BoardFilters['sort'] })}
          >
            {sortLabels.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button variant="ghost" onClick={() => setEditingStages(true)} disabled={!data}>
          <Columns3 size={15} />
          Edit stages
        </Button>
      </div>
      {board.loading && !data ? (
        <Loading />
      ) : board.error || !data ? (
        <ErrorMessage message={board.error || 'The pipeline could not be loaded.'} retry={board.reload} />
      ) : (
        <>
          <div className="pipeline-board" role="list" aria-label="Sales pipeline stages">
            {data.stages.map((stage) => {
              const placement = dragging ? placementFor(dragging, stage) : null;
              const drop = placement
                ? { placement }
                : dragging && !stage.custom && dragging.stage !== stage.key
                  ? stageMove(moveCard(dragging), stage.key as StageKey)
                  : null;
              return (
                <section
                  key={stage.key}
                  className={`pipeline-column${stage.custom ? ' custom' : ''}${over === stage.key && drop ? ('refused' in drop ? ' drop-no' : ' drop-ok') : ''}`}
                  role="listitem"
                  aria-label={`${stage.label}${stage.custom ? ' (custom stage)' : ''}: ${stage.count}`}
                  onDragOver={(event) => {
                    if (!drop) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'refused' in drop ? 'none' : 'move';
                    setOver(stage.key);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                      setOver((current) => (current === stage.key ? null : current));
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const card = dragging;
                    setDragging(null);
                    setOver(null);
                    if (!card) return;
                    const target = placementFor(card, stage);
                    if (target) void place(card, target.stageId, stage.label);
                    else if (!stage.custom) void moves.start(card, stage.key as StageKey);
                  }}
                >
                  <header>
                    <strong>{stage.label}</strong>
                    {stage.custom && <span className="pipeline-custom-tag">Custom</span>}
                    <span className="pipeline-count">{stage.count}</span>
                    {stage.valueCents > 0 && <small>{money(stage.valueCents)}</small>}
                  </header>
                  <div className="pipeline-cards">
                    {stage.items.length ? (
                      stage.items.map((card) => (
                        <OpportunityCard
                          key={card.id}
                          card={card}
                          onOpen={() => setOpen(card)}
                          dragging={dragging?.id === card.id}
                          onDrag={(start) => {
                            setDragging(start ? card : null);
                            if (!start) setOver(null);
                          }}
                        />
                      ))
                    ) : (
                      <p className="muted pipeline-empty">Nothing here</p>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
          {!data.total && (
            <Empty
              title="No open opportunities"
              text="Requests and quotes appear here as they come in, and leave once they are won or lost."
            />
          )}
        </>
      )}
      {open && (
        <OpportunityPanel
          card={open}
          user={user}
          notify={notify}
          customStages={(data?.stages ?? []).filter((stage) => stage.custom)}
          salespeople={data?.salespeople ?? []}
          onClose={() => setOpen(null)}
          onChanged={(message, close) => {
            setChanged((value) => value + 1);
            if (message) notify(message);
            if (close) setOpen(null);
          }}
          onMove={(target) => {
            const card = open;
            setOpen(null);
            void moves.start(card, target);
          }}
          onPlace={(stageId, label) => {
            const card = open;
            setOpen(null);
            void place(card, stageId, label);
          }}
        />
      )}
      {editingStages && data && (
        <EditStagesDialog
          columns={data.stages}
          onClose={() => setEditingStages(false)}
          onChanged={(message) => {
            setChanged((value) => value + 1);
            notify(message);
          }}
        />
      )}
      {moves.dialogs}
    </>
  );
}

function OpportunityCard({
  card,
  onOpen,
  dragging,
  onDrag,
}: {
  card: PipelineCard;
  onOpen: () => void;
  dragging: boolean;
  onDrag: (start: boolean) => void;
}) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', card.id);
        onDrag(true);
      }}
      onDragEnd={() => onDrag(false)}
      className={`pipeline-card ${card.freshness ? `fresh-${card.freshness.toLowerCase()}` : ''}${dragging ? ' dragging' : ''}`}
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={[
        cardLabel(card),
        card.client.name,
        card.title,
        card.valueCents !== null ? money(card.valueCents) : null,
        card.freshness === 'STALE' ? 'over a day old' : card.freshness === 'NEW' ? 'new' : null,
        card.task ? `${card.task.overdue ? 'overdue task' : 'task'}: ${card.task.title}` : null,
      ]
        .filter(Boolean)
        .join(', ')}
    >
      <span className="pipeline-card-top">
        <small>{cardLabel(card)}</small>
        {card.freshness && (
          <span className={`fresh-chip ${card.freshness.toLowerCase()}`}>
            {card.freshness === 'NEW' ? 'New' : 'Over a day'}
          </span>
        )}
      </span>
      <strong>{card.client.name}</strong>
      <span className="pipeline-card-title">{card.title}</span>
      <span className="pipeline-card-meta">
        {card.valueCents !== null && <b>{money(card.valueCents)}</b>}
        <span>{shortDate(card.createdAt)}</span>
        {card.salesperson && <span className="pipeline-person">{card.salesperson.name}</span>}
      </span>
      {card.task && (
        <span className={`pipeline-task ${card.task.overdue ? 'overdue' : ''}`}>
          {card.task.overdue ? 'Overdue: ' : ''}
          {card.task.title}
          {card.task.dueOn ? ` · ${dueLabel(card.task.dueOn)}` : ''}
        </span>
      )}
    </button>
  );
}

/** Opportunity brief: details, View request or quote, salesperson, Mark as Lost and tasks. */
function OpportunityPanel({
  card,
  user,
  notify,
  customStages,
  salespeople,
  onClose,
  onChanged,
  onMove,
  onPlace,
}: {
  card: PipelineCard;
  user: User;
  notify: (message: string) => void;
  customStages: { key: string; label: string }[];
  salespeople: { id: string; name: string }[];
  onClose: () => void;
  onChanged: (message?: string, close?: boolean) => void;
  onMove: (target: StageKey) => void;
  onPlace: (stageId: string | null, label: string) => void;
}) {
  const forward = forwardStages(moveCard(card));
  const [changed, setChanged] = useState(0);
  const [losing, setLosing] = useState(false);
  const [error, setError] = useState('');
  const brief = useResource<OpportunityBrief>(
    `pipeline/${card.kind === 'request' ? 'requests' : 'quotes'}/${card.id}`,
    changed,
  );
  const path = `pipeline/${card.kind === 'request' ? 'requests' : 'quotes'}/${card.id}`;
  const updated = (message?: string) => {
    setChanged((value) => value + 1);
    onChanged(message);
  };
  const run = async (work: () => Promise<unknown>, message?: string) => {
    setError('');
    try {
      await work();
      updated(message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Something went wrong.');
    }
  };
  const data = brief.data;
  const panel = useRef<HTMLElement>(null),
    closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);
  // The keys of a modal dialog: Tab stays in the panel, and Escape closes it unless the field in use holds text.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || !panel.current || target.closest('dialog')) return;
      if (event.key === 'Escape') {
        const typing = target.matches('textarea, input:not([type="checkbox"])') && (target as HTMLInputElement).value;
        if (!typing) onClose();
      }
      if (event.key !== 'Tab') return;
      const controls = [
        ...panel.current.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea'),
      ].filter((control) => !control.matches(':disabled') && control.getClientRects().length > 0);
      const [leaving, entering] = event.shiftKey ? [controls[0], controls.at(-1)] : [controls.at(-1), controls[0]];
      if (target !== leaving && panel.current.contains(target)) return;
      event.preventDefault();
      entering?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });
  return (
    <div
      className="side-panel-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={panel}
        className="side-panel"
        role="dialog"
        aria-modal="true"
        aria-label={`Opportunity: ${card.title}`}
      >
        <header>
          <div>
            <small>
              {cardLabel(card)} · {data?.customStage ? data.customStage.name : data?.stage ? stageName(data.stage) : ''}
            </small>
            <h2>{card.title}</h2>
          </div>
          <button
            ref={closeButton}
            type="button"
            className="icon-button"
            aria-label="Close opportunity"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        {brief.loading && !data ? (
          <Loading />
        ) : brief.error || !data ? (
          <ErrorMessage message={brief.error || 'The opportunity could not be loaded.'} retry={brief.reload} />
        ) : (
          <>
            {error && <ErrorMessage message={error} />}
            <dl className="brief-facts">
              <div>
                <dt>Client</dt>
                <dd>
                  <Link className="text-link" href={`/clients/${data.client.id}`}>
                    {data.client.name}
                  </Link>
                  {data.client.email && <small>{data.client.email}</small>}
                  {data.client.phone && <small>{data.client.phone}</small>}
                </dd>
              </div>
              {data.property && (
                <div>
                  <dt>Property</dt>
                  <dd>
                    {data.property.name}
                    <small>{data.property.address}</small>
                  </dd>
                </div>
              )}
              {data.valueCents !== null && (
                <div>
                  <dt>Value</dt>
                  <dd>{money(data.valueCents)}</dd>
                </div>
              )}
              <div>
                <dt>Created</dt>
                <dd>{date(data.createdAt)}</dd>
              </div>
              {data.stageSince && (
                <div>
                  <dt>In this stage</dt>
                  <dd>{timeInStage(data.stageSince, new Date())}</dd>
                </div>
              )}
              {data.changeRequest && (
                <div className="wide">
                  <dt>Changes requested</dt>
                  <dd>{data.changeRequest}</dd>
                </div>
              )}
              {data.description && (
                <div className="wide">
                  <dt>Details</dt>
                  <dd>{data.description}</dd>
                </div>
              )}
            </dl>
            <div className="brief-actions">
              <Link
                className="button secondary"
                href={`/${data.kind === 'request' ? 'requests' : 'quotes'}/${data.id}`}
              >
                View {data.kind}
                <ArrowUpRight size={15} />
              </Link>
              {data.requestId && (
                <Link className="text-link" href={`/requests/${data.requestId}`}>
                  From a request
                </Link>
              )}
              {data.canMarkLost && (
                <Button variant="danger" onClick={() => setLosing(true)}>
                  Mark as lost
                </Button>
              )}
            </div>
            {/* Drag and drop, for keyboards and touch: the later stages this card can move to start the same actions. */}
            {(forward.length > 0 || customStages.length > 0) && (
              <label className="field">
                <span>Move to</span>
                <select
                  value=""
                  onChange={(event) => {
                    const value = event.target.value;
                    if (!value) return;
                    // Custom stages take any card; back to its built-in stage takes it out of the custom stage.
                    if (value === 'back') onPlace(null, stageName(card.stage));
                    else if (customStages.some((stage) => stage.key === value))
                      onPlace(value, customStages.find((stage) => stage.key === value)!.label);
                    else onMove(value as StageKey);
                  }}
                >
                  <option value="">Choose a stage…</option>
                  {data.customStage && <option value="back">Back to {stageName(card.stage)}</option>}
                  {forward.length > 0 && (
                    <optgroup label="Later stages">
                      {forward.map((stage) => (
                        <option key={stage} value={stage}>
                          {stageName(stage)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {customStages.filter((stage) => stage.key !== data.customStage?.id).length > 0 && (
                    <optgroup label="Custom stages">
                      {customStages
                        .filter((stage) => stage.key !== data.customStage?.id)
                        .map((stage) => (
                          <option key={stage.key} value={stage.key}>
                            {stage.label}
                          </option>
                        ))}
                    </optgroup>
                  )}
                </select>
              </label>
            )}
            {card.approvalPending && (
              <p className="muted">This online booking is waiting for approval on the request before it can move on.</p>
            )}
            <label className="field">
              <span>Salesperson</span>
              <select
                value={data.salesperson?.id ?? ''}
                onChange={(event) =>
                  void run(
                    () => save(`${path}/salesperson`, { salespersonId: event.target.value || null }, 'PATCH'),
                    'Salesperson updated',
                  )
                }
              >
                <option value="">Unassigned</option>
                {[
                  ...salespeople,
                  ...(data.salesperson && !salespeople.some((person) => person.id === data.salesperson!.id)
                    ? [data.salesperson]
                    : []),
                ].map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
            <TaskList tasks={data.tasks} path={path} salespeople={salespeople} run={run} />
            {/* "Notes": notes on the request or quote, with @mentions. */}
            <NotesCard
              kind={card.kind === 'request' ? 'REQUEST' : 'QUOTE'}
              id={card.id}
              user={user}
              refresh={changed}
              notify={notify}
            />
          </>
        )}
        {losing && data && (
          <LostDialog
            brief={data}
            path={path}
            onClose={() => setLosing(false)}
            onLost={() => {
              setLosing(false);
              onChanged(`${cardLabel(card)} marked as lost`, true);
            }}
          />
        )}
      </aside>
    </div>
  );
}

const stageName = (key: string) =>
  (
    ({
      NEW_REQUEST: 'New request',
      ASSESSMENT_UNSCHEDULED: 'Assessment unscheduled',
      ASSESSMENT_SCHEDULED: 'Assessment scheduled',
      ASSESSMENT_COMPLETED: 'Assessment completed',
      DRAFT_QUOTE: 'Draft quote',
      AWAITING_RESPONSE: 'Awaiting response',
      CHANGES_REQUESTED: 'Changes requested',
    }) as Record<string, string>
  )[key] ?? key;

/** Internal follow-ups, five open and five completed at most. */
function TaskList({
  tasks,
  path,
  salespeople,
  run,
}: {
  tasks: OpportunityTask[];
  path: string;
  salespeople: { id: string; name: string }[];
  run: (work: () => Promise<unknown>, message?: string) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const today = localToday();
  const open = tasks.filter((task) => !task.completedAt).length;
  return (
    <section className="brief-tasks">
      <div className="subsection-head">
        <h3>
          Tasks <span className="muted">{open} open</span>
        </h3>
        {!adding && open < 5 && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus size={14} />
            Add task
          </Button>
        )}
      </div>
      {adding && (
        <Form
          submitLabel="Save task"
          onCancel={() => setAdding(false)}
          onSubmit={async (form) => {
            await save(`${path}/tasks`, {
              title: String(form.get('title') ?? '').trim(),
              instructions: String(form.get('instructions') ?? ''),
              ownerId: String(form.get('ownerId') ?? '') || null,
              dueOn: String(form.get('dueOn') ?? '') || null,
            });
            setAdding(false);
            await run(async () => undefined, 'Task added');
          }}
        >
          <Field label="Task" required>
            <input name="title" required maxLength={120} placeholder="e.g. Call to follow up" />
          </Field>
          <Field label="Instructions">
            <textarea name="instructions" rows={2} maxLength={2000} />
          </Field>
          <div className="chemical-form-grid">
            <Field label="Owner">
              <select name="ownerId" defaultValue="">
                <option value="">No owner</option>
                {salespeople.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due">
              <input type="date" name="dueOn" />
            </Field>
          </div>
        </Form>
      )}
      {tasks.length ? (
        <ul className="task-list">
          {tasks.map((task) => (
            <li key={task.id} className={task.completedAt ? 'done' : task.dueOn && task.dueOn < today ? 'overdue' : ''}>
              <button
                type="button"
                className={`task-check ${task.completedAt ? 'checked' : ''}`}
                role="checkbox"
                aria-checked={!!task.completedAt}
                aria-label={`${task.completedAt ? 'Reopen' : 'Complete'} ${task.title}`}
                onClick={() =>
                  void run(
                    () => save(`pipeline/tasks/${task.id}`, { completed: !task.completedAt }, 'PATCH'),
                    task.completedAt ? 'Task reopened' : 'Task completed',
                  )
                }
              >
                {task.completedAt && <Check size={12} />}
              </button>
              <div>
                <strong>{task.title}</strong>
                {task.instructions && <small>{task.instructions}</small>}
                <small className="muted">
                  {[task.owner?.name, task.dueOn ? `Due ${dueLabel(task.dueOn)}` : null].filter(Boolean).join(' · ')}
                </small>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={`Delete ${task.title}`}
                onClick={() => void run(() => save(`pipeline/tasks/${task.id}`, {}, 'DELETE'), 'Task deleted')}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        !adding && <p className="muted">No tasks yet. Tasks are internal; clients never see them.</p>
      )}
    </section>
  );
}

function LostDialog({
  brief,
  path,
  onClose,
  onLost,
}: {
  brief: OpportunityBrief;
  path: string;
  onClose: () => void;
  onLost: () => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Modal
      title="Mark as lost"
      subtitle={`The ${brief.kind} is archived and leaves the pipeline; it appears in the Sales Outcomes report.`}
      onClose={onClose}
    >
      <Form
        submitLabel="Mark as lost"
        onCancel={onClose}
        onSubmit={async (form) => {
          await save(`${path}/lost`, { reason: reason === 'other' ? String(form.get('other') ?? '') : reason || null });
          onLost();
        }}
      >
        <Field label="Lost reason (optional)">
          <select value={reason} onChange={(event) => setReason(event.target.value)}>
            <option value="">No reason</option>
            {lostReasons.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
            <option value="other">Other…</option>
          </select>
        </Field>
        {reason === 'other' && (
          <Field label="Reason" required>
            <input name="other" required maxLength={200} />
          </Field>
        )}
        <p className="confirm-copy">
          {brief.kind === 'request'
            ? 'A scheduled assessment is cancelled and open tasks are completed.'
            : 'Its tasks are deleted and follow-up reminders stop.'}{' '}
          This cannot be undone.
        </p>
      </Form>
    </Modal>
  );
}

/** Won and lost opportunities by the date they closed. */
function SalesOutcomes({
  initialType,
  onBack,
  refresh,
}: {
  initialType: 'won' | 'lost' | 'all';
  onBack: () => void;
  refresh: number;
}) {
  const [type, setType] = useState(initialType);
  const [preset, setPreset] = useState<DatePreset | 'all_time'>('last_30_days');
  const range =
    preset === 'all_time' || preset === 'all' || preset === 'custom' ? {} : presetRange(preset, localToday());
  const query = new URLSearchParams({
    type,
    ...(range.from ? { from: range.from } : {}),
    ...(range.to ? { to: range.to } : {}),
  });
  const report = useResource<OutcomeReport>(`pipeline/outcomes?${query}`, refresh);
  const data = report.data;
  return (
    <section className="card table-card">
      <div className="table-toolbar">
        <div>
          <button type="button" className="text-link" onClick={onBack}>
            ← Pipeline
          </button>
          <h2>Sales outcomes</h2>
        </div>
        <div className="action-group">
          <div className="segmented" role="group" aria-label="Outcome">
            {(['all', 'won', 'lost'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={type === value ? 'selected' : ''}
                aria-pressed={type === value}
                onClick={() => setType(value)}
              >
                {value === 'all' ? 'All' : value === 'won' ? 'Won' : 'Lost'}
              </button>
            ))}
          </div>
          <label className="toolbar-select">
            <CalendarDays size={15} />
            <select
              aria-label="Closed"
              value={preset}
              onChange={(event) => setPreset(event.target.value as DatePreset | 'all_time')}
            >
              {datePresets
                .filter(([value]) => value !== 'all' && value !== 'custom')
                .map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              <option value="all_time">All time</option>
            </select>
          </label>
        </div>
      </div>
      {report.loading && !data ? (
        <Loading />
      ) : report.error || !data ? (
        <ErrorMessage message={report.error || 'The report could not be loaded.'} retry={report.reload} />
      ) : (
        <>
          <div className="outcome-totals">
            <span>
              <TrendingUp size={15} />
              Won {data.won.count} · {money(data.won.valueCents)}
            </span>
            <span>
              <TrendingDown size={15} />
              Lost {data.lost.count} · {money(data.lost.valueCents)}
            </span>
          </div>
          {data.items.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Opportunity</th>
                    <th scope="col">Client</th>
                    <th scope="col">Created</th>
                    <th scope="col">Won or lost</th>
                    <th scope="col">Outcome</th>
                    <th scope="col" className="numeric">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={`${row.kind}-${row.id}`}>
                      <td className="wrap-cell">
                        <Link className="record-link" href={recordHref(row)}>
                          <strong>{row.title}</strong>
                          <small>{cardLabel(row)}</small>
                        </Link>
                      </td>
                      <td className="wrap-cell">{row.client.name}</td>
                      <td>{date(row.createdAt)}</td>
                      <td>{date(row.closedAt)}</td>
                      <td>
                        <span className={`outcome-chip ${row.outcome.toLowerCase()}`}>
                          {row.outcome === 'WON' ? 'Won' : 'Lost'}
                        </span>
                        {row.lostReason && <small className="muted cell-detail">{row.lostReason}</small>}
                      </td>
                      <td className="numeric">{money(row.totalCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="No closed opportunities" text="Won and lost requests and quotes appear here." />
          )}
        </>
      )}
    </section>
  );
}
