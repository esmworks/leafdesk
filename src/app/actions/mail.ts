"use server";

import { getLocale, getTranslations } from "next-intl/server";
import type { ActionResult } from "@/app/actions/workspaces";
import type { MailAction, MailAddress, MailBody, MailboxTabView, MailDraftInput, MailDraftRef, MailDraftView, MailFolderView, MailHeldSend, MailSavedDraft, MailSendStatus, MailThreadPage, MailThreadView, MailUndoneSend } from "@/lib/mail-client";
import type { MailSection, SenderRuleKind } from "@/lib/mail-senders";
import { AccessError } from "@/server/access";
import { getThread, listMailboxes, listThreads, openMailbox, prefetchBodies, readBody, refreshFolder, refreshMailbox } from "@/server/mail-client/read";
import { suggestAddresses } from "@/server/mail-client/contacts";
import { discardDraft, openDraft, saveDraft } from "@/server/mail-client/drafts";
import { removeFolderRule, setFolderRule, type FolderRuleInput } from "@/server/mail-client/folder-rules";
import { forgetImageSender, trustImageSender } from "@/server/mail-client/images";
import { removeSenderRule, setSenderRule } from "@/server/mail-client/senders";
import { addMailTasks, type AddedMailTasks, type MailTasksInput } from "@/server/mail-client/tasks";
import { mailTemplate } from "@/server/mail-client/templates";
import { unsubscribe } from "@/server/mail-client/unsubscribe";
import { emptyFolder, holdMail, mailAction, sendStatus, undoSend } from "@/server/mail-client/write";
import { MailConnectError } from "@/server/row-mail/connect";
import { RowMailError, type RowMailErrorCode } from "@/server/row-mail/settings";
import { requireUserId } from "@/server/session";
import { SnippetError } from "@/server/snippets";

// The Mail tab (see server/mail-client): a member reads and writes the mail of their own mailboxes.
// Reads are served through app/api/read; expected failures come back translated, as Next.js hides
// thrown messages in production.

/** A mail error as the Mail tab says it: a message gone is gone from the mailbox, not from a row. */
async function mailErrorText(code: RowMailErrorCode) {
  if (code === "gone") return (await getTranslations("mail"))("gone");
  return (await getTranslations("settings.email.errors"))(code);
}

async function run<T>(fn: (userId: string) => Promise<T>): Promise<ActionResult<T>> {
  const userId = await requireUserId();
  try {
    return { ok: true, data: await fn(userId) };
  } catch (error) {
    const t = await getTranslations("settings.email.errors");
    if (error instanceof RowMailError) return { ok: false, error: await mailErrorText(error.code), code: error.code };
    if (error instanceof AccessError) return { ok: false, error: t("accessDenied"), code: "accessDenied" };
    // The mail server refused the connection or dropped it (server/mail-client/pool.ts).
    if (error instanceof MailConnectError) return { ok: false, error: t(error.code), code: error.code };
    // A snippet put in a message that is gone or no longer shared (templates.ts).
    if (error instanceof SnippetError) return { ok: false, error: (await getTranslations("snippets.errors"))(error.code, { max: 0 }), code: error.code };
    console.error("[mail action]", error);
    const tc = await getTranslations("common");
    return { ok: false, error: tc("genericError") };
  }
}

export async function listMailboxesAction(workspaceId: string): Promise<ActionResult<MailboxTabView[]>> {
  return run((userId) => listMailboxes(userId, workspaceId));
}

export async function openMailboxAction(mailboxId: string): Promise<ActionResult<MailboxTabView>> {
  return run((userId) => openMailbox(userId, mailboxId));
}

export async function refreshFolderAction(mailboxId: string, folderId: string): Promise<ActionResult<MailFolderView[]>> {
  return run((userId) => refreshFolder(userId, mailboxId, folderId));
}

export async function listThreadsAction(input: {
  mailboxId: string;
  folderId: string;
  workspaceId?: string;
  search?: string;
  cursor?: string | null;
  section?: MailSection;
}): Promise<ActionResult<MailThreadPage>> {
  return run((userId) => listThreads(userId, input));
}

export async function getThreadAction(input: { mailboxId: string; threadId: string; folderId: string }): Promise<ActionResult<MailThreadView>> {
  return run((userId) => getThread(userId, input));
}

export async function readBodyAction(input: { id: string; images?: boolean }): Promise<ActionResult<MailBody>> {
  return run((userId) => readBody(userId, input));
}

export async function prefetchBodiesAction(input: { ids: string[] }): Promise<ActionResult<null>> {
  return run((userId) => prefetchBodies(userId, input));
}

/** The addresses a recipient field suggests for what is typed in it. */
export async function suggestAddressesAction(input: { mailboxId: string; query: string }): Promise<ActionResult<MailAddress[]>> {
  return run((userId) => suggestAddresses(userId, input));
}

/** Adds the tasks the AI found in a thread, as the person ticked them, as their to-dos (server/mail-client/tasks.ts). */
export async function addMailTasksAction(input: MailTasksInput): Promise<ActionResult<AddedMailTasks>> {
  return run(async (userId) => {
    // The ids are checked where they are looked up; the tasks and day are cleaned there.
    if (!input || typeof input.mailboxId !== "string" || typeof input.folderId !== "string" || typeof input.threadId !== "string") throw new RowMailError("invalid");
    return addMailTasks(userId, input, { locale: await getLocale() });
  });
}

