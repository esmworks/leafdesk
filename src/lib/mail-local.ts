import type { MailBody } from "./mail-client";

/**
 * The Mail tab's copy on the device (components/mail/mail-local.ts): what it keeps and the pure
 * rules of what goes. It keeps the mailboxes' folders, each list's first page, threads opened and
 * messages read, so that the tab shows them at once and asks the server only for what changed
 * since. It is the person's own mail on their own device, in the same per-user IndexedDB as the
 * offline copies of pages (lib/offline.ts `mailStoreName`), wiped with them on sign-out.
 */

/** Messages read stay until they take this much room together (the oldest used go first)… */
export const MAIL_LOCAL_MAX_BYTES = 100 * 1024 * 1024;
/** …or until they weren't opened for this long. */
export const MAIL_LOCAL_MAX_AGE_MS = 60 * 24 * 60 * 60_000;
export const MAIL_LOCAL_MAX_THREADS = 2000;
export const MAIL_LOCAL_MAX_LISTS = 200;
/** A list keeps its first this many threads. */
export const MAIL_LOCAL_LIST_ITEMS = 60;

export type MailLocalKind = "body" | "thread" | "list" | "boxes";

/** What is known of each kept thing without reading it: enough to choose what goes. */
export type MailLocalEntry = {
  key: string;
  kind: MailLocalKind;
  workspaceId: string;
  /** The mailboxes its mail came from: when one leaves the workspace's list, the entry goes. */
  mailboxIds: string[];
  usedAt: number;
  bytes: number;
};

/** The key of each kind of thing in the store, so that kinds never meet. */
export const mailLocalKey = {
  body: (messageId: string) => `body:${messageId}`,
  thread: (mailboxId: string, folderId: string, threadId: string) => `thread:${mailboxId}|${folderId}|${threadId}`,
  list: (workspaceId: string, listKey: string) => `list:${workspaceId}|${listKey}`,
  boxes: (workspaceId: string) => `boxes:${workspaceId}`,
};

/** About how much room a message takes as stored (strings are UTF-16 in memory). */
export function bodyBytes(body: MailBody) {
  return (body.text.length + (body.html?.length ?? 0) + (body.quotedHtml?.length ?? 0)) * 2 + 1024;
}

/**
 * The keys that go: of each kind, what wasn't used for MAIL_LOCAL_MAX_AGE_MS, and past the
 * newest-used that fit within the kind's count (lists, threads) or room (messages). The mailboxes'
 * folders, one entry per workspace, stay.
 */
export function mailEntriesToDrop(entries: MailLocalEntry[], now: number): string[] {
  const drop: string[] = [];
  const byKind = new Map<MailLocalKind, MailLocalEntry[]>();
  for (const entry of entries) {
    if (entry.kind !== "boxes" && now - entry.usedAt > MAIL_LOCAL_MAX_AGE_MS) drop.push(entry.key);
    else byKind.set(entry.kind, [...(byKind.get(entry.kind) ?? []), entry]);
  }
  const keep = (kind: MailLocalKind, fits: (count: number, bytes: number) => boolean) => {
    let count = 0;
    let bytes = 0;
    for (const entry of [...(byKind.get(kind) ?? [])].sort((a, b) => b.usedAt - a.usedAt)) {
      count++;
      bytes += entry.bytes;
      if (!fits(count, bytes)) drop.push(entry.key);
    }
  };
  keep("body", (_, bytes) => bytes <= MAIL_LOCAL_MAX_BYTES);
  keep("thread", (count) => count <= MAIL_LOCAL_MAX_THREADS);
  keep("list", (count) => count <= MAIL_LOCAL_MAX_LISTS);
  return drop;
}

/** The keys of a workspace's entries whose mail came from a mailbox no longer among `mailboxIds`. */
export function mailEntriesOfGoneMailboxes(entries: MailLocalEntry[], workspaceId: string, mailboxIds: string[]): string[] {
  const live = new Set(mailboxIds);
  return entries.filter((e) => e.kind !== "boxes" && e.workspaceId === workspaceId && e.mailboxIds.some((id) => !live.has(id))).map((e) => e.key);
}
