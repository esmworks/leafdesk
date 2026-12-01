"use client";

/**
 * A per-person IndexedDB database an area of the app keeps its copy in, so it shows at once and
 * asks the server only for what changed (the Mail tab, team messages, the calendar; each named in
 * lib/offline.ts and wiped with the offline copies). `items` holds the values, `entries` what is
 * known of each without reading it: its `key`, when it was last used and whatever the area picks
 * what goes by. Every function fails quietly: a private window, a full disk or blocked storage only
 * mean the area asks the server as before.
 */

const ITEMS = "items";
const ENTRIES = "entries";

export type DeviceEntry = { key: string; usedAt: number };

export type DeviceStore<E extends DeviceEntry> = {
  /** What was kept under `key`, marked used; null when nothing was. */
  read<T>(userId: string, key: string): Promise<T | null>;
  /** Keeps `value` under `entry.key`; false when it couldn't. */
  write(userId: string, value: unknown, entry: E): Promise<boolean>;
  /** Deletes the entries `pick` chooses from all of them. */
  drop(userId: string, pick: (entries: E[]) => string[]): Promise<void>;
  /** A little after keeping something, drops what `pick` chooses (once for many writes). */
  trimSoon(userId: string, pick: (entries: E[]) => string[]): void;
};

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

const answer = <T>(request: IDBRequest) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error);
  });

export function deviceStore<E extends DeviceEntry>(nameFor: (userId: string) => string): DeviceStore<E> {
  let opened: { userId: string; db: Promise<IDBDatabase> } | null = null;
  // The person whose copy was wiped (sign-out) while this page was open: what is still on its way
  // (a read, a refresh, the trim) must not make it again, so nothing is kept for them until the page loads anew.
  let wipedFor: string | null = null;
  let trimming: ReturnType<typeof setTimeout> | null = null;

  function open(userId: string): Promise<IDBDatabase> {
    if (userId === wipedFor) return Promise.reject(new Error("wiped"));
    if (opened?.userId === userId) return opened.db;
    const pending: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(nameFor(userId), 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(ITEMS);
        request.result.createObjectStore(ENTRIES, { keyPath: "key" });
      };
      request.onsuccess = () => {
        const db = request.result;
        const forget = () => {
          if (opened?.db === pending) opened = null;
        };
        // Let a wipe on sign-out (deleteDatabase) through instead of blocking it.
        db.onversionchange = () => {
          db.close();
          forget();
          wipedFor = userId;
        };
        db.onclose = forget;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("blocked"));
    });
    opened = { userId, db: pending };
    pending.catch(() => {
      if (opened?.db === pending) opened = null;
    });
    return pending;
  }

  async function drop(userId: string, pick: (entries: E[]) => string[]) {
    try {
      const db = await open(userId);
      const tx = db.transaction([ITEMS, ENTRIES], "readwrite");
      const entries = await answer<E[]>(tx.objectStore(ENTRIES).getAll());
      for (const key of pick(entries)) {
        tx.objectStore(ITEMS).delete(key);
        tx.objectStore(ENTRIES).delete(key);
      }
      await done(tx);
    } catch {}
  }

  return {
    async read<T>(userId: string, key: string): Promise<T | null> {
      try {
        const db = await open(userId);
        const tx = db.transaction([ITEMS, ENTRIES], "readwrite");
        const [value, entry] = await Promise.all([answer<T | undefined>(tx.objectStore(ITEMS).get(key)), answer<E | undefined>(tx.objectStore(ENTRIES).get(key))]);
        if (value === undefined || !entry) return null;
        tx.objectStore(ENTRIES).put({ ...entry, usedAt: Date.now() });
        await done(tx);
        return value;
      } catch {
        return null;
      }
    },
    async write(userId: string, value: unknown, entry: E) {
      try {
        const db = await open(userId);
        const tx = db.transaction([ITEMS, ENTRIES], "readwrite");
        tx.objectStore(ITEMS).put(value, entry.key);
        tx.objectStore(ENTRIES).put(entry);
        await done(tx);
        return true;
      } catch {
        return false;
      }
    },
    drop,
    trimSoon(userId: string, pick: (entries: E[]) => string[]) {
      if (trimming) return;
      trimming = setTimeout(() => {
        trimming = null;
        void drop(userId, pick);
      }, 5000);
    },
  };
}
