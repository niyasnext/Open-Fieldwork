'use client';

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { CloudOff, LogIn, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { date, time } from '@/lib/api';
import { itemStatus, offlineLabel, queueCounts, storageKey, type SyncItem } from '@/lib/sync-queue';
import { syncStore, type SyncStore } from '@/lib/sync-store';
import { Button, Modal } from './ui';

type SyncContextValue = {
  queue: SyncItem[];
  online: boolean;
  offlineSince: number | null;
  /** Their session has ended: what waits is sent once they sign in again. */
  signedOut: boolean;
  signIn: () => void;
  /** Sends a change now, or keeps it on this device when there is no connection (or earlier changes still wait). */
  submit: SyncStore['submit'];
  retry: (id: string) => void;
  discard: (id: string) => void;
  syncNow: () => void;
  /** The server's id for a record created on this device once it has synced, else the id. */
  resolve: (id: string) => string;
};
const SyncContext = createContext<SyncContextValue | null>(null);
export function useSync() {
  const value = useContext(SyncContext);
  if (!value) throw new Error('useSync needs a SyncProvider');
  return value;
}
const DATA_CACHE = 'open-fieldwork-data-v1';
/** Signed-in data kept for offline use is removed on sign-in and sign-out. */
export async function clearOfflineData() {
  try {
    if (typeof caches !== 'undefined') await caches.delete(DATA_CACHE);
  } catch {}
}
/** Unsynced changes a sign-out would discard. */
export const unsyncedCount = (userId: string) => syncStore(userId).snapshot().queue.length;
export const discardUnsynced = (userId: string) => syncStore(userId).clear();

/**
 * Gives the screens the changes waiting on this device (lib/sync-store.ts), and has them sent when the connection
 * returns. Also registers the service worker that lets the app open offline.
 */
export function SyncProvider({
  userId,
  onSynced,
  onSignIn,
  children,
}: {
  userId: string;
  onSynced: (message: string) => void;
  onSignIn: () => void;
  children: React.ReactNode;
}) {
  const store = syncStore(userId);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const { queue, refs, online, offlineSince, signedOut } = state;
  useEffect(() => {
    const { goOffline, goOnline, sync } = store;
    store.open((count) => onSynced(count === 1 ? '1 change synced.' : `${count} changes synced.`));
    if (typeof navigator !== 'undefined' && !navigator.onLine) goOffline();
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator)
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    const onOnline = () => {
      goOnline();
      void sync();
    };
    const key = storageKey(userId);
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === `${key}.refs`) store.reload();
    };
    // The service worker says when it answered from its cache because the network failed, and when it got through again.
    const onWorker = (event: MessageEvent) => {
      const data = event.data as { type?: string; state?: string } | null;
      if (data?.type !== 'open-fieldwork-connectivity') return;
      if (data.state === 'offline') goOffline();
      else onOnline();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', goOffline);
    window.addEventListener('storage', onStorage);
    navigator.serviceWorker?.addEventListener('message', onWorker);
    // A page opened from the cache cannot tell it is offline until something reaches for the server.
    fetch('/api/v1/health', { cache: 'no-store' })
      .then((response) => {
        if (response.ok) onOnline();
      })
      .catch(goOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('storage', onStorage);
      navigator.serviceWorker?.removeEventListener('message', onWorker);
    };
  }, [onSynced, store, userId]);

  // While changes wait or the connection is down, check every 15 seconds: the device can be "online" with no server.
  const waiting = queueCounts(queue).waiting;
  useEffect(() => {
    if (!waiting && online) return;
    const timer = setInterval(async () => {
      if (waiting) {
        void store.sync();
        return;
      }
      try {
        const response = await fetch('/api/v1/health', { cache: 'no-store' });
        if (response.ok) store.goOnline();
      } catch {
        store.goOffline();
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [online, store, waiting]);

  const value = useMemo(
    () => ({
      queue,
      online,
      offlineSince,
      signedOut,
      signIn: onSignIn,
      submit: store.submit,
      retry: store.retry,
      discard: store.discard,
      syncNow: () => void store.sync(),
      resolve: (id: string) => refs[id] ?? id,
    }),
    [queue, refs, online, offlineSince, signedOut, onSignIn, store],
  );
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

/** The header's connection label: connected, or offline while changes wait on this device. */
export function ConnectionLabel() {
  const { online } = useSync();
  return (
    <span className={`secure-label${online ? '' : ' offline'}`}>
      <span />
      {online ? 'Workspace connected' : 'Offline'}
    </span>
  );
}

/**
 * A banner while offline (how long, and what waits), while syncing, or when changes could not sync. When the session has
 * ended it leads to the sign-in page instead of the queue.
 */
export function SyncBanner() {
  const { queue, online, offlineSince, signedOut, signIn } = useSync();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (online) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [online]);
  const { waiting, failed } = queueCounts(queue);
  if (online && !waiting && !failed) return open ? <SyncQueueDialog onClose={() => setOpen(false)} /> : null;
  const changes = (count: number) => `${count} ${count === 1 ? 'change' : 'changes'}`;
  if (online && signedOut && waiting)
    return (
      <button type="button" className="sync-banner offline" onClick={signIn} aria-live="polite">
        <LogIn size={14} />
        <span>Your session has ended. Sign in to sync {changes(waiting)} kept on this device.</span>
        <span className="sync-banner-action">Sign in</span>
      </button>
    );
  const text = !online
    ? `${offlineLabel(offlineSince ?? now, now)}${waiting ? ` · ${changes(waiting)} waiting to sync` : ''}`
    : waiting
      ? `Syncing ${changes(waiting)}…`
      : `${changes(failed)} could not sync`;
  return (
    <>
      <button
        type="button"
        className={`sync-banner ${!online ? 'offline' : failed && !waiting ? 'failed' : 'syncing'}`}
        onClick={() => setOpen(true)}
        aria-live="polite"
      >
        {online ? <RefreshCw size={14} /> : <CloudOff size={14} />}
        <span>{text}</span>
        {failed > 0 && waiting > 0 && <span> · {changes(failed)} could not sync</span>}
        <span className="sync-banner-action">View sync queue</span>
      </button>
      {open && <SyncQueueDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SyncQueueDialog({ onClose }: { onClose: () => void }) {
  const { queue, online, retry, discard, syncNow } = useSync();
  const [confirming, setConfirming] = useState<string | null>(null);
  return (
    <Modal
      title="Sync queue"
      subtitle="Changes saved on this device. Others see them once they sync. Signing out discards changes that have not synced."
      onClose={onClose}
    >
      {queue.length ? (
        <ul className="settings-list sync-list">
          {queue.map((item) => (
            <li key={item.id} className={item.state}>
              <div>
                <strong>{item.label}</strong>
                <small className="muted">
                  Saved {date(item.createdAt)} at {time(item.createdAt)} · {itemStatus(item, online)}
                </small>
              </div>
              <div className="action-group">
                {item.state === 'failed' && (
                  <Button variant="ghost" onClick={() => retry(item.id)}>
                    <RotateCcw size={14} />
                    Try again
                  </Button>
                )}
                {item.state !== 'syncing' &&
                  (confirming === item.id ? (
                    <Button
                      variant="danger"
                      onClick={() => {
                        discard(item.id);
                        setConfirming(null);
                      }}
                    >
                      Discard change
                    </Button>
                  ) : (
                    <Button variant="ghost" aria-label={`Discard ${item.label}`} onClick={() => setConfirming(item.id)}>
                      <Trash2 size={14} />
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Everything is synced.</p>
      )}
      <footer className="form-footer">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        {queue.some((item) => item.state === 'pending') && (
          <Button onClick={syncNow}>
            <RefreshCw size={14} />
            Sync now
          </Button>
        )}
      </footer>
    </Modal>
  );
}
