"use client";

import { deviceStore } from "@/components/offline/device-store";
import { mailStoreName } from "@/lib/offline";
import { mailEntriesOfGoneMailboxes, mailEntriesToDrop, type MailLocalEntry, type MailLocalKind } from "@/lib/mail-local";

/**
 * The Mail tab's copy on this device (lib/mail-local.ts says what and how long), in the person's
 * own database (components/offline/device-store.ts). Whose it is and which workspace it is for is
 * set by `useMailboxes` (mail-store.ts). Every function fails quietly.
 */

const store = deviceStore<MailLocalEntry>(mailStoreName);

let owner: { userId: string; workspaceId: string } | null = null;

/** Who reads the Mail tab now, and in which workspace; null keeps nothing (outside the signed-in app). */
export function setMailOwner(userId: string | null, workspaceId: string) {
  owner = userId ? { userId, workspaceId } : null;
}

/** What was kept under `key` for the person reading now, marked used; null when nothing was. */
export async function storedMail<T>(key: string): Promise<T | null> {
  const who = owner;
  return who ? store.read<T>(who.userId, key) : null;
}

/** Keeps `value` under `key` for the person reading now, in the workspace they read in. */
export async function storeMail(key: string, kind: MailLocalKind, mailboxIds: string[], value: unknown, bytes: number) {
  const who = owner;
  if (!who) return;
  if (await store.write(who.userId, value, { key, kind, workspaceId: who.workspaceId, mailboxIds, usedAt: Date.now(), bytes })) {
    store.trimSoon(who.userId, (entries) => mailEntriesToDrop(entries, Date.now()));
  }
}

/** Messages kept go (whose images load changed: they may show them, or not, the other way now). */
export function forgetStoredBodies() {
  if (owner) void store.drop(owner.userId, (entries) => entries.filter((e) => e.kind === "body").map((e) => e.key));
}

/** The workspace's mailboxes are these: what was kept from any other of its mailboxes goes. */
export function keepOnlyMailboxes(workspaceId: string, mailboxIds: string[]) {
  if (owner) void store.drop(owner.userId, (entries) => mailEntriesOfGoneMailboxes(entries, workspaceId, mailboxIds));
}
