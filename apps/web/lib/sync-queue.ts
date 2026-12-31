// (Location timers and notes created while offline): changes made without a connection wait on this device in order and sync when it returns.
// Pure helpers; the browser storage and network live in lib/sync-store.ts.

export type SyncKind =
  'timer.start' | 'timer.stop' | 'note.create' | 'file.upload' | 'checklist.asset' | 'checklist.save';
export type SyncState = 'pending' | 'syncing' | 'failed';
/** What a queued timer start shows until it syncs (taken from the form when it was tapped). */
export type TimerDisplay = {
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  payable: boolean;
  jobTitle?: string | null;
  assessmentTitle?: string | null;
  /** A break's length, for its reminder offline too. */ breakMinutes?: number | null;
};
export type SyncItem = {
  /** Also the idempotency key the server uses, so a change that reached it before the connection dropped is not repeated. */
  id: string;
  kind: SyncKind;
  label: string;
  path: string;
  body: Record<string, unknown>;
  /** When it was saved on this device (the time sent as clientAt). */
  createdAt: string;
  state: SyncState;
  attempts: number;
  error?: string;
  /** A record this change creates before the server knows it ("local-…"); later changes may refer to it. */
  localId?: string;
  userId?: string;
  display?: TimerDisplay;
  /** The job a note or file belongs to, or the checklist an image or answers belong to (to show them there). */
  jobId?: string;
  instanceId?: string;
  /** A note's text, shown with the job's notes until it syncs. */
  preview?: string;
  /** A file kept in this device's file store (lib/offline-files.ts) under this change's id until it uploads. */
  file?: { name: string; type: string; size: number };
};
export const LOCAL_PREFIX = 'local-';
export const isLocalId = (value: string | null | undefined) => !!value && value.startsWith(LOCAL_PREFIX);
export const storageKey = (userId: string) => `open-fieldwork.sync-queue.v1.${userId}`;

/** Changes that send the time they were made on the device. */
export const stamped = (kind: SyncKind) =>
  kind === 'timer.start' || kind === 'timer.stop' || kind === 'note.create' || kind === 'checklist.save';
/** A file upload asks for an upload address (the change's path), sends the file there, then completes it. */
export const isUpload = (kind: SyncKind) => kind === 'file.upload' || kind === 'checklist.asset';
export const completePath = (kind: SyncKind, id: string) =>
  kind === 'file.upload'
    ? `attachments/${encodeURIComponent(id)}/complete`
    : `checklist-assets/${encodeURIComponent(id)}/complete`;
/** The id of what a change created on the server (a timer entry, a note, a file or checklist image). */
export function serverIdOf(kind: SyncKind, data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const value = kind.startsWith('timer.')
    ? (data as { entry?: { id?: unknown } }).entry?.id
    : (data as { id?: unknown }).id;
  return typeof value === 'string' ? value : null;
}
/**
 * Whether a file the storage service did not accept is tried again: a lost connection always; an expired address or a
 * storage error a few times (each try asks for a new address); anything else is a refusal.
 */
export function uploadRetry(status: number | null, attempts: number) {
  return status === null || ((status === 403 || status >= 500) && attempts < 4);
}

/**
 * Checklist answers saved on this device are saved on top of each other, so a save waiting behind another
 * carries the version after it; the server refuses it ("Checklist changed") if someone else saved meanwhile.
 */
export function checklistVersion(queue: SyncItem[], instanceId: string, serverVersion: number) {
  const last = [...queue]
    .reverse()
    .find((item) => item.kind === 'checklist.save' && item.instanceId === instanceId && item.state !== 'failed');
  return last ? Number(last.body.version) + 1 : serverVersion;
}
/** The answers last saved on this device for a checklist that have not synced (or could not). */
export function checklistDraft(queue: SyncItem[], instanceId: string, states: SyncState[] = ['pending', 'syncing']) {
  const last = [...queue]
    .reverse()
    .find((item) => item.kind === 'checklist.save' && item.instanceId === instanceId && states.includes(item.state));
  return last ? { item: last, answers: last.body.answers as Record<string, unknown> } : null;
}

/** The stored queue; anything unreadable is dropped, and an item interrupted while sending is sent again. */
export function readQueue(raw: string | null): SyncItem[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item): item is SyncItem =>
          !!item &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.path === 'string' &&
          typeof item.kind === 'string',
      )
      .map((item) => (item.state === 'syncing' ? { ...item, state: 'pending' as const } : item));
  } catch {
    return [];
  }
}

/** Replaces local ids a change refers to with the ids the server gave them. */
export function resolveLocal<T extends Pick<SyncItem, 'path' | 'body'>>(item: T, refs: Record<string, string>): T {
  let text = JSON.stringify({ path: item.path, body: item.body });
  for (const [local, server] of Object.entries(refs)) text = text.split(local).join(server);
  const resolved = JSON.parse(text) as { path: string; body: Record<string, unknown> };
  return { ...item, path: resolved.path, body: resolved.body };
}
export const referencesOf = (item: Pick<SyncItem, 'path' | 'body'>) =>
  JSON.stringify({ path: item.path, body: item.body }).match(new RegExp(`${LOCAL_PREFIX}[0-9a-f-]{36}`, 'g')) ?? [];

