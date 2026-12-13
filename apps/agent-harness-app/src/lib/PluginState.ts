import { useCallback, useState } from "react";

// A small per-plugin store in the window's localStorage: `agh.plugin.<owner>.<key>` holds JSON. Every read and write is inside try/catch (the
// storage can be missing, full or blocked), and the page renders the same with none: a value that cannot be saved stays in memory for the
// session. This is the seam for the app's central local store (docs/specs/APP_STATE_PLAN.md, not built yet): when it exists, these three
// functions move onto it and no caller changes.

const memory = new Map<string, unknown>();

// A second copy of every value, in IndexedDB. WebView2 commits localStorage to disk on its own rate-limited schedule (a write can wait a minute or more) and
// does not commit what is pending when the app quits, so the last chat and the layout of the window were lost on a close. An IndexedDB write reaches the
// disk when its transaction ends. Reads stay synchronous on localStorage: `hydratePluginState` copies the durable values into it once, before the first render.
const PREFIX = "agh.plugin.";

/** The durable copy of the saved values (`name` is the full storage name, the value its JSON). */
export type DurableStore = {
  put(name: string, value: string): void;
  /** Optional confirmed commit used when removing a recoverable migration source. */
  putConfirmed?(name: string, value: string): Promise<void>;
  remove(name: string): void;
  clear(): void;
  all(): Promise<Readonly<Record<string, string>>>;
};

function indexedDbStore(): DurableStore | null {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  let opened: Promise<IDBDatabase> | null = null; // one connection: the writes then reach the database in the order they were made
  const open = (): Promise<IDBDatabase> => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("agh-state", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("kv");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        opened = null;
        reject(request.error);
      };
    });
    return opened;
  };
  const run = <T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
    open().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const request = use(db.transaction("kv", mode).objectStore("kv"));
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }),
    );
  const quiet = (work: Promise<unknown>): void => void work.catch(() => undefined);
  return {
    put: (name, value) => quiet(run("readwrite", (store) => store.put(value, name))),
    putConfirmed: async (name, value) => {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("kv", "readwrite");
        transaction.objectStore("kv").put(value, name);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    },
    remove: (name) => quiet(run("readwrite", (store) => store.delete(name))),
    clear: () => quiet(run("readwrite", (store) => store.clear())),
    all: async () => {
      const keys = await run("readonly", (store) => store.getAllKeys());
      const values = await run("readonly", (store) => store.getAll());
      return Object.fromEntries(keys.map((key, at) => [String(key), String(values[at])]));
    },
  };
}

let durable: DurableStore | null = indexedDbStore();

/** The durable copy to use (a test passes its own, or null for none). */
export function setDurableStore(store: DurableStore | null): void {
  durable = store;
}

/** Copy the durable values into the window's storage (they are at least as new as it): call once before the first render. Never throws; gives up after `waitMs`. */
export async function hydratePluginState(waitMs = 2_000): Promise<void> {
  if (durable === null) {
    return;
  }
  const giveUp = new Promise<Record<string, string>>((resolve) => setTimeout(() => resolve({}), waitMs));
  const saved = await Promise.race([durable.all().catch(() => ({}) as Record<string, string>), giveUp]);
  for (const [name, value] of Object.entries(saved)) {
    try {
      if (name.startsWith(PREFIX) && window.localStorage.getItem(name) !== value) {
        window.localStorage.setItem(name, value);
      }
    } catch {
      // no storage: the values stay in the durable copy
    }
  }
}

const nameOf = (owner: string, key: string): string => `agh.plugin.${owner}.${key}`;

/** The value saved for `owner` and `key`, or null when there is none (or it is not readable). */
export function readPluginState<T>(owner: string, key: string): T | null {
  const name = nameOf(owner, key);
  try {
    const raw = window.localStorage.getItem(name);
    if (raw !== null) {
      return JSON.parse(raw) as T;
    }
  } catch {
    // no storage, or a value that is not JSON: fall back to the session's memory
  }
  return memory.has(name) ? (memory.get(name) as T) : null;
}

/** Save `value` (JSON). Never throws: with no storage, the value is kept in memory until the window closes. */
export function writePluginState(owner: string, key: string, value: unknown): void {
  const name = nameOf(owner, key);
  memory.set(name, value);
  try {
    window.localStorage.setItem(name, JSON.stringify(value));
  } catch {
    // the memory copy stands
  }
  durable?.put(name, JSON.stringify(value));
}

/** A migration must retain its source unless the destination reached durable storage. */
export async function writePluginStateConfirmed(owner: string, key: string, value: unknown): Promise<boolean> {
  if (durable?.putConfirmed === undefined) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([durable.putConfirmed(nameOf(owner, key), JSON.stringify(value)), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("State commit timed out")), 2_000); })]);
    writePluginState(owner, key, value);
    return true;
  } catch { return false; } finally { clearTimeout(timer); }
}

/** Enumerate saved feature keys through the storage seam; blocked storage keeps memory keys. */
export function pluginStateKeys(owner: string, prefix: string): string[] {
  const namespace = nameOf(owner, "");
  const names = new Set(memory.keys());
  try { for (let at = 0; at < window.localStorage.length; at++) { const key = window.localStorage.key(at); if (key !== null) names.add(key); } } catch { /* memory remains usable */ }
  return [...names].filter((name) => name.startsWith(namespace + prefix)).map((name) => name.slice(namespace.length));
}

/** Forget the value of `owner` and `key`. */
export function clearPluginState(owner: string, key: string): void {
  const name = nameOf(owner, key);
  memory.delete(name);
  try {
    window.localStorage.removeItem(name);
  } catch {
    // nothing to forget
  }
  durable?.remove(name);
}

/** Forget every value, in memory and in the storage (a test calls it between cases: the saved ones would reach the next). */
export function resetPluginState(): void {
  memory.clear();
  try {
    window.localStorage.clear();
  } catch {
    // nothing to forget
  }
  durable?.clear();
}

/** A saved value as React state: starts from the saved one (or `initial`), and each `set` saves it. */
export function usePluginState<T>(owner: string, key: string, initial: T): readonly [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => readPluginState<T>(owner, key) ?? initial);
  const set = useCallback(
    (next: T): void => {
      setValue(next);
      writePluginState(owner, key, next);
    },
    [owner, key],
  );
  return [value, set];
}
