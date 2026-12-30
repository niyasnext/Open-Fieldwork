'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiCollection } from './api';

export function useResource<T>(path: string | null, refresh = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    if (!path) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await api<T>(path);
      if (generation.current === current) setData(result);
    } catch (error) {
      if (generation.current === current) setError(error instanceof Error ? error.message : 'Unable to load data.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void reload();
    return () => {
      // An answer that arrives after this belongs to an earlier request and is dropped.
      generation.current += 1;
    };
  }, [reload, refresh]);
  return { data, error, loading, reload };
}

export function useCollection<T>(path: string | null, refresh = 0) {
  const [data, setData] = useState<{ items: T[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    if (!path) {
      generation.current++;
      setLoading(false);
      return;
    }
    const current = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const result = await apiCollection<T>(path);
      if (generation.current === current) setData(result);
    } catch (error) {
      if (generation.current === current) setError(error instanceof Error ? error.message : 'Unable to load records.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void reload();
    return () => {
      // An answer that arrives after this belongs to an earlier request and is dropped.
      generation.current += 1;
    };
  }, [reload, refresh]);
  return { data, loading, error, reload };
}

export function useDebouncedValue<T>(value: T, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
