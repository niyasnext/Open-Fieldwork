'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiAll, apiCollection, outOfReach } from './api';

/**
 * Loads a path, and loads it again when `refresh` changes. While the server cannot be reached, what is already shown
 * stays: the page says that it is offline, and somebody may be in the middle of a form on it.
 */
export function useResource<T>(path: string | null, refresh = 0, load: (path: string) => Promise<T> = api) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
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
    try {
      const result = await load(path);
      if (generation.current !== current) return;
      shown.current = path;
      setData(result);
    } catch (error) {
      if (generation.current !== current || (shown.current === path && outOfReach(error))) return;
      setError(error instanceof Error ? error.message : 'Unable to load data.');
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
  return { data, error, loading, reload };
}
/** All rows of a list that answers in pages, for views that must not leave any out. */
export const useAll = <T>(path: string | null, refresh = 0) => useResource<T[]>(path, refresh, apiAll);

/** A page of a list, with the number of all its rows. */
export const useCollection = <T>(path: string | null, refresh = 0) =>
  useResource<{ items: T[]; total: number }>(path, refresh, apiCollection);

export function useDebouncedValue<T>(value: T, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
