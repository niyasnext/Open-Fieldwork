'use client';
import { useRouter } from 'next/navigation';
import {
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  Inbox,
  LoaderCircle,
  MoreHorizontal,
  SlidersHorizontal,
  Search,
  X,
} from 'lucide-react';
import { dateRangeProblem } from '@/lib/date-range';
import { humanize } from '@/lib/api';

export function Badge({ status }: { status?: string }) {
  const value = (status || 'draft').toLowerCase();
  const tone = ['paid', 'approved', 'completed', 'active', 'won', 'assessment_completed'].includes(value)
    ? 'green'
    : ['overdue', 'late', 'declined', 'cancelled', 'changes_requested', 'bad_debt'].includes(value)
      ? 'red'
      : [
            'sent',
            'awaiting_response',
            'scheduled',
            'in_progress',
            'issued',
            'partial',
            'partially_paid',
            'new',
            'needs_approval',
            'today',
            'upcoming',
            'unscheduled',
            'action_required',
            'requires_invoicing',
            'lead',
          ].includes(value)
        ? 'amber'
        : 'gray';
  return (
    <span className={`badge ${tone}`}>
      <span />
      {humanize(status)}
    </span>
  );
}

export function Button({
  children,
  variant = 'primary',
  busy,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  busy?: boolean;
}) {
  return (
    <button {...props} disabled={props.disabled || busy} className={`button ${variant} ${className}`}>
      {busy && <LoaderCircle size={16} className="spin" />}
      {children}
    </button>
  );
}

/**
 * Rarely used actions of a page behind one button, so that the next step stands out. For plain buttons and links only: an
 * action with a dialog of its own must stay outside, as closing the list would close the dialog too.
 */
