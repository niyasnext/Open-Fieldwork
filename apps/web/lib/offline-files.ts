// Files kept on this device until they upload.
// Browser storage (IndexedDB), keyed by the sync-queue change that uploads them; removed once uploaded or discarded.

const DATABASE = 'open-fieldwork-offline',
  STORE = 'files';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('This browser cannot keep files offline'));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('This browser cannot keep files offline'));
  });
}
async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode),
        request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? request.error);
      transaction.onabort = () => reject(transaction.error ?? new Error('Storage was interrupted'));
    });
  } finally {
    db.close();
  }
}

/** Keeps a file for a change; rejects when the browser has no room or no storage (the change is then not kept). */
export async function keepFile(key: string, file: Blob) {
  await run('readwrite', (store) => store.put(file, key));
}
export async function readFile(key: string): Promise<Blob | null> {
  try {
    return (await run<Blob | undefined>('readonly', (store) => store.get(key) as IDBRequest<Blob | undefined>)) ?? null;
  } catch {
    return null;
  }
}
export async function dropFile(key: string) {
  try {
    await run('readwrite', (store) => store.delete(key));
  } catch {}
}
