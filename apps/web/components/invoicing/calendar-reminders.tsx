'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { api } from '@/lib/api';
import type { InvoicingPage, InvoicingReminder } from '@/lib/invoicing-types';
import { InvoicingStatus } from './shared';

export function useCalendarInvoicing(from: string, to: string, state: string, enabled: boolean, refresh: number) {
  const [data, setData] = useState<InvoicingReminder[]>([]),
    [loading, setLoading] = useState(enabled),
    [error, setError] = useState('');
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    if (!enabled) {
      setData([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const rows: InvoicingReminder[] = [];
      let offset = 0;
      for (;;) {
        const query = new URLSearchParams({
          from,
          to,
          limit: '100',
          offset: String(offset),
          ...(state ? { state } : {}),
        });
        const page = await api<InvoicingPage>(`invoicing-reminders?${query}`);
        if (generation.current !== current) return;
        rows.push(...page.items);
        if (!page.hasMore) break;
        if (!page.items.length)
          throw new Error('The reminder calendar could not load all pages. Refresh to try again.');
        offset += page.items.length;
      }
      if (generation.current === current) setData(rows);
    } catch (error) {
      if (generation.current === current) {
        setData([]);
        setError(error instanceof Error ? error.message : 'Unable to load internal invoicing reminders.');
      }
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [from, to, state, enabled]);
  useEffect(() => {
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [reload, refresh]);
  return { data, loading, error, reload };
}

export function CalendarInvoicingCard({
  reminder,
  compact,
  onClick,
}: {
  reminder: InvoicingReminder;
  compact?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`calendar-visit calendar-invoicing ${compact ? 'compact' : ''} ${reminder.state !== 'OPEN' ? 'resolved' : ''}`}
    >
      <div className="appointment-kind">
        <FileText size={11} />
        Internal invoicing
      </div>
      <div className="calendar-visit-time">All day · staff reminder</div>
      <strong>
        {reminder.state === 'OPEN' ? 'Prepare invoice' : 'Invoicing history'} · #{reminder.jobNumber}
      </strong>
      <span>{reminder.jobTitle}</span>
      <small>
        {reminder.client.name} · {reminder.assignee?.name || 'Unassigned'}
      </small>
      <InvoicingStatus reminder={reminder} />
    </button>
  );
}
