// Armazenamento permanente no aparelho (IndexedDB): músicas e configurações.
// As músicas ficam guardadas como arquivos (Blob), então tocam sem internet.

export interface StoredTrack {
  id: string;
  name: string; // nome do arquivo original
  title: string;
  artist: string;
  mime: string;
  size: number;
  source: 'local' | 'drive';
  driveId: string;
  md5: string;
  modified: string;
  addedAt: number;
  blob: Blob;
}

const DB_NAME = 'life-player';
const DB_VERSION = 1;
const TRACKS = 'tracks';
const SETTINGS = 'settings';

let dbPromise: Promise<IDBDatabase | null> | null = null;

/** Abre o banco. Devolve null quando o navegador não permite (ex.: aba privada). */
export const openDb = (): Promise<IDBDatabase | null> => {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') {
          resolve(null);
          return;
        }
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(TRACKS)) {
            db.createObjectStore(TRACKS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(SETTINGS)) {
            db.createObjectStore(SETTINGS, { keyPath: 'key' });
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close();
          resolve(db);
        };
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
};

const run = async <T>(
  store: string,
  mode: IDBTransactionMode,
  operation: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> => {
  const db = await openDb();
  if (!db) {
    throw new Error('Armazenamento indisponível neste navegador.');
  }
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = operation(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Operação cancelada.'));
  });
};

export const storageAvailable = async (): Promise<boolean> => (await openDb()) !== null;

export const listTracks = (): Promise<StoredTrack[]> => run<StoredTrack[]>(TRACKS, 'readonly', (s) => s.getAll());

export const saveTrack = async (track: StoredTrack): Promise<void> => {
  await run(TRACKS, 'readwrite', (s) => s.put(track));
};

export const deleteTrack = async (id: string): Promise<void> => {
  await run(TRACKS, 'readwrite', (s) => s.delete(id));
};

export const getSetting = async <T>(key: string): Promise<T | undefined> => {
  try {
    const row = await run<{ key: string; value: T } | undefined>(SETTINGS, 'readonly', (s) => s.get(key));
    return row ? row.value : undefined;
  } catch {
    return undefined;
  }
};

export const setSetting = async (key: string, value: unknown): Promise<void> => {
  try {
    await run(SETTINGS, 'readwrite', (s) => s.put({ key, value }));
  } catch {
    // configurações são opcionais: se falhar, o app continua funcionando
  }
};

/** Pede ao navegador para não apagar as músicas quando faltar espaço. */
export const requestPersistentStorage = async (): Promise<void> => {
  try {
    if (navigator.storage && navigator.storage.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // ignorado
  }
};

/** Espaço livre estimado em bytes (null se o navegador não informa). */
export const freeSpace = async (): Promise<number | null> => {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      if (typeof quota === 'number' && typeof usage === 'number') {
        return Math.max(0, quota - usage);
      }
    }
  } catch {
    // ignorado
  }
  return null;
};

export const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
