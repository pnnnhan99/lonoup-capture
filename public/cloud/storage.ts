import { openDB, type DBSchema } from 'idb';
import { initialSettings } from '../../src/capture/defaults';
import type { CaptureStore } from '../../src/capture/store';
import { CaptureError } from '../../src/capture/input';

export type Capture = ReturnType<CaptureStore['capture']>;
export type State = {
  settings: typeof initialSettings;
  brands: ReturnType<CaptureStore['brands']>;
  presets: ReturnType<CaptureStore['presets']>;
  backgrounds: ReturnType<CaptureStore['backgrounds']>;
  captures: Capture[];
};
interface Library extends DBSchema {
  files: { key: string; value: Blob };
  catalog: { key: string; value: State };
}
function open() {
  return openDB<Library>('lonoup-capture', 1, {
    upgrade(db) {
      db.createObjectStore('catalog');
      db.createObjectStore('files');
    },
    blocking() {
      void connection?.then((db) => db.close());
    },
  });
}
let connection: ReturnType<typeof open> | undefined;
const database = () => (connection ??= open());
const storageError = () => new CaptureError('storage_failed', 507);
export async function file(key: string) {
  const blob = await (await database()).get('files', key);
  if (!blob) throw storageError();
  return blob;
}
export type Changes = Map<string, Blob | null>;
// Hold the origin lock across async Canvas work, but open the write transaction only
// when every blob is ready. Catalog and file updates then commit together.
export async function library<T>(
  work: (state: State, changes: Changes) => Promise<T> | T,
  write = false
) {
  try {
    return await navigator.locks.request('lonoup-library', async () => {
      const db = await database();
      const state = (await db.get('catalog', 'state')) ?? {
        settings: { ...initialSettings },
        brands: [],
        captures: [],
        presets: [],
        backgrounds: [],
      };
      const changes: Changes = new Map();
      const result = await work(state, changes);
      if (write || changes.size) {
        // Chromium may reserve space and accept a write past the reported quota.
        // Reject known shortages before opening the transaction. The commit is
        // still authoritative when estimates are missing or stale.
        if (changes.size && !Array.from(changes.values()).includes(null)) {
          const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
          const bytes = Array.from(changes.values()).reduce((n, b) => n + (b?.size ?? 0), 0);
          if (estimate?.quota !== undefined && bytes + (estimate.usage ?? 0) > estimate.quota) {
            throw storageError();
          }
        }
        const tx = db.transaction(['catalog', 'files'], 'readwrite');
        const files = tx.objectStore('files');
        await Promise.all([
          tx.done,
          tx.objectStore('catalog').put(state, 'state'),
          ...Array.from(changes, ([key, blob]) =>
            blob ? files.put(blob, key) : files.delete(key)
          ),
        ]);
      }
      return result;
    });
  } catch (e) {
    if (e instanceof CaptureError) throw e;
    throw storageError();
  }
}
