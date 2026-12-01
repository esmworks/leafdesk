"use client";

import { mailStoreName } from "@/lib/offline";
import { mailEntriesOfGoneMailboxes, mailEntriesToDrop, type MailLocalEntry, type MailLocalKind } from "@/lib/mail-local";

/**
 * The Mail tab's copy on this device (lib/mail-local.ts says what and how long): one IndexedDB
 * database per person, `items` holding what was kept and `entries` what is known of each without
 * reading it. Whose it is and which workspace it is for is set by `useMailboxes` (mail-store.ts).
 * Every function fails quietly: a private window, a full disk or blocked storage only mean the tab
 * asks the server as before.
 */

const ITEMS = "items";
const ENTRIES = "entries";

let owner: { userId: string; workspaceId: string } | null = null;
let opened: { userId: string; db: Promise<IDBDatabase> } | null = null;
// The person whose copy was wiped (sign-out) while this page was open: what is still on its way
// (a body read, a refresh, the trim) must not make it again, so nothing is kept for them until the page loads anew.
let wipedFor: string | null = null;

/** Who reads the Mail tab now, and in which workspace; null keeps nothing (outside the signed-in app). */
export function setMailOwner(userId: string | null, workspaceId: string) {
  owner = userId ? { userId, workspaceId } : null;
}

function open(userId: string): Promise<IDBDatabase> {
  if (userId === wipedFor) return Promise.reject(new Error("wiped"));
  if (opened?.userId === userId) return opened.db;
  const pending: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(mailStoreName(userId), 1);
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

/** What was kept under `key` for the person reading now, marked used; null when nothing was. */
export async function storedMail<T>(key: string): Promise<T | null> {
  const who = owner;
  if (!who) return null;
  try {
    const db = await open(who.userId);
    const tx = db.transaction([ITEMS, ENTRIES], "readwrite");
    const [value, entry] = await Promise.all([answer<T | undefined>(tx.objectStore(ITEMS).get(key)), answer<MailLocalEntry | undefined>(tx.objectStore(ENTRIES).get(key))]);
    if (value === undefined || !entry) return null;
    tx.objectStore(ENTRIES).put({ ...entry, usedAt: Date.now() } satisfies MailLocalEntry);
    await done(tx);
    return value;
  } catch {
    return null;
  }
}

/** Keeps `value` under `key` for the person reading now, in the workspace they read in. */
export async function storeMail(key: string, kind: MailLocalKind, mailboxIds: string[], value: unknown, bytes: number) {
  const who = owner;
  if (!who) return;
  try {
    const db = await open(who.userId);
    const tx = db.transaction([ITEMS, ENTRIES], "readwrite");
    tx.objectStore(ITEMS).put(value, key);
    tx.objectStore(ENTRIES).put({ key, kind, workspaceId: who.workspaceId, mailboxIds, usedAt: Date.now(), bytes } satisfies MailLocalEntry);
    await done(tx);
    trimSoon(who.userId);
  } catch {}
}

/** Deletes the entries `pick` chooses from all of them. */
async function dropMail(userId: string, pick: (entries: MailLocalEntry[]) => string[]) {
  try {
    const db = await open(userId);
    const tx = db.transaction([ITEMS, ENTRIES], "readwrite");
    const entries = await answer<MailLocalEntry[]>(tx.objectStore(ENTRIES).getAll());
    for (const key of pick(entries)) {
      tx.objectStore(ITEMS).delete(key);
      tx.objectStore(ENTRIES).delete(key);
    }
    await done(tx);
  } catch {}
}

/** Messages kept go (whose images load changed: they may show them, or not, the other way now). */
export function forgetStoredBodies() {
  if (owner) void dropMail(owner.userId, (entries) => entries.filter((e) => e.kind === "body").map((e) => e.key));
}

/** The workspace's mailboxes are these: what was kept from any other of its mailboxes goes. */
export function keepOnlyMailboxes(workspaceId: string, mailboxIds: string[]) {
  if (owner) void dropMail(owner.userId, (entries) => mailEntriesOfGoneMailboxes(entries, workspaceId, mailboxIds));
}

let trimming: ReturnType<typeof setTimeout> | null = null;
/** A little after keeping something, what is past the limits goes (once for many writes). */
function trimSoon(userId: string) {
  if (trimming) return;
  trimming = setTimeout(() => {
    trimming = null;
    void dropMail(userId, (entries) => mailEntriesToDrop(entries, Date.now()));
  }, 5000);
}
