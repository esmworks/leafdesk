"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore } from "react";
import { useOffline } from "@/components/offline/offline-context";
import { read } from "@/components/read";
import { ALL_INBOXES, STARRED, type MailboxTabView, type MailFolderView } from "@/lib/mail-client";
import { mailLocalKey } from "@/lib/mail-local";
import { keepOnlyMailboxes, setMailOwner, storedMail, storeMail } from "./mail-local";

/**
 * The person's mailboxes and folders in the workspace, shared by the sidebar's Mail tab and the
 * Mail page: one read, and the unread counts both show change together as mail is read.
 * What is open (mailbox, folder, thread, a new message) is in the address: `?box=&f=&t=&c=` (mailHref).
 */

type State = { workspaceId: string | null; boxes: MailboxTabView[] | null; error: string | null };

/** The read didn't reach the server: useMailboxes words it. */
const OFFLINE = "offline";

let state: State = { workspaceId: null, boxes: null, error: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
// One read at a time per workspace: one begun for another workspace doesn't hold this one up.
let loading: { workspaceId: string; done: Promise<void> } | null = null;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  emit();
}

/** Reads the mailboxes again (after a refresh, or on first use in a workspace). */
export function loadMailboxes(workspaceId: string) {
  if (state.workspaceId !== workspaceId) set({ workspaceId, boxes: null, error: null });
  if (loading?.workspaceId === workspaceId) return loading.done;
  let came = false;
  // The mailboxes and folders as last read on this device show while they are read again.
  if (!state.boxes)
    void storedMail<MailboxTabView[]>(mailLocalKey.boxes(workspaceId)).then((stored) => {
      if (stored && !came && state.workspaceId === workspaceId && !state.boxes) set({ boxes: stored });
    });
  const done = read("mailboxes", workspaceId)
    .then((result) => {
      came = true;
      if (state.workspaceId !== workspaceId) return;
      set(result.ok ? { boxes: result.data, error: null } : { error: result.error });
      if (result.ok) {
        askAgainWhileReading(workspaceId, result.data);
        keepBoxes();
        keepOnlyMailboxes(
          workspaceId,
          result.data.map((b) => b.id),
        );
      }
    })
    .catch(() => {
      if (state.workspaceId === workspaceId) set({ error: OFFLINE });
    })
    .finally(() => {
      if (loading?.done === done) loading = null;
    });
  loading = { workspaceId, done };
  return done;
}

// Mailboxes not read yet are read on the server as they are listed (read.ts listMailboxes): the
// list is asked for again until their folders are there, for a minute or so at most.
const READ_AGAIN_MS = 4000;
let readTries = 0;
function askAgainWhileReading(workspaceId: string, boxes: MailboxTabView[]) {
  if (!boxes.some((b) => !b.folders && b.status !== "error") || readTries >= 15) {
    readTries = 0;
    return;
  }
  readTries++;
  setTimeout(() => {
    if (state.workspaceId === workspaceId) void loadMailboxes(workspaceId);
  }, READ_AGAIN_MS);
}

export function useMailboxes(workspaceId: string) {
  const t = useTranslations("mail");
  // Whose copy on the device the Mail tab reads and keeps (mail-local.ts); set before the first read below.
  const userId = useOffline()?.userId ?? null;
  setMailOwner(userId, workspaceId);
  const current = useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
  useEffect(() => {
    if (current.workspaceId !== workspaceId || (!current.boxes && !current.error)) void loadMailboxes(workspaceId);
  }, [workspaceId, current.workspaceId, current.boxes, current.error]);
  if (current.workspaceId !== workspaceId) return { workspaceId, boxes: null, error: null };
  // Unreachable with the mailboxes as last read on this device: those show, as the rest of the tab does.
  if (current.error === OFFLINE) return { ...current, error: current.boxes ? null : t("loadFailed") };
  return current;
}

/** Unread mail in the inboxes of all the mailboxes. */
export function inboxUnread(boxes: MailboxTabView[]) {
  return boxes.reduce((n, b) => n + (b.folders?.find((f) => f.role === "inbox")?.unseen ?? 0), 0);
}

/** How often the sidebar's Mail tab reads the counts again while the window is shown. */
const UNREAD_AGAIN_MS = 60_000;

/**
 * Calls `onCount` with the inboxes' unread count now and whenever it changes, reading the mailboxes
 * again each minute and as the window comes back (the sidebar's Mail tab, which loads this module
 * lazily). Returns the function that stops it.
 */
export function watchInboxUnread(workspaceId: string, onCount: (count: number) => void) {
  let last = -1;
  const report = () => {
    if (state.workspaceId !== workspaceId || !state.boxes) return;
    const count = inboxUnread(state.boxes);
    if (count !== last) onCount((last = count));
  };
  const unsubscribe = subscribe(report);
  const again = () => {
    if (document.visibilityState === "visible") void loadMailboxes(workspaceId);
  };
  if (state.workspaceId !== workspaceId || !state.boxes) void loadMailboxes(workspaceId);
  else report();
  const timer = setInterval(again, UNREAD_AGAIN_MS);
  document.addEventListener("visibilitychange", again);
  return () => {
    unsubscribe();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", again);
  };
}

