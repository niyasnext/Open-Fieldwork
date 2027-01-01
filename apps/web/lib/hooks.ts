'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, apiAll, apiCollection, ApiError, outOfReach } from './api';

/**
 * Loads a path, and loads it again when `refresh` changes. While the server cannot be reached, what is already shown
 * stays: the page says that it is offline, and somebody may be in the middle of a form on it.
 */
export function useResource<T>(path: string | null, refresh = 0, load: (path: string) => Promise<T> = api) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  /** The HTTP status of a refusal, null for no error or no answer. */
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const shown = useRef<string | null>(null);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    if (!path) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setStatus(null);
    try {
      const result = await load(path);
      if (generation.current !== current) return;
      shown.current = path;
      setData(result);
    } catch (error) {
      if (generation.current !== current || (shown.current === path && outOfReach(error))) return;
      setError(error instanceof Error ? error.message : 'Unable to load data.');
      setStatus(error instanceof ApiError ? error.status : null);
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [path, load]);
  useEffect(() => {
    void reload();
    return () => {
      // An answer that arrives after this belongs to an earlier request and is dropped.
      generation.current += 1;
    };
  }, [reload, refresh]);
  return { data, error, status, loading, reload };
}
/** All rows of a list that answers in pages, for views that must not leave any out. */
export const useAll = <T>(path: string | null, refresh = 0) => useResource<T[]>(path, refresh, apiAll);

/** A page of a list, with the number of all its rows. */
export const useCollection = <T>(path: string | null, refresh = 0) =>
  useResource<{ items: T[]; total: number }>(path, refresh, apiCollection);

const phoneWidth = '(max-width: 760px)';
/** Whether the screen is as narrow as a phone, where lists are cards (`table.stack`). */
export const usePhone = () =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(phoneWidth);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    () => window.matchMedia(phoneWidth).matches,
    () => false,
  );

export function useDebouncedValue<T>(value: T, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/**
 * A form that an address can open: `?new=1` comes from "New" in the header and from links on client and property pages.
 * Closing the form takes the word out of the address, so that reloading does not open it again and the link works twice.
 */
export function useCreateForm(allowed = true) {
  const asked = useSearchParams().get('new') === '1' && allowed;
  const [open, setOpen] = useState(asked);
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) {
    setSeen(asked);
    if (asked) setOpen(true);
  }
  const change = useCallback((next: boolean) => {
    setOpen(next);
    if (next) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('new')) return;
    for (const key of ['new', 'clientId', 'propertyId']) url.searchParams.delete(key);
    window.history.replaceState(null, '', url);
  }, []);
  return [open, change] as const;
}
