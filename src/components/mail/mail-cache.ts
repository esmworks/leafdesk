"use client";

import { read } from "@/components/read";
import type { MailBody, MailThreadItem, MailThreadView } from "@/lib/mail-client";
import { bodyBytes, MAIL_LOCAL_LIST_ITEMS, mailLocalKey } from "@/lib/mail-local";
import { forgetStoredBodies, storedMail, storeMail } from "./mail-local";

/**
 * Lists, threads and messages read, so that going back to one shows it at once (a list and a thread
 * are still read again behind it: mail may have come since; a message never changes), and the
 * messages the server was asked to load ahead. The newest are held in this tab's memory; all of
 * them are kept on the device too (mail-local.ts), so they show at once after the app starts again.
 */

const MAX = 200;
const threads = new Map<string, MailThreadView>();
const bodies = new Map<string, MailBody>();
const lists = new Map<string, CachedList>();
const asked = new Set<string>();

/** A list's first page as it was last read. */
export type CachedList = { items: MailThreadItem[]; next: string | null };

function keep<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX) map.delete(map.keys().next().value!);
}

const threadKey = (mailboxId: string, folderId: string, threadId: string) => `${mailboxId}|${folderId}|${threadId}`;

export const cachedThread = (mailboxId: string, folderId: string, threadId: string) => threads.get(threadKey(mailboxId, folderId, threadId)) ?? null;
export function keepThread(mailboxId: string, folderId: string, thread: MailThreadView) {
  keep(threads, threadKey(mailboxId, folderId, thread.threadId), thread);
  void storeMail(mailLocalKey.thread(mailboxId, folderId, thread.threadId), "thread", [mailboxId], thread, JSON.stringify(thread).length * 2);
}
/** A message of a kept thread was read: its copy says so too, or opening it again would ask to mark it read again. */
export function keepSeen(mailboxId: string, folderId: string, threadId: string, messageId: string) {
  const thread = cachedThread(mailboxId, folderId, threadId);
  if (!thread?.messages.some((m) => m.id === messageId && !m.seen)) return;
  keepThread(mailboxId, folderId, { ...thread, messages: thread.messages.map((m) => (m.id === messageId ? { ...m, seen: true } : m)) });
}
/** A thread read before, from memory or from the device. */
export async function findThread(mailboxId: string, folderId: string, threadId: string) {
  const held = cachedThread(mailboxId, folderId, threadId);
  if (held) return held;
  const stored = await storedMail<MailThreadView>(mailLocalKey.thread(mailboxId, folderId, threadId));
  if (stored) keep(threads, threadKey(mailboxId, folderId, threadId), stored);
  return stored;
}

/** A message read before, if it will do: one wanted with images must have them. */
export function cachedBody(messageId: string, images: boolean) {
  const body = bodies.get(messageId);
  return body && (!images || body.images) ? body : null;
}
export function keepBody(messageId: string, mailboxId: string, body: MailBody) {
  keep(bodies, messageId, body);
  void storeMail(mailLocalKey.body(messageId), "body", [mailboxId], body, bodyBytes(body));
}
/** A message read before, from memory or from the device, if it will do (as cachedBody). */
export async function findBody(messageId: string, images: boolean) {
  const held = cachedBody(messageId, images);
  if (held) return held;
  const stored = await storedMail<MailBody>(mailLocalKey.body(messageId));
  if (!stored) return null;
  keep(bodies, messageId, stored);
  return !images || stored.images ? stored : null;
}
/** Whose images load changed: messages read before may show them, or not, the other way now. */
export function forgetBodies() {
  bodies.clear();
  forgetStoredBodies();
}

/** The first page of a list (lib/mail-local.ts `mailLocalKey.list`'s key) as it was last read. */
export const cachedList = (key: string) => lists.get(key) ?? null;
export function keepList(key: string, list: CachedList) {
  const kept = { items: list.items.slice(0, MAIL_LOCAL_LIST_ITEMS), next: list.items.length > MAIL_LOCAL_LIST_ITEMS ? null : list.next };
  keep(lists, key, kept);
  const mailboxes = [...new Set(kept.items.map((i) => i.mailboxId))];
  void storeMail(key, "list", mailboxes, kept, JSON.stringify(kept).length * 2);
}
/** A list's first page as last read, from memory or from the device. */
export async function findList(key: string) {
  const held = cachedList(key);
  if (held) return held;
  const stored = await storedMail<CachedList>(key);
  if (stored) keep(lists, key, stored);
  return stored;
}

/**
 * Makes these messages quick to open: those kept on the device are brought into memory, and the
 * server is asked to load the others into its memory ahead of a click, each once per tab.
 */
export function loadAhead(messageIds: (string | null | undefined)[]) {
  const fresh = messageIds.filter((id): id is string => !!id && !asked.has(id) && !bodies.has(id));
  if (!fresh.length) return;
  for (const id of fresh) asked.add(id);
  void Promise.all(fresh.map((id) => findBody(id, false))).then((found) => {
    const missing = fresh.filter((_, i) => !found[i]);
    if (!missing.length) return;
    void read("mailAhead", { ids: missing }).catch(() => missing.forEach((id) => asked.delete(id)));
  });
}