/**
 * The next change to send: the first pending one in order. A change that refers to a local record waits until the
 * change that creates it has synced; if that one failed, the dependent change fails with it.
 */
export function nextItem(queue: SyncItem[]): SyncItem | null {
  for (const item of queue) {
    if (item.state === 'syncing') return null;
    if (item.state !== 'pending') continue;
    const waiting = referencesOf(item).some((ref) =>
      queue.some((other) => other !== item && other.localId === ref && other.state !== 'failed'),
    );
    if (!waiting) return item;
    return null;
  }
  return null;
}

/** After a change synced: it leaves the queue, and a local record it created maps to the server's id. */
export function afterSuccess(
  queue: SyncItem[],
  refs: Record<string, string>,
  item: SyncItem,
  serverId?: string | null,
) {
  const nextRefs = item.localId && serverId ? { ...refs, [item.localId]: serverId } : refs;
  return { queue: queue.filter((row) => row.id !== item.id), refs: nextRefs };
}
/**
 * After a change did not sync: a lost connection or an unavailable server leaves it pending for the next try; a
 * refusal marks it failed with the server's message, and changes that refer to what it would have created fail too.
 */
export function afterFailure(queue: SyncItem[], item: SyncItem, problem: { retry: boolean; message: string }) {
  if (problem.retry)
    return queue.map((row) =>
      row.id === item.id ? { ...row, state: 'pending' as const, attempts: row.attempts + 1 } : row,
    );
  const failed = new Set([item.id]);
  const created = new Set(item.localId ? [item.localId] : []);
  return queue.map((row) => {
    if (row.id === item.id)
      return { ...row, state: 'failed' as const, attempts: row.attempts + 1, error: problem.message };
    if (referencesOf(row).some((ref) => created.has(ref)) && !failed.has(row.id)) {
      failed.add(row.id);
      if (row.localId) created.add(row.localId);
      return { ...row, state: 'failed' as const, error: 'Waits for a change that could not sync.' };
    }
    return row;
  });
}

/**
 * Whether to try again later: no response at all, the server unavailable (502–504), a request timeout or too many
 * requests, or a plain-text 500 from the web proxy when the API cannot be reached. The API's own errors come back as
 * JSON.
 */
export function retryable(status: number | null, jsonBody: boolean) {
  return status === null || [408, 429, 502, 503, 504].includes(status) || (status === 500 && !jsonBody);
}

/** The banner: how long the device has been offline. */
export function offlineLabel(since: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return 'Offline for less than a minute';
  if (minutes < 60) return `Offline for ${minutes} min`;
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  return `Offline for ${hours} h${rest ? ` ${rest} min` : ''}`;
}
export function queueCounts(queue: SyncItem[]) {
  return {
    waiting: queue.filter((item) => item.state !== 'failed').length,
    failed: queue.filter((item) => item.state === 'failed').length,
  };
}
/** "Waiting to sync until online", the attempt in progress, or why it failed. */
export function itemStatus(item: SyncItem, online: boolean) {
  if (item.state === 'failed') return item.error ? `Could not sync: ${item.error}` : 'Could not sync';
  if (item.state === 'syncing') return 'Syncing…';
  return online ? 'Waiting to sync' : 'Waiting to sync until online';
}

export type TimerLike = {
  id: string;
  startedAt: string;
  categoryName: string;
  categoryCode?: string;
  breakMinutes?: number | null;
  payable: boolean;
  job?: { title: string } | null;
  assessment?: { request: { title: string } } | null;
  pendingSync?: boolean;
};
/**
 * The timer a person sees: the server's active timer with that person's unsynced starts, switches and stops
 * applied in order. A start that has not synced shows from the moment it was tapped.
 */
export function localTimer<T extends TimerLike>(
  server: T | null,
  queue: SyncItem[],
  userId: string,
): T | TimerLike | null {
  let entry: T | TimerLike | null = server;
  for (const item of queue) {
    if (item.state === 'failed') continue;
    if (item.kind === 'timer.start' && item.userId === userId && item.localId && item.display) {
      entry = {
        id: item.localId,
        startedAt: item.createdAt,
        categoryName: item.display.categoryName,
        categoryCode: item.display.categoryCode,
        ...(item.display.breakMinutes ? { breakMinutes: item.display.breakMinutes } : {}),
        payable: item.display.payable,
        job: item.display.jobTitle ? { title: item.display.jobTitle } : null,
        assessment: item.display.assessmentTitle ? { request: { title: item.display.assessmentTitle } } : null,
        pendingSync: true,
      };
    } else if (item.kind === 'timer.stop' && entry && item.path === `timers/${entry.id}/stop`) {
      entry = null;
    }
  }
  return entry;
}
