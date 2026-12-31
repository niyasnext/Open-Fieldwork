// The changes one person made on this device and their sending: the queue in localStorage, its files in IndexedDB.
// The page has one store per person. The screens that show it are mounted again on every navigation, so what is
// waiting, and a send in progress, must not belong to one of them.
import { dropFile, keepFile, readFile } from './offline-files';
import {
  afterFailure,
  afterSuccess,
  completePath,
  isUpload,
  nextItem,
  queueCounts,
  readQueue,
  referencesOf,
  resolveLocal,
  retryable,
  serverIdOf,
  stamped,
  storageKey,
  uploadRetry,
  type SyncItem,
  type SyncKind,
  type TimerDisplay,
} from './sync-queue';

/** A change the app can keep on this device while offline. */
export type Change = {
  kind: SyncKind;
  label: string;
  path: string;
  body: Record<string, unknown>;
  localId?: string;
  userId?: string;
  display?: TimerDisplay;
  jobId?: string;
  instanceId?: string;
  preview?: string;
  file?: File;
};
export type SyncSnapshot = {
  queue: SyncItem[];
  /** The server's ids for records made on this device. */
  refs: Record<string, string>;
  online: boolean;
  offlineSince: number | null;
  /** The server no longer knows this person here; what waits is sent after they sign in again. */
  signedOut: boolean;
};
type Answer = { status: number | null; data: unknown; json: boolean };
type Sent = { ok: true; data: unknown } | { ok: false; retry: boolean; signIn?: boolean; message: string };

