import { useCallback, useState } from "react";


const memory = new Map<string, unknown>();

const PREFIX = "agh.plugin.";

export type DurableStore = {
  put(name: string, value: string): void;
  putConfirmed?(name: string, value: string): Promise<void>;
  remove(name: string): void;
  clear(): void;
  all(): Promise<Readonly<Record<string, string>>>;
};

function indexedDbStore(): DurableStore | null {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  let opened: Promise<IDBDatabase> | null = null;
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

export function setDurableStore(store: DurableStore | null): void {
  durable = store;
}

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
    }
  }
}

const nameOf = (owner: string, key: string): string => `agh.plugin.${owner}.${key}`;

export function readPluginState<T>(owner: string, key: string): T | null {
  const name = nameOf(owner, key);
  try {
    const raw = window.localStorage.getItem(name);
    if (raw !== null) {
      return JSON.parse(raw) as T;
    }
  } catch {
  }
  return memory.has(name) ? (memory.get(name) as T) : null;
}

export function writePluginState(owner: string, key: string, value: unknown): void {
  const name = nameOf(owner, key);
  memory.set(name, value);
  try {
    window.localStorage.setItem(name, JSON.stringify(value));
  } catch {
  }
  durable?.put(name, JSON.stringify(value));
}

export async function writePluginStateConfirmed(owner: string, key: string, value: unknown): Promise<boolean> {
  if (durable?.putConfirmed === undefined) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([durable.putConfirmed(nameOf(owner, key), JSON.stringify(value)), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("State commit timed out")), 2_000); })]);
    writePluginState(owner, key, value);
    return true;
  } catch { return false; } finally { clearTimeout(timer); }
}

export function pluginStateKeys(owner: string, prefix: string): string[] {
  const namespace = nameOf(owner, "");
  const names = new Set(memory.keys());
  try { for (let at = 0; at < window.localStorage.length; at++) { const key = window.localStorage.key(at); if (key !== null) names.add(key); } } catch {  }
  return [...names].filter((name) => name.startsWith(namespace + prefix)).map((name) => name.slice(namespace.length));
}

export function clearPluginState(owner: string, key: string): void {
  const name = nameOf(owner, key);
  memory.delete(name);
  try {
    window.localStorage.removeItem(name);
  } catch {
  }
  durable?.remove(name);
}

export function resetPluginState(): void {
  memory.clear();
  try {
    window.localStorage.clear();
  } catch {
  }
  durable?.clear();
}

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