/** Keeps the mailboxes and folders as the server last said them on the device, to show first next time. */
function keepBoxes() {
  const { workspaceId, boxes } = state;
  if (!workspaceId || !boxes) return;
  void storeMail(
    mailLocalKey.boxes(workspaceId),
    "boxes",
    boxes.map((b) => b.id),
    boxes,
    JSON.stringify(boxes).length * 2,
  );
}

/** Puts a mailbox's newer view in place (after it was opened or refreshed). */
export function putMailbox(box: MailboxTabView) {
  if (!state.boxes) return;
  set({ boxes: state.boxes.map((b) => (b.id === box.id ? box : b)) });
  keepBoxes();
}

/** Puts a mailbox's folders in place. */
export function putFolders(mailboxId: string, folders: MailFolderView[]) {
  if (!state.boxes) return;
  set({ boxes: state.boxes.map((b) => (b.id === mailboxId ? { ...b, folders } : b)) });
  keepBoxes();
}

/** Changes a folder's unread count by `delta` at once, before the server says so. */
export function countUnread(mailboxId: string, folderId: string, delta: number) {
  if (!state.boxes || !delta) return;
  set({
    boxes: state.boxes.map((b) =>
      b.id === mailboxId && b.folders ? { ...b, folders: b.folders.map((f) => (f.id === folderId ? { ...f, unseen: Math.max(0, f.unseen + delta) } : f)) } : b,
    ),
  });
}

/**
 * The mailbox and folder an address names, else the default mailbox and its inbox. `all` when it
 * names all inboxes (ALL_INBOXES) and there are several: `box` and `folder` are the default
 * mailbox and its inbox then, for writing and for what the inboxes share. `starred` when it names
 * the starred conversations (STARRED), of the mailbox or of all: `folder` is its inbox then.
 */
export function pickOpen(boxes: MailboxTabView[] | null, boxId: string | null, folderId: string | null) {
  const box = boxes?.find((b) => b.id === boxId) ?? boxes?.[0] ?? null;
  const folder = box?.folders?.find((f) => f.id === folderId) ?? box?.folders?.find((f) => f.role === "inbox") ?? box?.folders?.[0] ?? null;
  return { box, folder, all: boxId === ALL_INBOXES && (boxes?.length ?? 0) > 1, starred: folderId === STARRED };
}

/**
 * A link's click within the Mail page: only the address changes, so the server isn't asked for the
 * page again. From another page, or opened elsewhere (a modifier, another button), the link goes.
 */
export function stayInMail(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; button: number; preventDefault: () => void }, href: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  if (new URL(href, window.location.href).pathname !== window.location.pathname) return;
  e.preventDefault();
  window.history.pushState(null, "", href);
}

/** `s` "other" lists an inbox's Other section, without it its Focus. */
export type MailOpen = { box?: string | null; f?: string | null; s?: string | null; t?: string | null; m?: string | null; q?: string | null; c?: string | null };

/** The Mail page's address. In all inboxes (`box=all`), `m` is the open thread's mailbox. */
export function mailHref(workspaceId: string, open: MailOpen = {}) {
  const params = new URLSearchParams();
  if (open.box) params.set("box", open.box);
  if (open.f) params.set("f", open.f);
  if (open.s === "other") params.set("s", open.s);
  if (open.t) params.set("t", open.t);
  if (open.t && open.m) params.set("m", open.m);
  if (open.q) params.set("q", open.q);
  if (open.c) params.set("c", open.c);
  const query = params.toString();
  return `/w/${workspaceId}/mail${query ? `?${query}` : ""}`;
}

// "New message" in the sidebar opens the composer on the page. Asked before the page is there (the
// sidebar's New menu goes to the page after asking), it opens as soon as the page listens.
const composeListeners = new Set<() => void>();
let composeWaiting = false;
export const onCompose = (listener: () => void) => {
  composeListeners.add(listener);
  if (composeWaiting) {
    composeWaiting = false;
    listener();
  }
  return () => void composeListeners.delete(listener);
};
export const requestCompose = () => {
  if (composeListeners.size) composeListeners.forEach((l) => l());
  else composeWaiting = true;
};

/** A message's time as lists show it: the hour today, the day this year, else the date. */
export function useWhen() {
  const locale = useLocale();
  return (iso: string, long = false) => {
    const date = new Date(iso);
    const now = new Date();
    if (long) return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
    if (date.toDateString() === now.toDateString()) return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(date);
    if (date.getFullYear() === now.getFullYear()) return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date);
    return new Intl.DateTimeFormat(locale, { dateStyle: "short" }).format(date);
  };
}