/** Always loads images in mail from this sender to the mailbox. */
export async function trustImageSenderAction(input: { mailboxId: string; address: string }): Promise<ActionResult<null>> {
  return run((userId) => trustImageSender(userId, input));
}

/** Stops loading images from this sender unless asked (from a message or from Settings). */
export async function forgetImageSenderAction(input: { mailboxId: string; address: string }): Promise<ActionResult<null>> {
  return run((userId) => forgetImageSender(userId, input));
}

/** Puts a sender's mail (an address, or everyone at a domain) in a section of the inbox from now on, or blocks the address. */
export async function setSenderRuleAction(input: { sender: string; kind: SenderRuleKind }): Promise<ActionResult<{ previous: SenderRuleKind | null }>> {
  return run((userId) => setSenderRule(userId, input));
}

/** Takes a sender's rule away (from Settings, or Undo in Mail). */
export async function removeSenderRuleAction(input: { sender: string }): Promise<ActionResult<null>> {
  return run((userId) => removeSenderRule(userId, input));
}

/** Files a mailbox's mail from a sender (and/or with words in its subject) in a folder from now on. */
export async function setFolderRuleAction(input: FolderRuleInput): Promise<ActionResult<{ id: string; previous: { folderId: string; markRead: boolean } | null }>> {
  return run((userId) => setFolderRule(userId, input));
}

/** Takes a folder rule away (from Settings, or Undo in Mail). */
export async function removeFolderRuleAction(input: { id: string }): Promise<ActionResult<null>> {
  return run((userId) => removeFolderRule(userId, input));
}

/** Leaves the mailing list a message came from, by its one-click POST or a mail to the list. */
export async function unsubscribeAction(input: { id: string }): Promise<ActionResult<null>> {
  return run(async (userId) => {
    await unsubscribe(userId, input);
    return null;
  });
}

export async function refreshMailboxAction(mailboxId: string): Promise<ActionResult<MailboxTabView>> {
  return run((userId) => refreshMailbox(userId, mailboxId));
}

export async function mailActionAction(input: { mailboxId: string; folderId: string; threadIds: string[]; action: MailAction; to?: string; until?: string }): Promise<ActionResult<null>> {
  return run(async (userId) => {
    await mailAction(userId, input);
    return null;
  });
}

export async function emptyFolderAction(input: { mailboxId: string; folderId: string }): Promise<ActionResult<null>> {
  return run(async (userId) => {
    await emptyFolder(userId, input);
    return null;
  });
}

/**
 * A message the composer sent: `draft` as JSON under "draft", the files added since its last save
 * under "file", and the pictures put in its text since then under "inline", each with its
 * Content-ID under "inlineCid" in the same order.
 */
function composed(form: FormData) {
  let draft: MailDraftInput;
  try {
    draft = JSON.parse(String(form.get("draft") ?? ""));
  } catch {
    throw new RowMailError("invalid");
  }
  if (!draft || typeof draft !== "object") throw new RowMailError("invalid");
  const pictures = form.getAll("inline");
  const cids = form.getAll("inlineCid");
  if (pictures.length !== cids.length) throw new RowMailError("invalid");
  const inline = pictures.map((file, i) => ({ cid: String(cids[i]), file: file as File }));
  return { draft, files: form.getAll("file").filter((f): f is File => f instanceof File), inline };
}

/** Sends a message (see `composed`); the draft it was saved as goes. */
/** Sends what the composer holds after the seconds Undo has (see `composed`). */
export async function sendMailAction(form: FormData): Promise<ActionResult<MailHeldSend>> {
  return run(async (userId) => {
    const { draft, files, inline } = composed(form);
    return holdMail(userId, draft, files, inline);
  });
}

/** Takes back a message still waiting to go: it is a draft again. Null when it went already. */
export async function undoSendAction(sendId: string): Promise<ActionResult<MailUndoneSend | null>> {
  return run((userId) => undoSend(userId, sendId));
}

/** How a message sent from the composer went, with the reason said when it failed. */
export async function sendStatusAction(sendId: string): Promise<ActionResult<MailSendStatus>> {
  return run(async (userId) => {
    const status = sendStatus(userId, sendId);
    return { state: status.state, error: status.error ? await mailErrorText(status.error) : null, sent: status.sent };
  });
}

/** Saves what the composer holds as a draft in the mailbox's drafts folder, in place of its last save (see `composed`). */
export async function saveDraftAction(form: FormData): Promise<ActionResult<MailSavedDraft>> {
  return run(async (userId) => {
    const { draft, files, inline } = composed(form);
    return saveDraft(userId, draft, files, inline);
  });
}

/** Throws a draft away. */
export async function discardDraftAction(ref: MailDraftRef): Promise<ActionResult<null>> {
  return run((userId) => discardDraft(userId, ref));
}

/** A draft opened to write on again. */
export async function openDraftAction(id: string): Promise<ActionResult<MailDraftView>> {
  return run((userId) => openDraft(userId, id));
}

/** A snippet as mail for the composer, its placeholders filled in (templates.ts). */
export async function mailTemplateAction(input: { id: string; locale: string; timeZone: string; subject: string }): Promise<ActionResult<{ html: string }>> {
  return run((userId) =>
    mailTemplate(userId, { id: String(input?.id ?? ""), locale: String(input?.locale ?? ""), timeZone: String(input?.timeZone ?? ""), subject: String(input?.subject ?? "") }),
  );
}