async function ask(path: string, options: RequestInit): Promise<Answer> {
  try {
    const response = await fetch(`/api/v1/${path}`, { credentials: 'include', ...options });
    const text = await response.text();
    try {
      return { status: response.status, data: text ? JSON.parse(text) : null, json: true };
    } catch {
      return { status: response.status, data: null, json: false };
    }
  } catch {
    return { status: null, data: null, json: false };
  }
}
async function send(path: string, body: Record<string, unknown>): Promise<Sent> {
  const { status, data, json } = await ask(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (status === null) return { ok: false, retry: true, message: 'No connection' };
  if (status >= 200 && status < 300) return { ok: true, data };
  const message =
    (data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : '') ||
    `The server answered ${status}`;
  return { ok: false, retry: retryable(status, json), signIn: status === 401, message };
}
/**
 * One change. A file upload asks for an upload address under the change's key, sends the file there and
 * completes it; asking again after an interruption returns the same file, and a finished one is not sent twice.
 */
async function perform(
  kind: SyncKind,
  path: string,
  body: Record<string, unknown>,
  file: Blob | null,
  attempts: number,
): Promise<Sent> {
  if (!isUpload(kind)) return send(path, body);
  const begun = await send(path, body);
  if (!begun.ok) return begun;
  const asked = begun.data as { id: string; status?: string; uploadUrl: string | null };
  if (asked.status !== 'READY') {
    if (!file) return { ok: false, retry: false, message: 'The file is no longer on this device' };
    let put: Response;
    try {
      put = await fetch(asked.uploadUrl!, {
        method: 'PUT',
        headers: { 'Content-Type': String(body.contentType) },
        body: file,
      });
    } catch {
      return { ok: false, retry: true, message: 'No connection' };
    }
    if (!put.ok)
      return {
        ok: false,
        retry: uploadRetry(put.status, attempts),
        message: 'The file storage did not accept the file',
      };
    const done = await send(completePath(kind, asked.id), {});
    if (!done.ok) return done;
  }
  return { ok: true, data: asked };
}

function createSyncStore(userId: string) {
  const key = storageKey(userId),
    refsKey = `${key}.refs`;
  const listeners = new Set<() => void>();
  let rows: SyncItem[] = [];
  // The last write did not fit in the browser's storage, so this page knows more than the stored copy.
  let ahead = false;
  let sending: string | null = null;
  let running = false;
  let announce: (synced: number) => void = () => {};
  let state: SyncSnapshot = { queue: [], refs: {}, online: true, offlineSince: null, signedOut: false };

  const publish = (patch: Partial<SyncSnapshot>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const show = () =>
    publish({ queue: rows.map((row) => (row.id === sending ? { ...row, state: 'syncing' as const } : row)) });
  /** The queue as it is now: other tabs of the browser add to the same stored copy. */
  const current = () => {
    if (ahead) return rows;
    try {
      return readQueue(localStorage.getItem(key));
    } catch {
      return rows;
    }
  };
  /** Changes the queue; false when the browser had no room to store it. */
  function change(edit: (queue: SyncItem[]) => SyncItem[]) {
    rows = edit(current());
    try {
      if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
      else localStorage.removeItem(key);
      ahead = false;
    } catch {
      ahead = true;
    }
    show();
    return !ahead;
  }
  // Server ids for records made on this device stay known after the queue empties: an open form may still refer to them.
  function setRefs(refs: Record<string, string>) {
    publish({ refs });
    try {
      localStorage.setItem(refsKey, JSON.stringify(refs));
    } catch {}
  }
  /** Reads what is stored, on opening and after another tab changed it. */
  function reload() {
    rows = current();
    show();
    try {
      publish({ refs: JSON.parse(localStorage.getItem(refsKey) || '{}') as Record<string, string> });
    } catch {}
  }
  function goOffline() {
    if (state.online) publish({ online: false, offlineSince: Date.now() });
  }
  function goOnline() {
    if (!state.online) publish({ online: true, offlineSince: null });
  }

  /**
   * Whether the browser is signed in as this person. After their session has ended someone else may have signed in here,
   * and a change must never be sent in another person's name.
   */
  async function signedIn() {
    const { status, data, json } = await ask('auth/me', { cache: 'no-store' });
    if (retryable(status, json)) {
      goOffline();
      return false;
    }
    goOnline();
    const user = (data as { user?: { id?: string } } | null)?.user ?? (data as { id?: string } | null);
    const theirs = status === 200 && user?.id === userId;
    if ((status === 200 || status === 401) && state.signedOut === theirs) publish({ signedOut: !theirs });
    return theirs;
  }
  async function drain() {
    let synced = 0;
    try {
      if (!nextItem(current()) || !(await signedIn())) return;
      for (;;) {
        const item = nextItem(current());
        if (!item) break;
        sending = item.id;
        show();
        const resolved = resolveLocal(item, state.refs);
        const file = isUpload(item.kind) ? await readFile(item.id) : null;
        const result = await perform(item.kind, resolved.path, resolved.body, file, item.attempts);
        sending = null;
        if (result.ok) {
          const next = afterSuccess(current(), state.refs, item, serverIdOf(item.kind, result.data));
          if (next.refs !== state.refs) setRefs(next.refs);
          change(() => next.queue);
          synced++;
          goOnline();
          if (item.file) await dropFile(item.id);
        } else if (result.signIn) {
          show();
          publish({ signedOut: true });
          break;
        } else {
          change((queue) => afterFailure(queue, item, result));
          if (result.retry) {
            goOffline();
            break;
          }
          goOnline();
        }
      }
    } finally {
      sending = null;
      if (synced) announce(synced);
    }
  }
  // One tab syncs a person's queue at a time (the browser's tabs share it and follow it through storage events); where
  // locks are unavailable, idempotency keys keep a second sender harmless.
  async function sync() {
    if (running) return;
    running = true;
    try {
      if (typeof navigator !== 'undefined' && navigator.locks)
        await navigator.locks.request(`${key}.sync`, { ifAvailable: true }, async (lock) => {
          if (lock) await drain();
        });
      else await drain();
    } finally {
      running = false;
    }
  }

  /** Sends a change now, or keeps it on this device when it cannot be sent (or earlier changes still wait). */
  async function submit(asked: Change): Promise<{ queued: true } | { queued: false; data: unknown }> {
    const resolved = resolveLocal(asked, state.refs);
    // One key for the change, whether it is sent now or kept: a send that reached the server before the connection dropped
    // is then not applied twice when the kept change syncs (an interrupted upload continues with the same file).
    const id = typeof resolved.body.idempotencyKey === 'string' ? resolved.body.idempotencyKey : crypto.randomUUID();
    const keep = async () => {
      const createdAt = new Date().toISOString();
      // A file waits in this device's file store; if the browser cannot keep it, the change is not kept either.
      if (asked.file) {
        try {
          await keepFile(id, asked.file);
        } catch {
          throw new Error('This device cannot keep the file until you are back online. Try again with a connection.');
        }
      }
      // A change kept offline syncs later under its own idempotency key; timers, notes and checklist answers also carry the
      // time they were made.
      const item: SyncItem = {
        id,
        kind: asked.kind,
        label: asked.label,
        path: resolved.path,
        body: { ...resolved.body, idempotencyKey: id, ...(stamped(asked.kind) ? { clientAt: createdAt } : {}) },
        createdAt,
        state: 'pending',
        attempts: 0,
        localId: asked.localId,
        userId: asked.userId,
        display: asked.display,
        jobId: asked.jobId,
        instanceId: asked.instanceId,
        preview: asked.preview,
        file: asked.file ? { name: asked.file.name, type: asked.file.type, size: asked.file.size } : undefined,
      };
      if (!change((queue) => [...queue, item])) {
        discard(id);
        throw new Error('This device has no room to keep the change. Try again with a connection.');
      }
      return { queued: true as const };
    };
    // A change that refers to something still waiting on this device (an image in a checklist's answers) waits behind it.
    if (!state.online || state.signedOut || queueCounts(current()).waiting || referencesOf(resolved).length)
      return keep();
    const result = await perform(
      asked.kind,
      resolved.path,
      { ...resolved.body, idempotencyKey: id },
      asked.file ?? null,
      0,
    );
    if (result.ok) {
      goOnline();
      return { queued: false as const, data: result.data };
    }
    if (result.signIn) {
      publish({ signedOut: true });
      return keep();
    }
    if (result.retry) {
      goOffline();
      return keep();
    }
    throw new Error(result.message);
  }
  function retry(id: string) {
    change((queue) =>
      queue.map((row) => (row.id === id ? { ...row, state: 'pending' as const, attempts: 0, error: undefined } : row)),
    );
    void sync();
  }
  function discard(id: string) {
    const item = rows.find((row) => row.id === id);
    change((queue) => queue.filter((row) => row.id !== id));
    if (item?.file) void dropFile(id);
  }
  /** For signing out: this person's changes and files leave the device; those of other people stay. */
  async function clear() {
    const files = current().filter((row) => row.file);
    change(() => []);
    publish({ refs: {} });
    try {
      localStorage.removeItem(refsKey);
    } catch {}
    for (const item of files) await dropFile(item.id);
  }

  reload();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => state,
    /** A signed-in screen opened: what is stored is read again, and `synced` hears how many changes were sent. */
    open(synced: (count: number) => void) {
      announce = synced;
      publish({ signedOut: false });
      reload();
    },
    reload,
    goOffline,
    goOnline,
    sync,
    submit,
    retry,
    discard,
    clear,
  };
}
export type SyncStore = ReturnType<typeof createSyncStore>;

const stores = new Map<string, SyncStore>();
export function syncStore(userId: string) {
  let store = stores.get(userId);
  if (!store) stores.set(userId, (store = createSyncStore(userId)));
  return store;
}
