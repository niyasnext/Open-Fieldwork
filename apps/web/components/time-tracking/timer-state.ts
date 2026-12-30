'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { TimerSnapshot } from '@/lib/time-types';
import { elapsedSinceSnapshot } from '@/lib/time-presentation';

export function useActiveTimer(userId: string, refresh: number) {
  const [snapshot, setSnapshot] = useState<(TimerSnapshot & { receivedAt: number; userId: string }) | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    try {
      const result = await api<TimerSnapshot>(`timers/active?userId=${encodeURIComponent(userId)}`);
      if (current === generation.current) {
        setSnapshot({ ...result, receivedAt: performance.now(), userId });
        setError('');
      }
    } catch (error) {
      if (current === generation.current)
        setError(error instanceof Error ? error.message : 'Cannot check the active timer.');
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    setSnapshot(null);
    setLoading(true);
    void reload();
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    const interval = setInterval(refreshWhenVisible, 15000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      generation.current += 1;
      clearInterval(interval);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [reload, refresh]);
  return { snapshot: snapshot?.userId === userId ? snapshot : null, error, loading, reload };
}

export function useElapsedTimer(snapshot: (TimerSnapshot & { receivedAt: number }) | null) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!snapshot?.entry) return;
    setNow(performance.now());
    const interval = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(interval);
  }, [snapshot]);
  return snapshot?.entry ? elapsedSinceSnapshot(snapshot.entry.elapsedSeconds, snapshot.receivedAt, now) : 0;
}

export function useRequestKey() {
  const request = useRef<{ body: string; key: string } | null>(null);
  return (body: unknown) => {
    const serialized = JSON.stringify(body);
    if (request.current?.body !== serialized) request.current = { body: serialized, key: crypto.randomUUID() };
    return request.current.key;
  };
}
