import { and, asc, count, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { mailbox, mailFolder, mailFolderRule, mailMessage } from "@/db/schema";
import { fileableTo, folderRuleFor, folderRuleSender, folderRuleSubject, MAX_FOLDER_RULES, type FolderRuleView } from "@/lib/mail-folder-rules";
import { RowMailError } from "@/server/row-mail/settings";
import { requireOwnMailbox } from "./access";
import { fileMessages } from "./write";

/**
 * A mailbox owner's folder rules (lib/mail-folder-rules.ts): made from a conversation's menu in
 * Mail or by the person's AI chat (ai-chat-mail.ts), listed and taken away in Account > Mail, and
 * applied to mail as it comes to the inbox (indexer.ts `arrived`, after blocked senders' mail went
 * to the junk). Mail they file isn't pushed (notify.ts `filedByRule`).
 */

type Box = typeof mailbox.$inferSelect;
type RuleRow = typeof mailFolderRule.$inferSelect;

/** A mailbox's rules, in the order they were made (the first that holds wins). */
export async function rulesOf(mailboxId: string): Promise<RuleRow[]> {
  return db.select().from(mailFolderRule).where(eq(mailFolderRule.mailboxId, mailboxId)).orderBy(asc(mailFolderRule.createdAt));
}

/** The person's rules in all their mailboxes, for Account > Mail. */
export async function listFolderRules(userId: string): Promise<FolderRuleView[]> {
  return db
    .select({
      id: mailFolderRule.id,
      mailboxId: mailFolderRule.mailboxId,
      mailbox: mailbox.address,
      folderId: mailFolderRule.folderId,
      folder: mailFolder.name,
      sender: mailFolderRule.sender,
      subject: mailFolderRule.subject,
      markRead: mailFolderRule.markRead,
    })
    .from(mailFolderRule)
    .innerJoin(mailbox, eq(mailbox.id, mailFolderRule.mailboxId))
    .innerJoin(mailFolder, eq(mailFolder.id, mailFolderRule.folderId))
    .where(eq(mailbox.userId, userId))
    .orderBy(asc(mailbox.address), asc(mailFolderRule.createdAt));
}

export type FolderRuleInput = { mailboxId: string; folderId: string; sender?: string | null; subject?: string | null; markRead?: boolean };

/** Checks a rule as it would be made: its mailbox, folder, sender and subject; throws `invalid` for anything else. */
export async function checkFolderRule(userId: string, input: FolderRuleInput) {
  const box = await requireOwnMailbox(userId, input?.mailboxId);
  const sender = folderRuleSender(input.sender);
  const subject = folderRuleSubject(input.subject);
  if (sender === undefined || subject === undefined || (!sender && !subject)) throw new RowMailError("invalid");
  const [folder] = typeof input.folderId === "string" ? await db.select().from(mailFolder).where(and(eq(mailFolder.id, input.folderId), eq(mailFolder.mailboxId, box.id))) : [];
  if (!folder || !fileableTo(folder)) throw new RowMailError("invalid");
  return { box, folder, sender, subject, markRead: input.markRead === true };
}

/**
 * Files the mailbox's mail from a sender and/or with words in its subject in a folder from now on;
 * a rule for the same sender and words is replaced. Returns the rule's id and the folder it filed
 * in before (null: it is new), for Undo.
 */
export async function setFolderRule(userId: string, input: FolderRuleInput): Promise<{ id: string; previous: { folderId: string; markRead: boolean } | null }> {
  const { box, folder, sender, subject, markRead } = await checkFolderRule(userId, input);
  const rules = await rulesOf(box.id);
  const same = rules.find((r) => r.sender === sender && r.subject === subject);
  if (same) {
    await db.update(mailFolderRule).set({ folderId: folder.id, markRead }).where(eq(mailFolderRule.id, same.id));
    return { id: same.id, previous: { folderId: same.folderId, markRead: same.markRead } };
  }
  const [kept] = await db.select({ n: count() }).from(mailFolderRule).where(eq(mailFolderRule.mailboxId, box.id));
  if ((kept?.n ?? 0) >= MAX_FOLDER_RULES) throw new RowMailError("invalid");
  const [row] = await db.insert(mailFolderRule).values({ mailboxId: box.id, folderId: folder.id, sender, subject, markRead }).returning({ id: mailFolderRule.id });
  return { id: row.id, previous: null };
}

/** Takes a rule away: its mail stays in the inbox as it comes again. */
export async function removeFolderRule(userId: string, input: { id: string }) {
  if (typeof input?.id !== "string") return null;
  const [rule] = await db
    .select({ id: mailFolderRule.id })
    .from(mailFolderRule)
    .innerJoin(mailbox, eq(mailbox.id, mailFolderRule.mailboxId))
    .where(and(eq(mailFolderRule.id, input.id), eq(mailbox.userId, userId)));
  if (rule) await db.delete(mailFolderRule).where(eq(mailFolderRule.id, rule.id));
  return null;
}

/** The ids of these messages a rule of the mailbox files: they leave the inbox as they come, so aren't pushed. */
export async function filedByRule(mailboxId: string, messages: { id: string; fromAddress: string; subject: string }[]): Promise<Set<string>> {
  if (!messages.length) return new Set();
  const rules = await rulesOf(mailboxId);
  return new Set(rules.length ? messages.filter((m) => folderRuleFor(rules, m)).map((m) => m.id) : []);
}

/**
 * Mail just come to the inbox (indexer.ts `arrived`) goes to the folder of the first rule that
 * holds for it, read where the rule says. Only what is still in the inbox moves: a blocked sender's
 * went to the junk first. Returns how many messages went.
 */
export async function fileArrived(box: Box, messageIds: string[]): Promise<number> {
  if (!messageIds.length) return 0;
  const rules = await rulesOf(box.id);
  if (!rules.length) return 0;
  const folders = await db.select().from(mailFolder).where(eq(mailFolder.mailboxId, box.id));
  const inbox = folders.find((f) => f.role === "inbox");
  if (!inbox) return 0;
  const messages = await db
    .select()
    .from(mailMessage)
    .where(and(eq(mailMessage.mailboxId, box.id), eq(mailMessage.folderId, inbox.id), inArray(mailMessage.id, messageIds)));
  const byRule = new Map<string, { rule: RuleRow; messages: typeof messages }>();
  for (const message of messages) {
    const rule = folderRuleFor(rules, message);
    if (!rule) continue;
    const entry = byRule.get(rule.id) ?? { rule, messages: [] };
    entry.messages.push(message);
    byRule.set(rule.id, entry);
  }
  let filed = 0;
  for (const { rule, messages: list } of byRule.values()) {
    const target = folders.find((f) => f.id === rule.folderId);
    if (!target || !fileableTo(target)) continue;
    await fileMessages(box, list, target, { seen: rule.markRead });
    filed += list.length;
  }
  return filed;
}