export function MoreActions({
  children,
  label = 'More',
  icon,
  variant = 'ghost',
}: {
  children: ReactNode;
  label?: string;
  icon?: ReactNode;
  variant?: 'primary' | 'secondary' | 'ghost';
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', press);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', press);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  const actions = Children.toArray(children);
  if (!actions.length) return null;
  return (
    <div className="more-actions" ref={box}>
      <button
        ref={button}
        type="button"
        className={`button ${variant}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {icon ?? <MoreHorizontal size={16} aria-hidden="true" />}
        {label}
      </button>
      {open && (
        <div
          className="more-list"
          onClick={() => {
            // A dialog that opens gives the focus back to the element that had it.
            button.current?.focus();
            setOpen(false);
          }}
        >
          {actions}
        </div>
      )}
    </div>
  );
}
/**
 * Filters used now and then, behind one button that says how many are set. `onPhone` keeps them in view on wide screens
 * and folds them on phones only.
 */
export function MoreFilters({
  active,
  onPhone = false,
  children,
}: {
  active: number;
  onPhone?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className={`more-filters${onPhone ? ' on-phone' : ''}`}>
      <button
        type="button"
        className="button secondary"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <SlidersHorizontal size={15} aria-hidden="true" />
        Filters{active ? ` (${active})` : ''}
      </button>
      <div id={id} className={`filter-choices${open ? ' open' : ''}`}>
        {children}
      </div>
    </div>
  );
}
/** From and through dates of a list, used as soon as they make sense; both empty means all dates. */
export function DateRange({
  range,
  onChange,
}: {
  range: { from: string; to: string };
  onChange: (range: { from: string; to: string }) => void;
}) {
  const [typed, setTyped] = useState(range);
  const problem = dateRangeProblem(typed);
  function change(next: { from: string; to: string }) {
    setTyped(next);
    if (!dateRangeProblem(next)) onChange(next);
  }
  return (
    <div className="date-range" role="group" aria-label="Dates">
      <input
        type="date"
        aria-label="From"
        min="1900-01-01"
        max="2200-12-31"
        value={typed.from}
        onChange={(event) => change({ ...typed, from: event.target.value })}
      />
      <span aria-hidden="true">–</span>
      <input
        type="date"
        aria-label="Through"
        min="1900-01-01"
        max="2200-12-31"
        value={typed.to}
        onChange={(event) => change({ ...typed, to: event.target.value })}
      />
      {(typed.from || typed.to) && (
        <button type="button" className="button ghost" onClick={() => change({ from: '', to: '' })}>
          All dates
        </button>
      )}
      {problem && (
        <small className="field-problem" role="status">
          {problem}
        </small>
      )}
    </div>
  );
}
export function Field({
  label,
  children,
  hint,
  required,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  required?: boolean;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required && <span className="required"> *</span>}
      </span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder = 'Search…',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="search-field">
      <Search size={17} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button aria-label="Clear search" onClick={() => onChange('')}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
/**
 * A number field whose value is kept in state. The text stays as typed ("-", "2.", "0.50"), every change reports its
 * number (an empty field counts as 0), and leaving the field shows the kept number.
 */
export function NumberInput({
  value: number,
  onChange,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  value: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      {...input}
      type="number"
      value={text !== null && Number(text) === number ? text : number}
      onChange={(event) => {
        setText(event.target.value);
        onChange(Number(event.target.value));
      }}
      onBlur={(event) => {
        if (event.target.value || !input.required) setText(null);
      }}
    />
  );
}

export function Select({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="select-wrap">
      <select {...props}>{children}</select>
      <ChevronDown size={15} />
    </div>
  );
}

/** What an open dialog and the controls in it share, so that closing it does not lose what somebody typed. */
type DialogState = {
  /** The forms with changes that are not saved yet. */
  unsaved: Set<string>;
  /** Closes the dialog or goes back, after asking when there are such changes. */
  leave: (action: () => void) => void;
};
const DialogContext = createContext<DialogState | null>(null);

/**
 * A dialog. When something was typed into its `Form`, it asks before it closes. A dialog with fields of its own says
 * with `changed` whether there is something to lose.
 */
export function Modal({
  title,
  subtitle,
  children,
  onClose,
  wide,
  changed,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  changed?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const [unsaved] = useState(() => new Set<string>());
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const pressedOutside = useRef(false);
  const hasChanges = () => changed ?? unsaved.size > 0;
  const leave = (action: () => void) => {
    if (hasChanges()) setLeaving(() => action);
    else action();
  };
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (changed ?? unsaved.size > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed, unsaved]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!triggerRef.current && document.activeElement instanceof HTMLElement)
      triggerRef.current = document.activeElement;
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      queueMicrotask(() => {
        // A Strict Mode effect replay or another open modal must keep its focus.
        if (dialog.open) return;
        const trigger = triggerRef.current;
        if (!trigger?.isConnected || trigger.matches(':disabled')) return;
        const openDialogs = Array.from(document.querySelectorAll('dialog[open]'));
        if (openDialogs.length && !openDialogs.some((open) => open.contains(trigger))) return;
        trigger.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? 'wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        leave(onClose);
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        const dialog = event.currentTarget;
        const active = document.activeElement;
        const activeDialog = active?.closest('dialog');
        if (activeDialog && activeDialog !== dialog) return;
        // Browsers close a dialog on a repeated Escape without asking the page, so the key is answered here.
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          leave(onClose);
        }
        if (event.key !== 'Tab') return;
        const controls = Array.from(
          dialog.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'),
        ).filter(
          (element) =>
            element.tabIndex >= 0 &&
            !element.matches(':disabled') &&
            !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
            element.getClientRects().length > 0 &&
            getComputedStyle(element).visibility !== 'hidden',
        );
        const first = controls[0],
          last = controls[controls.length - 1];
        if (!first || !last) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        if (event.shiftKey && (active === first || !dialog.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      }}
      onMouseDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // Selecting text can end outside the dialog; only a click that also began there closes it.
        if (event.target === event.currentTarget && pressedOutside.current) leave(onClose);
      }}
    >
      <div className="modal-inner">
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-button"
            aria-label="Close dialog"
            onClick={() => leave(onClose)}
          >
            <X size={20} />
          </button>
        </header>
        <DialogContext value={{ unsaved, leave }}>{children}</DialogContext>
      </div>
      {leaving && (
        <DiscardChanges
          onKeep={() => setLeaving(null)}
          onDiscard={() => {
            setLeaving(null);
            leaving();
          }}
        />
      )}
    </dialog>
  );
}

function DiscardChanges({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  return (
    <Modal title="Discard changes?" subtitle="What you typed here has not been saved." onClose={onKeep}>
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onKeep}>
          Keep editing
        </Button>
        <Button type="button" variant="danger" onClick={onDiscard}>
          Discard changes
        </Button>
      </div>
    </Modal>
  );
}

export function Form({
  children,
  onSubmit,
  submitLabel = 'Save',
  onCancel,
}: {
  children: ReactNode;
  onSubmit: (data: FormData) => Promise<void>;
  submitLabel?: string;
  onCancel?: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  const unsaved = useContext(DialogContext)?.unsaved;
  useEffect(
    () => () => {
      unsaved?.delete(id);
    },
    [unsaved, id],
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await onSubmit(new FormData(event.currentTarget));
      unsaved?.delete(id);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={submit}
      onChange={(event) => {
        // Ticking "I understand" before deleting something is not work to lose.
        if ((event.target as HTMLElement).getAttribute('name') !== 'confirm') unsaved?.add(id);
      }}
    >
      <fieldset disabled={busy} className="form-fields">
        {children}
      </fieldset>
      {error && <ErrorMessage message={error} />}
      <footer className="form-footer">
        {onCancel && <CancelButton onCancel={onCancel} />}
        <Button busy={busy} type="submit">
          {submitLabel}
          <ArrowRight size={15} />
        </Button>
      </footer>
    </form>
  );
}

/** Says that the dialog or page around it holds something that would be lost, for fields outside a `Form`. */
export function useUnsaved(changed: boolean) {
  const id = useId();
  const unsaved = useContext(DialogContext)?.unsaved;
  useEffect(() => {
    if (!unsaved || !changed) return;
    unsaved.add(id);
    return () => {
      unsaved.delete(id);
    };
  }, [unsaved, changed, id]);
}

/** A page with forms: following a link or closing the tab asks first when something typed would be lost. */
export function UnsavedChanges({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [unsaved] = useState(() => new Set<string>());
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = useCallback(
    (action: () => void) => {
      if (unsaved.size) setLeaving(() => action);
      else action();
    },
    [unsaved],
  );
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (unsaved.size) event.preventDefault();
    };
    const follow = (event: MouseEvent) => {
      if (!unsaved.size || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || link.target || link.hasAttribute('download') || link.origin !== window.location.origin) return;
      if (link.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      const address = link.pathname + link.search;
      setLeaving(() => () => {
        unsaved.clear();
        router.push(address);
      });
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', follow, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', follow, true);
    };
  }, [unsaved, router]);
  const context = useMemo(() => ({ unsaved, leave }), [unsaved, leave]);
  return (
    <DialogContext value={context}>
      {children}
      {leaving && <DiscardChanges onKeep={() => setLeaving(null)} onDiscard={leaving} />}
    </DialogContext>
  );
}

/** Cancel in a dialog: asks first when something typed would be lost. */
export function CancelButton({ onCancel, disabled }: { onCancel: () => void; disabled?: boolean }) {
  const dialog = useContext(DialogContext);
  return (
    <Button
      variant="secondary"
      type="button"
      disabled={disabled}
      onClick={() => (dialog ? dialog.leave(onCancel) : onCancel())}
    >
      Cancel
    </Button>
  );
}

export function ErrorMessage({ message, retry }: { message: string; retry?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  // The buttons of a long dialog stay in view, so its error may be far from what the person sees.
  useEffect(() => {
    if (box.current?.closest('dialog')) box.current.scrollIntoView({ block: 'nearest' });
  }, [message]);
  return (
    <div className="error-box" role="alert" ref={box}>
      <AlertCircle size={18} />
      <div>
        {message}
        {retry && (
          <button type="button" onClick={retry}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
export function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle size={23} className="spin" />
      <span>Loading your workspace…</span>
    </div>
  );
}
export function Empty({
  title = 'Nothing here yet',
  text,
  action,
  heading: Heading = 'h3',
}: {
  title?: string;
  text?: string;
  action?: ReactNode;
  /** h1 where this is all there is on a page whose header has no heading. */ heading?: 'h1' | 'h3';
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Inbox size={28} />
      </div>
      <Heading>{title}</Heading>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}
export function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  useEffect(() => {
    const timeout = setTimeout(onClose, 4500);
    return () => clearTimeout(timeout);
  }, [onClose]);
  return (
    <div className="toast" role="status">
      <Check size={18} />
      {message}
      <button aria-label="Dismiss notification" onClick={onClose}>
        <X size={16} />
      </button>
    </div>
  );
}
export function SectionTitle({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="section-title">
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}
export const value = (data: FormData, key: string) => String(data.get(key) || '');
export const optional = (data: FormData, key: string) => value(data, key) || undefined;
export const cents = (data: FormData, key: string) => Math.round(Number(data.get(key) || 0) * 100);
