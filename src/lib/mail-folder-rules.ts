import { senderDomain } from "./sender-domain";
import { ruleSender } from "./mail-senders";

/**
 * Folder rules (server/mail-client/folder-rules.ts): mail coming to a mailbox's inbox from a
 * sender (an address, or everyone at a domain) and/or with words in its subject goes to one of the
 * mailbox's folders as it comes, marked read if the rule says so. The first rule made that holds
 * wins. Import-free but for the sender rules' checks, so the thread menu can carry it.
 */

/** The most rules a mailbox keeps. */
export const MAX_FOLDER_RULES = 200;
/** The longest subject words a rule looks for. */
export const FOLDER_RULE_SUBJECT_CHARS = 200;

export type FolderRuleMatch = { sender: string | null; subject: string | null };
export type FolderRuleView = FolderRuleMatch & { id: string; mailboxId: string; mailbox: string; folderId: string; folder: string; markRead: boolean };

/** The folders a rule may file mail in: the mailbox's own and its archive, never the inbox, sent mail, drafts, the snoozed, the trash or junk. */
export const fileableTo = (folder: { role: string | null }) => !folder.role || folder.role === "archive";

/** A rule's sender as kept: an address in lower case, or a bare domain (never a public mail service's); null when it names none, undefined when it is not one. */
export function folderRuleSender(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return ruleSender(value, "focus") ?? undefined;
}

/** A rule's subject words as kept: one line, trimmed; null when it names none, undefined when too long. */
export function folderRuleSubject(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const words = value.replace(/\s+/g, " ").trim();
  if (!words) return null;
  return words.length > FOLDER_RULE_SUBJECT_CHARS ? undefined : words;
}

/** Whether a rule holds for a message: its sender's address (or its domain) and its subject's words, case left aside, whichever it names. */
export function folderRuleHolds(rule: FolderRuleMatch, message: { fromAddress: string; subject: string }): boolean {
  if (!rule.sender && !rule.subject) return false;
  if (rule.sender) {
    const from = message.fromAddress.trim().toLowerCase();
    if (from !== rule.sender && senderDomain(from) !== rule.sender) return false;
  }
  return !rule.subject || message.subject.toLocaleLowerCase("en").includes(rule.subject.toLocaleLowerCase("en"));
}

/** The first of `rules` (in the order they were made) that holds for the message, or null. */
export function folderRuleFor<R extends FolderRuleMatch>(rules: readonly R[], message: { fromAddress: string; subject: string }): R | null {
  return rules.find((r) => folderRuleHolds(r, message)) ?? null;
}
