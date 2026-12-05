/**
 * The AI chat on the person's own mail, where they may use the Mail tab in the workspace
 * (mail-client/read.ts mailTabShown): `search_mail`, `read_mail` and `read_mail_attachment` (a
 * message's file, mail-client/ai-files.ts) read it as the tab does (never marking anything seen),
 * `draft_mail` saves a draft in their Drafts folder. Nothing here sends mail: the person sends a
 * draft from the Mail tab.
 *
 * Mail and its files are anyone's words. What the tools read comes back framed as data from outside, and once an
 * answer read mail, ai-chat.ts asks the person before every change and note for the rest of it,
 * even in Auto. A draft could carry what the model read to an address an email named: each is
 * asked about in every mode, showing its sender, every recipient, the subject and the text, and
 * "don't ask again" isn't offered. Only the person's own chat in the app has these tools: not
 * research, the Telegram bot (a connected app), MCP or use_tool (mail-client/access.ts).
 *
 * An agent's run gets them only for the mailboxes its person opened to it (agents/mail.ts), held to
 * those (`boxes`). No one is asked about its drafts, so who they go to is checked here instead: a
 * reply only to the people of its thread, a new email only to addresses the person wrote in their
 * message or task (`typed`) or the mailbox's own.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import { db } from "@/db";
import { mailbox, mailFolder, mailMessage } from "@/db/schema";
import type { MailSortAction } from "@/db/schema/ai";
import type { ChatActionView } from "@/lib/ai-chat";
import { env } from "@/lib/env";
import { formatBytes } from "@/lib/files";
import { normalizeAddress } from "@/lib/mail";
import { draftHtml } from "@/lib/mail-ai";
import { mailFileKind } from "@/lib/mail-ai-files";
import { fileableTo, FOLDER_RULE_SUBJECT_CHARS, folderRuleSender, folderRuleSubject } from "@/lib/mail-folder-rules";
import { ALL_INBOXES, MAIL_MAX_THREADS, MAX_MAIL_FOLDERS, movableTo, type MailAgentDeed, type MailAgentMark, type MailThreadItem } from "@/lib/mail-client";
import { AccessError } from "@/server/access";
import { AiError, type AiTool } from "@/server/ai";
import { externalData } from "@/server/ai/frame";
import { formatSources } from "@/server/ai/prompts";
import { registerWeb, unknownArguments, type Registry, type ToolOutcome } from "@/server/ai-tools";
import { connectedAppCall } from "@/server/connected-app";
import { loadMessages } from "@/i18n/messages";
import { recipientLocale } from "@/server/mail/locale";
import { MailConnectError } from "@/server/row-mail/connect";
import { RowMailError } from "@/server/row-mail/settings";
import { threadForAi, type AiMailFiles } from "@/server/mail-client/ai";
import { mailFileForAi } from "@/server/mail-client/ai-files";
import { conversationText } from "@/server/mail-client/ai-prompts";
import { saveDraft } from "@/server/mail-client/drafts";
import { outgoingBody } from "@/server/mail-client/outgoing";
import { listMailboxes, listThreads, mailTabShown, openMailbox, ownMessage } from "@/server/mail-client/read";
import { requireOwnMailbox } from "@/server/mail-client/access";
import { setFolderRule } from "@/server/mail-client/folder-rules";
import { makeOwnFolder } from "@/server/mail-client/folders";
import { withImap } from "@/server/mail-client/pool";
import { mailAction } from "@/server/mail-client/write";

export const MAIL_TOOL_NAMES = { search: "search_mail", read: "read_mail", attachment: "read_mail_attachment", draft: "draft_mail" } as const;

/** Threads a search lists, a thread's text read, a file's text read at once, and a draft's recipients and text, at most. */
const SEARCH_THREADS = 15;
const THREAD_CHARS = 20_000;
const FILE_CHARS = 30_000;
const MAX_DRAFT_RECIPIENTS = 20;
const DRAFT_CHARS = 20_000;
const SUBJECT_CHARS = 300;
/** How long a search waits for the first read of a mailbox the Mail tab never opened. */
const FIRST_READ_MS = 15_000;

const READ_TOOLS: AiTool[] = [
  {
    name: MAIL_TOOL_NAMES.search,
    description:
      "Searches the person's own email: all their mailboxes in this workspace, every folder but the trash and junk, newest first. Words match senders, recipients, subjects and the text of the messages. Returns threads, each with a message_id to read it with read_mail.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'A few distinctive words or names, and these if they help: from:, to:, subject:, has:attachment, is:unread, after:YYYY-MM-DD, before:YYYY-MM-DD (a value with spaces in quotes: subject:"price offer").',
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: MAIL_TOOL_NAMES.read,
    description:
      "Reads an email thread by a message_id from search_mail: its last messages, oldest first, as a numbered source to cite, the files of those messages (read one with read_mail_attachment), and the database row its other party is, when there is one (read it with read_page). Doesn't mark the mail as read.",
    parameters: {
      type: "object",
      properties: { message_id: { type: "string", description: "A message_id from search_mail." } },
      required: ["message_id"],
      additionalProperties: false,
    },
  },
  {
    name: MAIL_TOOL_NAMES.attachment,
    description:
      "Reads a file of an email that read_mail listed, as a numbered source to cite: PDF, Word, Excel and PowerPoint documents, CSV, text, calendar, contact, XML (e-invoices) and JSON files and forwarded emails as their text; an image as its text written out and a description. A scanned PDF has no text to read. Doesn't mark the mail as read.",
    parameters: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "The message_id read_mail gave the file under." },
        file: { type: "string", description: "The file's number from read_mail, as \"2\" or \"1.3\"." },
        from_char: { type: "number", description: "Where to read on in a long file, from the note of the read before." },
      },
      required: ["message_id", "file"],
      additionalProperties: false,
    },
  },
];

const DRAFT_TOOL: AiTool = {
  name: MAIL_TOOL_NAMES.draft,
  description:
    "Saves an email as a draft in the person's Drafts folder, once they approve it; it is never sent: they send it from the Mail tab. With reply_to it answers that message in its thread, the earlier mail under it.",
  parameters: {
    type: "object",
    properties: {
      to: { type: "array", items: { type: "string" }, description: "Email addresses: ones the person named, or the people of the thread it answers." },
      cc: { type: "array", items: { type: "string" } },
      subject: { type: "string", description: 'For an answer, the thread\'s subject with "Re: " before it.' },
      body: { type: "string", description: "The text, in the language the email should be in: paragraphs, - lists and **bold**. Without a signature: the mailbox's is added." },
      reply_to: { type: "string", description: "The message_id (from search_mail or read_mail) it answers." },
    },
    required: ["to", "subject", "body"],
    additionalProperties: false,
  },
};

/** draft_mail as an agent's run has it: saved without asking, so its recipients are checked (prepareMailDraft). */
const AGENT_DRAFT_TOOL: AiTool = {
  ...DRAFT_TOOL,
  description:
    "Saves an email as a draft in the person's Drafts folder; it is never sent: they read it and send it from the Mail tab. With reply_to it answers that message in its thread, the earlier mail under it, and goes only to people of that thread; a new email goes only to addresses the person wrote in their message or task.",
};

/**
 * What an agent's run does to the person's mail besides reading and drafting: sorting threads. A
 * thread's summary is written only when the person asks for it in the Mail tab (mail-client/ai.ts),
 * on the fast model, never by a run on its own.
 */
export const AGENT_MAIL_ACTION_NAMES = { sort: "sort_mail" } as const;
export const AGENT_MAIL_ACTIONS: ReadonlySet<string> = new Set(Object.values(AGENT_MAIL_ACTION_NAMES));
const SORT_ACTIONS: readonly MailSortAction[] = ["read", "unread", "star", "unstar", "archive", "move"];

const AGENT_ACTION_TOOLS: AiTool[] = [
  {
    name: AGENT_MAIL_ACTION_NAMES.sort,
    description:
      "Sorts an email thread of the person's: marks it read or unread, stars or unstars it, archives it, or moves it to one of the mailbox's folders by its name. Never the trash or junk, never deleting: the person can undo any of it in the Mail tab.",
    parameters: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "A message_id of the thread (from read_mail, search_mail or the email that came)." },
        action: { type: "string", enum: [...SORT_ACTIONS] },
        folder: { type: "string", description: "For move: the name of the folder, as the Mail tab shows it." },
      },
      required: ["message_id", "action"],
      additionalProperties: false,
    },
  },
];

/**
 * sort_mail as the person's own chat has it: many threads in one call (all a search matches, not
 * only the page search_mail lists), one ask for them all, and a folder made for a move when the
 * person wants a new one (prepareMailSort).
 */
const CHAT_SORT_TOOL: AiTool = {
  name: AGENT_MAIL_ACTION_NAMES.sort,
  description:
    "Sorts threads of the person's email, once they approve: marks them read or unread, stars or unstars them, archives them, or moves them to a folder of their mailbox by its name. Give the threads as a query (every thread search_mail would find with it, up to 200, not only the 15 it lists) or as message_ids. Never the trash or junk, never deleting: the person can undo any of it in the Mail tab.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "The threads search_mail finds with this query, all of them (as search_mail takes it: from:, subject:, after: …)." },
      message_ids: { type: "array", items: { type: "string" }, description: "Or these threads, by message_ids from search_mail or read_mail." },
      action: { type: "string", enum: [...SORT_ACTIONS] },
      folder: { type: "string", description: "For move: the folder's name, as the Mail tab shows it." },
      new_folder: { type: "boolean", description: "For move: true when the person wants the threads in a folder the mailbox may not have yet; it is made, by the name in folder." },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

/**
 * add_mail_rule as the person's own chat has it: a folder rule (mail-client/folder-rules.ts) for
 * mail still to come, asked about each time (prepareMailRule).
 */
/** The most rules one add_mail_rule call sets, all asked about on one card. */
export const MAX_RULES_PER_CALL = 50;

const RULE_ITEM = {
  type: "object",
  properties: {
    sender: { type: "string", description: "An email address, or a domain (npmjs.com) for everyone at it." },
    subject: { type: "string", description: "Words the subject holds." },
    folder: { type: "string", description: "The folder's name, as the Mail tab shows it." },
    new_folder: { type: "boolean", description: "true when the person wants a folder the mailbox may not have yet; it is made, by the name in folder." },
    mark_read: { type: "boolean" },
  },
  required: ["folder"],
  additionalProperties: false,
};

const CHAT_RULE_TOOL: AiTool = {
  name: "add_mail_rule",
  description: `Files the person's mail still to come in folders as it arrives, once they approve: each rule sends mail from a sender (an address, or a domain for everyone there) and/or with words in its subject from the inbox to its folder, marked read with mark_read. Put every rule the person wants in one call (up to ${MAX_RULES_PER_CALL}): they approve them all on one card. Mail already there isn't moved: sort_mail does that. The person removes a rule in their account's Mail settings.`,
  parameters: {
    type: "object",
    properties: {
      rules: { type: "array", minItems: 1, maxItems: MAX_RULES_PER_CALL, items: RULE_ITEM },
      mailbox: { type: "string", description: "Which of the person's mailboxes, by its address, when they have several; else their default one." },
    },
    required: ["rules"],
    additionalProperties: false,
  },
};

/** The mail tools of an agent's run held to these mailboxes (agents/mail.ts runMailboxes): none without one. */
export const agentMailToolset = (boxes: readonly string[]): AiTool[] => (boxes.length ? [...READ_TOOLS, AGENT_DRAFT_TOOL, ...AGENT_ACTION_TOOLS] : []);

/**
 * The mail tools to offer in this chat: none outside the app (the Telegram bot runs as a connected
 * app), where the person can't use the Mail tab, or in research; only the reading ones where
 * changes are off.
 */
export async function chatMailToolset(userId: string, workspaceId: string, { writes }: { writes: boolean }): Promise<AiTool[]> {
  if (connectedAppCall(userId) || !(await mailTabShown(userId, workspaceId))) return [];
  return writes ? [...READ_TOOLS, DRAFT_TOOL, CHAT_SORT_TOOL, CHAT_RULE_TOOL] : READ_TOOLS;
}

export const isChatMailTool = (name: string) => (Object.values(MAIL_TOOL_NAMES) as string[]).includes(name) || name === CHAT_SORT_TOOL.name || name === CHAT_RULE_TOOL.name;
/** The chat's add_mail_rule, a standing rule for mail to come, asked about each time (chat-dispatch.ts). */
export const isChatMailRule = (name: string) => name === CHAT_RULE_TOOL.name;
/** The chat's sort_mail, which changes the person's mail and so is answered as a change (chat-dispatch.ts). */
export const isChatMailSort = (name: string) => name === CHAT_SORT_TOOL.name;

const argumentNames = (tool: AiTool) => Object.keys((tool.parameters as { properties?: object }).properties ?? {});
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const shown = (a: { address: string; name: string | null }) => (a.name ? `${oneLine(a.name)} <${a.address}>` : a.address);

/** The Mail tab's address of a thread, or of a folder without `threadId`. */
export function mailPath(workspaceId: string, at: { mailboxId: string; folderId: string; threadId?: string }): string {
  const params = new URLSearchParams({ box: at.mailboxId, f: at.folderId, ...(at.threadId ? { t: at.threadId } : {}) });
  return `/w/${workspaceId}/mail?${params}`;
}

/**
 * Runs search_mail, read_mail or read_mail_attachment as `userId`, with at most `room` characters
 * of what comes back; `boxes` holds an agent's run to the mailboxes opened to it.
 */
export async function runChatMailTool(
  userId: string,
  workspaceId: string,
  call: { name: string; arguments: Record<string, unknown> },
  registry: Registry,
  room: number,
  boxes?: readonly string[],
): Promise<ToolOutcome> {
  if (room < 1_000) return { content: "There is no room left in this request to read more mail. Answer with what you have.", isError: true };
  const tool = READ_TOOLS.find((t) => t.name === call.name);
  if (!tool) return { content: `Unknown tool ${call.name}.`, isError: true };
  const refused = unknownArguments(call.name, call.arguments, argumentNames(tool));
  if (refused) return refused;
  try {
    if (call.name === MAIL_TOOL_NAMES.search) return await searchMail(userId, workspaceId, text(call.arguments.query, 500), room, boxes);
    if (call.name === MAIL_TOOL_NAMES.attachment) return await readMailAttachment(userId, workspaceId, call.arguments, registry, room, boxes);
    return await readMail(userId, workspaceId, text(call.arguments.message_id, 100), registry, room, boxes);
  } catch (error) {
    // The mail server can't be reached, or stopped answering and was closed (pool.ts ConnectionLost).
    if (error instanceof MailConnectError) return { content: "The mail server can't be reached now. Answer with what you have.", isError: true };
    if (error instanceof RowMailError || error instanceof AccessError) {
      const content =
        call.name === MAIL_TOOL_NAMES.search
          ? "The mail can't be searched now. Answer with what you have."
          : call.name === MAIL_TOOL_NAMES.attachment
            ? "No file with that message_id and number can be read. Use a message_id and file number read_mail listed."
            : "No email with that message_id can be read. Use a message_id from search_mail.";
      return { content, isError: true };
    }
    throw error;
  }
}

async function searchMail(userId: string, workspaceId: string, query: string, room: number, boxes?: readonly string[]): Promise<ToolOutcome> {
  if (!query) return { content: `${MAIL_TOOL_NAMES.search} needs a query.`, isError: true };
  const reading = await readFirst(userId, workspaceId, boxes);
  const page = await listThreads(userId, { mailboxId: ALL_INBOXES, folderId: "", workspaceId, search: query, ...(boxes ? { mailboxIds: [...boxes] } : {}) });
  const items = page.items.slice(0, SEARCH_THREADS);
  const step = { kind: "mail" as const, action: "search" as const, query, results: items.length };
  const still = reading ? " Some of the person's mail is still being read for the first time, so this search doesn't cover it yet: say so, and that asking again in a minute will." : "";
  if (!items.length) return { content: `No email matched.${still || " Try other words, or answer that the mail has nothing on it."}`, step };
  return {
    content: `${externalData(`The person's email matching "${query.replace(/"/g, "'")}" follows, newest first; read a thread with ${MAIL_TOOL_NAMES.read}.`, items.map(threadLine).join("\n\n").slice(0, room - 500))}${still ? `\n\n${still.trim()}` : ""}`,
    step,
  };
}

/**
 * Reads the mailboxes the Mail tab never opened (their folders and newest mail, as opening the tab
 * does), waiting at most FIRST_READ_MS: without it, mail of someone who never opened the tab isn't
 * in the index the search reads. Whether one is still being read.
 */
async function readFirst(userId: string, workspaceId: string, boxes?: readonly string[]): Promise<boolean> {
  const unread = (await listMailboxes(userId, workspaceId)).filter((box) => box.folders === null && box.status !== "error" && (!boxes || boxes.includes(box.id)));
  if (!unread.length) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = Promise.allSettled(unread.map((box) => openMailbox(userId, box.id))).then(() => true);
  const done = await Promise.race([read, new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), FIRST_READ_MS)))]);
  clearTimeout(timer);
  return !done;
}

function threadLine(item: MailThreadItem): string {
  const marks = [`${item.count} ${item.count === 1 ? "message" : "messages"}`, item.unread ? "unread" : "", item.hasAttachments ? "with files" : "", item.hasDraft ? "with a draft" : ""].filter(Boolean);
  return [
    `message_id: ${item.messageId}`,
    `Subject: ${oneLine(item.subject) || "(no subject)"}`,
    `From: ${item.senders.map(shown).join(", ")}`,
    `Date: ${item.sentAt.slice(0, 16).replace("T", " ")} UTC · ${marks.join(" · ")}`,
    ...(item.row ? [`Row: ${oneLine(item.row.title) || "(untitled)"} (page_id ${item.row.rowId})`] : []),
    oneLine(item.preview),
  ].join("\n");
}

async function readMail(userId: string, workspaceId: string, messageId: string, registry: Registry, room: number, boxes?: readonly string[]): Promise<ToolOutcome> {
  if (!messageId) return { content: `${MAIL_TOOL_NAMES.read} needs a message_id.`, isError: true };
  const { box, message } = await ownMessage(userId, messageId);
  if (box.workspaceId !== workspaceId || (boxes && !boxes.includes(box.id))) throw new AccessError();
  const at = { mailboxId: box.id, folderId: message.folderId, threadId: message.threadId };
  const thread = await threadForAi(userId, at).catch((error) => {
    if (error instanceof AiError) throw new RowMailError("gone");
    throw error;
  });
  const row = thread.row ? `\n\nThe other party is the database row "${oneLine(thread.row.title) || "(untitled)"}" (page_id ${thread.row.rowId}).` : "";
  const files = filesText(thread.files, Math.min(FILES_CHARS, Math.floor(room / 4)));
  const path = mailPath(workspaceId, at);
  const entry = registerWeb(registry, {
    url: `${env.appUrl}${path}`,
    title: oneLine(thread.subject) || "(no subject)",
    text: `${conversationText(thread.messages, Math.min(THREAD_CHARS, room - 800) - row.length - files.length)}${files}${row}`,
  });
  return {
    // Its subject is the sender's words: it goes inside the frame (formatSources' title), never in the intro.
    content: externalData("An email thread follows.", formatSources([entry])),
    step: { kind: "mail", action: "read", subject: entry.title, url: path },
  };
}

/** Files listed per message at most, characters of a file's name, and of the whole list. */
const FILES_PER_MESSAGE = 20;
const FILE_NAME_CHARS = 150;
const FILES_CHARS = 5_000;

/** The files of a thread's messages read_mail lists, in about `max` characters, to read with read_mail_attachment; "" without any. */
function filesText(files: AiMailFiles[], max: number): string {
  if (!files.length) return "";
  const lines = files.flatMap((f) => [
    `From ${f.from} (message_id ${f.messageId}):`,
    ...f.attachments.slice(0, FILES_PER_MESSAGE).map((a) => {
      const read = mailFileKind(a.contentType, a.name) ? "" : " · not read";
      return `- file ${a.part}: ${oneLine(a.name).slice(0, FILE_NAME_CHARS)} (${oneLine(a.contentType).slice(0, 100)}, ${formatBytes(a.size)})${read}`;
    }),
    ...(f.attachments.length > FILES_PER_MESSAGE ? [`- and ${f.attachments.length - FILES_PER_MESSAGE} more`] : []),
  ]);
  let list = lines.join("\n");
  if (list.length > max) list = `${list.slice(0, Math.max(0, list.lastIndexOf("\n", max)))}\n- … and more`;
  return `\n\nFiles of these messages (read one with ${MAIL_TOOL_NAMES.attachment}):\n${list}`;
}

/** The longest a part number is: IMAP numbers parts with dots, a few levels deep. */
const PART = /^\d{1,4}(\.\d{1,4}){0,7}$/;

async function readMailAttachment(userId: string, workspaceId: string, args: Record<string, unknown>, registry: Registry, room: number, boxes?: readonly string[]): Promise<ToolOutcome> {
  const messageId = text(args.message_id, 100);
  const part = typeof args.file === "number" ? String(args.file) : text(args.file, 40);
  if (!messageId || !PART.test(part)) return { content: `${MAIL_TOOL_NAMES.attachment} needs a message_id and a file number read_mail listed.`, isError: true };
  const { box, message } = await ownMessage(userId, messageId);
  if (box.workspaceId !== workspaceId || (boxes && !boxes.includes(box.id))) throw new AccessError();
  // An agent's run takes from the workspace's allowance, as its own turns do.
  const read = await mailFileForAi(userId, workspaceId, { messageId, part }, { background: boxes !== undefined });
  const subject = oneLine(message.subject) || "(no subject)";
  const at = { mailboxId: box.id, folderId: message.folderId, threadId: message.threadId };
  const step = { kind: "mail" as const, action: "attachment" as const, name: oneLine(read.name).slice(0, FILE_NAME_CHARS), subject, url: mailPath(workspaceId, at) };
  if ("problem" in read) {
    const why = {
      kind: "Files of this kind aren't read: answer that you can't open it, and what its name and type say.",
      tooLarge: "The file is too large to read.",
      empty: "The file has no text to read: it may be a scan, an image of text in a PDF, or a locked or damaged file. Say so.",
      noImageModel: "No model here can look at images, so this image can't be read. Say so.",
      failed: "The image couldn't be read now. Answer with what you have.",
    }[read.problem];
    // Without the file's name: it is the sender's words, and this answer isn't framed.
    return { content: why, isError: true, ...(read.usage ? { usage: read.usage } : {}) };
  }

  const length = read.text.length;
  const start = Math.max(1, Math.floor(Number(args.from_char) || 1));
  if (start > length) return { content: `The file has ${length} characters.`, isError: true };
  const shown = read.text.slice(start - 1, start - 1 + Math.max(0, Math.min(FILE_CHARS, room - 1_000)));
  if (!shown) return { content: "There is no room left in this request to read more of the file. Answer with what you have.", isError: true };
  const end = start + shown.length - 1;
  const more = end < length ? `Characters ${start}-${end} of ${length}: read on with from_char ${end + 1}.` : read.partial ? "Only the start of this long file was read." : undefined;
  const as = read.kind === "image" ? "The image's text and what it shows, as a model that looked at it wrote them." : undefined;
  const entry = registerWeb(registry, {
    url: `${env.appUrl}/api/mail/attachment?${new URLSearchParams({ m: messageId, p: part })}`,
    title: `${step.name} · ${subject}`,
    text: shown,
    note: [as, more].filter(Boolean).join(" ") || undefined,
  });
  return {
    // Its name and the email's subject are the sender's words: inside the frame (the title), not in the intro.
    content: externalData("A file of an email follows.", formatSources([entry])),
    step,
    ...(read.usage ? { usage: read.usage } : {}),
  };
}

/** A draft draft_mail would save, as the person is asked about it. */
export type PreparedDraft = {
  action: ChatActionView;
  workspaceId: string;
  box: { id: string; address: string };
  input: { to: string[]; cc: string[]; subject: string; html: string; replyTo: string | null; quote: { header: string[] } | null };
};

/** An agent's run: the mailboxes opened to it, and what the person wrote it (their message or task). */
export type AgentDraftScope = { boxes: readonly string[]; typed: readonly string[] };

/**
 * Checks a draft_mail call and works out the draft: its mailbox (the answered message's, else the
 * default one, or for an agent's run the first opened to it) and its text.
 */
export async function prepareMailDraft(
  userId: string,
  workspaceId: string,
  args: Record<string, unknown>,
  timeZone?: string,
  agent?: AgentDraftScope,
): Promise<PreparedDraft | ToolOutcome> {
  const refused = unknownArguments(DRAFT_TOOL.name, args, argumentNames(DRAFT_TOOL));
  if (refused) return refused;
  const list = (value: unknown) => (Array.isArray(value) ? value : value === undefined ? [] : [value]).map((v) => (typeof v === "string" ? normalizeAddress(v) : null));
  const to = list(args.to);
  const cc = list(args.cc);
  if ([...to, ...cc].some((a) => !a)) return { content: "Every recipient must be an email address.", isError: true };
  if (!to.length || to.length + cc.length > MAX_DRAFT_RECIPIENTS) return { content: `A draft goes to 1 to ${MAX_DRAFT_RECIPIENTS} addresses.`, isError: true };
  const subject = oneLine(text(args.subject, SUBJECT_CHARS));
  const body = text(args.body, DRAFT_CHARS + 1);
  if (!body) return { content: `${DRAFT_TOOL.name} needs the body.`, isError: true };
  if (body.length > DRAFT_CHARS) return { content: `The body is longer than ${DRAFT_CHARS} characters.`, isError: true };

  const replyId = text(args.reply_to, 100) || null;
  let answered: Awaited<ReturnType<typeof ownMessage>> | null = null;
  if (replyId) {
    answered = await ownMessage(userId, replyId).catch(() => null);
    if (!answered || answered.box.workspaceId !== workspaceId || (agent && !agent.boxes.includes(answered.box.id))) {
      return { content: "No email with that reply_to can be answered. Use a message_id from search_mail.", isError: true };
    }
  }
  const box = answered?.box ?? (await defaultMailbox(userId, workspaceId, agent?.boxes));
  if (!box) return { content: "The person has no mailbox here.", isError: true };
  if (agent) {
    const stranger = await strangerIn([...to, ...cc] as string[], box.address, answered ? { mailboxId: answered.box.id, threadId: answered.message.threadId } : null, agent.typed);
    if (stranger) {
      return {
        content: answered
          ? `${stranger} isn't among the people of the thread it answers: an answer goes only to them. Nothing was saved; leave them out, or give the text in your answer instead.`
          : `${stranger} isn't an address the person wrote in their message or task: a new email goes only to those. Nothing was saved; give the text in your answer instead.`,
        isError: true,
      };
    }
  }
  // The editor's Signature node (components/mail/compose-start.ts signatureBlock): sent under "-- ".
  const html = `${draftHtml(body)}${box.signature ? `<p></p><div data-signature="">${box.signature}</div>` : ""}`;
  let quote: PreparedDraft["input"]["quote"] = null;
  if (answered) {
    // The line over the earlier mail, as the composer writes it in the person's language (an
    // agent's run has no request, so no getTranslations).
    const locale = await recipientLocale(userId, "en");
    const t = createTranslator({ locale, messages: { composer: (await loadMessages(locale)).mail.composer }, namespace: "composer" });
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) }).format(answered.message.sentAt);
    quote = { header: [t("replyHeader", { date, name: answered.message.fromName || answered.message.fromAddress })] };
  }
  const addresses = (all: (string | null)[]) => [...new Set(all as string[])];
  // The card shows the text part that goes out, not the model's markdown.
  const shown = (await outgoingBody(draftHtml(body))).text || body;
  const input = { to: addresses(to), cc: addresses(cc).filter((a) => !to.includes(a)), subject, html, replyTo: answered?.message.id ?? null, quote };
  return {
    workspaceId,
    box: { id: box.id, address: box.address },
    input,
    action: { action: "draftMail", eachTime: true, target: null, title: subject, changes: [], content: shown, mail: { from: box.address, to: input.to, cc: input.cc } },
  };
}

/**
 * The first of an agent draft's recipients it may not write to, or null: for an answer, anyone but
 * the people of the thread; for a new email, anyone the person didn't write. The mailbox's own
 * address always may.
 */
async function strangerIn(recipients: string[], own: string, thread: { mailboxId: string; threadId: string } | null, typed: readonly string[]): Promise<string | null> {
  let known: Set<string>;
  if (thread) {
    const messages = await db
      .select({ from: mailMessage.fromAddress, to: mailMessage.to, cc: mailMessage.cc })
      .from(mailMessage)
      .where(and(eq(mailMessage.mailboxId, thread.mailboxId), eq(mailMessage.threadId, thread.threadId)));
    known = new Set(messages.flatMap((m) => [m.from, ...m.to.map((a) => a.address), ...m.cc.map((a) => a.address)]).map((a) => a.toLowerCase()));
  } else {
    // Each address written whole, without the sentence's last full stop or a suffix after an
    // apostrophe, straight or typographic ("ayse@acme.test’ye").
    const written = typed.join("\n").match(/[^\s@<>()",;:'’‘“”«»[\]]+@[^\s@<>()",;:'’‘“”«»[\]]+/g) ?? [];
    known = new Set(written.map((a) => normalizeAddress(a.replace(/\.+$/, ""))).filter((a): a is string => a !== null));
  }
  known.add(own.toLowerCase());
  return recipients.find((a) => !known.has(a.toLowerCase())) ?? null;
}

async function defaultMailbox(userId: string, workspaceId: string, boxes?: readonly string[]) {
  const [box] = await db
    .select()
    .from(mailbox)
    .where(and(eq(mailbox.workspaceId, workspaceId), eq(mailbox.userId, userId), boxes ? inArray(mailbox.id, [...boxes]) : undefined))
    .orderBy(desc(mailbox.isDefault), asc(mailbox.createdAt))
    .limit(1);
  return box ?? null;
}

/** Saves the draft the person approved, or says that nothing was saved. */
export async function saveMailDraft(userId: string, prepared: PreparedDraft, decision: "approve" | "always" | "decline"): Promise<ToolOutcome> {
  const step = { kind: "mail" as const, action: "draft" as const, subject: prepared.input.subject, to: prepared.input.to };
  if (decision === "decline") {
    return {
      content: "The person declined this draft: nothing was saved. Don't try it again; ask them what to change.",
      step: { ...step, url: null, outcome: "declined" },
    };
  }
  try {
    await saveDraft(userId, { mailboxId: prepared.box.id, bcc: [], ...prepared.input });
  } catch (error) {
    if (!(error instanceof RowMailError || error instanceof AccessError)) throw error;
    return { content: "The draft couldn't be saved on the mail server. Give the text in the answer instead.", isError: true, step: { ...step, url: null, outcome: "failed" } };
  }
  const [drafts] = await db
    .select({ id: mailFolder.id })
    .from(mailFolder)
    .where(and(eq(mailFolder.mailboxId, prepared.box.id), eq(mailFolder.role, "drafts")));
  return {
    content: `The draft is saved in the Drafts folder of ${prepared.box.address}. It is not sent: the person reviews and sends it from the Mail tab.`,
    step: { ...step, url: drafts ? mailPath(prepared.workspaceId, { mailboxId: prepared.box.id, folderId: drafts.id }) : null, outcome: "done" },
  };
}

/**
 * Notes on a message what an agent did with it (`mail_message.agent_marks`), once per deed: the Mail
 * tab marks its thread. Never throws: the mark is a courtesy, not the work.
 */
export async function markMail(messageId: string, agentId: string, deed: MailAgentDeed) {
  try {
    await db.transaction(async (tx) => {
      const [row] = await tx.select({ marks: mailMessage.agentMarks }).from(mailMessage).where(eq(mailMessage.id, messageId)).for("update");
      if (!row) return;
      const marks: MailAgentMark[] = row.marks ?? [];
      const mine = marks.find((m) => m.agentId === agentId);
      const at = new Date().toISOString();
      const next = mine
        ? marks.map((m) => (m === mine ? { ...m, did: m.did.includes(deed) ? m.did : [...m.did, deed], at } : m))
        : [...marks, { agentId, did: [deed], at }];
      await tx.update(mailMessage).set({ agentMarks: next }).where(eq(mailMessage.id, messageId));
    });
  } catch (error) {
    console.warn("[mail] could not mark a message an agent worked on:", (error as Error)?.message ?? error);
  }
}

/**
 * Runs sort_mail for an agent's run, as `userId` (the mailbox's owner), on a
 * thread of the mailboxes opened to it (`boxes`).
 */
export async function runAgentMailAction(
  userId: string,
  workspaceId: string,
  call: { name: string; arguments: Record<string, unknown> },
  scope: { boxes: readonly string[]; agentId: string },
): Promise<ToolOutcome> {
  const tool = AGENT_ACTION_TOOLS.find((t) => t.name === call.name);
  if (!tool) return { content: `Unknown tool ${call.name}.`, isError: true };
  const refused = unknownArguments(call.name, call.arguments, argumentNames(tool));
  if (refused) return refused;
  const found = await ownMessage(userId, text(call.arguments.message_id, 100)).catch(() => null);
  if (!found || found.box.workspaceId !== workspaceId || !scope.boxes.includes(found.box.id)) {
    return { content: "No email with that message_id can be found. Use a message_id from read_mail or search_mail.", isError: true };
  }
  const { box, message } = found;
  const subject = oneLine(message.subject) || "(no subject)";
  const url = mailPath(workspaceId, { mailboxId: box.id, folderId: message.folderId, threadId: message.threadId });

  const action = SORT_ACTIONS.find((a) => a === call.arguments.action);
  if (!action) return { content: `action is one of ${SORT_ACTIONS.join(", ")}.`, isError: true };
  let to: { id: string; name: string } | null = null;
  if (action === "move") {
    const name = text(call.arguments.folder, 200).toLocaleLowerCase();
    const folders = await db.select().from(mailFolder).where(eq(mailFolder.mailboxId, box.id));
    const target = folders.find((f) => f.name.toLocaleLowerCase() === name || f.path.toLocaleLowerCase() === name);
    if (!target || !movableTo(target) || target.role === "trash" || target.role === "junk" || target.id === message.folderId) {
      const names = folders.filter((f) => movableTo(f) && f.role !== "trash" && f.role !== "junk" && f.id !== message.folderId).map((f) => `"${f.name}"`);
      return { content: `There is no folder "${name}" to move it to. The folders: ${names.join(", ") || "none"}.`, isError: true };
    }
    to = { id: target.id, name: target.name };
  } else if (call.arguments.folder !== undefined) {
    return { content: "folder goes only with action move.", isError: true };
  }
  try {
    await mailAction(userId, { mailboxId: box.id, folderId: message.folderId, threadIds: [message.threadId], action, ...(to ? { to: to.id } : {}) });
  } catch (error) {
    if (!(error instanceof RowMailError || error instanceof AccessError)) throw error;
    return { content: "The mail server didn't take the change. Leave the thread as it is.", isError: true };
  }
  // The message keeps its row when it moves (write.ts), so its mark goes along.
  await markMail(message.id, scope.agentId, "sorted");
  const where = action === "move" || action === "archive" ? (await locate(message.id)) ?? url : url;
  return { content: `Done: the thread is ${SORT_DONE[action]}${to ? ` "${to.name}"` : ""}.`, step: { kind: "mail", action: "sort", subject, did: action, folder: to?.name ?? null, url: where } };
}

const SORT_DONE: Record<MailSortAction, string> = { read: "marked read", unread: "marked unread", star: "starred", unstar: "unstarred", archive: "archived", move: "moved to" };

/** The Mail tab's address of a message's thread where it is now (after a move), or null when it left the index. */
async function locate(messageId: string) {
  const [row] = await db
    .select({ mailboxId: mailMessage.mailboxId, folderId: mailMessage.folderId, threadId: mailMessage.threadId, workspaceId: sql<string>`(select ${mailbox.workspaceId} from ${mailbox} where ${mailbox.id} = ${mailMessage.mailboxId})` })
    .from(mailMessage)
    .where(eq(mailMessage.id, messageId));
  return row ? mailPath(row.workspaceId, row) : null;
}

/**
 * Threads one sort_mail call of the chat sorts, search pages it looks through for them, the
 * subjects its ask shows, and a new folder's name, at most.
 */
const SORT_THREADS = MAIL_MAX_THREADS;
const SORT_PAGES = 20;
const SORT_SUBJECTS = 8;
const FOLDER_NAME_CHARS = 100;

/** Where a thread's messages are: a search lists a thread once, from the inbox, wherever they are. */
type Place = { mailboxId: string; folderId: string; threadId: string };
const threadKey = (t: { mailboxId: string; threadId: string }) => `${t.mailboxId}:${t.threadId}`;

/**
 * Threads sort_mail would sort, as the person is asked about them. A run parked on the ask and
 * taken up by another process prepares the call again, so a query may then find a few more.
 */
export type PreparedSort = {
  action: ChatActionView;
  workspaceId: string;
  did: MailSortAction;
  /** A move's folder by name, and each mailbox's folder it goes to (null: made for it). */
  folder: string | null;
  targets: Map<string, string | null>;
  /** The threads by the mailbox and folder their messages are in, which mailAction takes them from. */
  groups: { mailboxId: string; folderId: string; threadIds: string[] }[];
  first: { subject: string };
  threads: number;
  /** The query found more threads to sort than one call takes. */
  more: boolean;
};

/** The folders the messages of these threads are in, one row per thread and folder. */
async function placesOf(keys: { mailboxId: string; threadId: string }[]): Promise<Place[]> {
  if (!keys.length) return [];
  return db
    .selectDistinct({ mailboxId: mailMessage.mailboxId, folderId: mailMessage.folderId, threadId: mailMessage.threadId })
    .from(mailMessage)
    .where(sql`(${mailMessage.mailboxId}, ${mailMessage.threadId}) in (${sql.join(
      keys.map((k) => sql`(${k.mailboxId}, ${k.threadId})`),
      sql`, `,
    )})`);
}

/**
 * Checks a sort_mail call of the person's chat and works out what it sorts: the threads a query
 * finds (search page after page, up to SORT_THREADS still to sort) or the message_ids' threads, by
 * the mailbox and folder their messages are in, never from the trash or junk (nor, for a move,
 * from sent mail or drafts), and for a move each mailbox's folder by its name, made for it where
 * `new_folder` asks and the mailbox has none.
 */
export async function prepareMailSort(userId: string, workspaceId: string, args: Record<string, unknown>): Promise<PreparedSort | ToolOutcome> {
  const refused = unknownArguments(CHAT_SORT_TOOL.name, args, argumentNames(CHAT_SORT_TOOL));
  if (refused) return refused;
  const did = SORT_ACTIONS.find((a) => a === args.action);
  if (!did) return { content: `action is one of ${SORT_ACTIONS.join(", ")}.`, isError: true };
  const query = text(args.query, 500);
  const ids = Array.isArray(args.message_ids) ? [...new Set(args.message_ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 100))] : [];
  if (!query === !ids.length) return { content: "Give the threads either as query or as message_ids.", isError: true };
  if (ids.length > SORT_THREADS) return { content: `At most ${SORT_THREADS} message_ids at once.`, isError: true };
  const moves = did === "move" || did === "archive";
  if (did !== "move" && (args.folder !== undefined || args.new_folder !== undefined)) return { content: "folder and new_folder go only with action move.", isError: true };
  const name = oneLine(text(args.folder, FOLDER_NAME_CHARS + 1));
  if (did === "move" && !name) return { content: "A move needs the folder's name.", isError: true };
  if (name.length > FOLDER_NAME_CHARS) return { content: `A folder's name has at most ${FOLDER_NAME_CHARS} characters.`, isError: true };

  const boxes = await db.select().from(mailbox).where(and(eq(mailbox.workspaceId, workspaceId), eq(mailbox.userId, userId)));
  if (!boxes.length) return { content: "The person has no mailbox here.", isError: true };
  const folders = await db
    .select()
    .from(mailFolder)
    .where(
      inArray(
        mailFolder.mailboxId,
        boxes.map((b) => b.id),
      ),
    );
  const folderOf = new Map(folders.map((f) => [f.id, f]));

  // A move's folder in each mailbox the threads are in: one by that name, else made where asked.
  const targets = new Map<string, string | null>();
  let refusal: string | null = null;
  const wanted = name.toLocaleLowerCase();
  const targetIn = (boxId: string): string | null | undefined => {
    if (targets.has(boxId)) return targets.get(boxId);
    const own = folders.filter((f) => f.mailboxId === boxId && movableTo(f) && f.role !== "trash" && f.role !== "junk");
    const found = own.find((f) => f.name.toLocaleLowerCase() === wanted || f.path.toLocaleLowerCase() === wanted);
    const delimiter = folders.find((f) => f.mailboxId === boxId && f.delimiter)?.delimiter ?? "/";
    if (found) targets.set(boxId, found.id);
    else if (args.new_folder !== true) {
      refusal = `There is no folder "${name}" in ${boxes.find((b) => b.id === boxId)?.address ?? "the mailbox"}. Its folders: ${own.map((f) => `"${f.name}"`).join(", ") || "none"}. Nothing was moved; with new_folder true it is made, if that is what the person wants.`;
    } else if (name.includes(delimiter) || name.includes("/") || /[\u0000-\u001f*%]/.test(name)) refusal = `A new folder's name can't hold "${delimiter}", "/", "*" or "%".`;
    else if (folders.filter((f) => f.mailboxId === boxId).length >= MAX_MAIL_FOLDERS) {
      refusal = `The mailbox has ${MAX_MAIL_FOLDERS} folders, the most the Mail tab lists: no new one is made. Move them to one of its folders.`;
    } else targets.set(boxId, null);
    return targets.get(boxId);
  };
  // What of a thread is sorted: its messages in the folders it may take them from, a move's
  // leaving those already in the folder.
  const sortable = (p: Place) => {
    const folder = folderOf.get(p.folderId);
    if (!folder || folder.role === "trash" || folder.role === "junk" || (moves && !movableTo(folder))) return false;
    if (did !== "move") return true;
    const to = targetIn(p.mailboxId);
    return to !== undefined && to !== p.folderId;
  };
  const chosen = new Map<string, Place[]>();
  const subjects = new Map<string, string>();
  // Takes the threads in this order, each with the places it is sorted from; false once full.
  const take = (keys: { mailboxId: string; threadId: string }[], places: Place[]) => {
    for (const key of keys) {
      const own = places.filter((p) => threadKey(p) === threadKey(key) && sortable(p));
      if (refusal) return false;
      if (!own.length || chosen.has(threadKey(key))) continue;
      if (chosen.size >= SORT_THREADS) return false;
      chosen.set(threadKey(key), own);
    }
    return true;
  };
  let more = false;
  try {
    if (query) {
      let cursor: string | null = null;
      for (let page = 0; page < SORT_PAGES; page++) {
        const listed = await listThreads(userId, { mailboxId: ALL_INBOXES, folderId: "", workspaceId, search: query, cursor });
        for (const item of listed.items) subjects.set(threadKey(item), item.subject);
        const full = !take(listed.items, await placesOf(listed.items));
        cursor = listed.items.length ? listed.next : null;
        if (refusal || !cursor) break;
        if (full || chosen.size >= SORT_THREADS) {
          more = true;
          break;
        }
      }
    } else {
      const rows = await db
        .select({ mailboxId: mailMessage.mailboxId, threadId: mailMessage.threadId, subject: mailMessage.subject })
        .from(mailMessage)
        .innerJoin(mailbox, eq(mailbox.id, mailMessage.mailboxId))
        .where(and(inArray(mailMessage.id, ids), eq(mailbox.userId, userId), eq(mailbox.workspaceId, workspaceId)));
      for (const row of rows) subjects.set(threadKey(row), row.subject);
      take(rows, await placesOf(rows));
    }
  } catch (error) {
    if (error instanceof RowMailError || error instanceof AccessError) return { content: "The mail can't be searched now. Leave it as it is.", isError: true };
    throw error;
  }
  if (refusal) return { content: refusal, isError: true };
  if (!chosen.size) {
    return { content: did === "move" ? `No thread to move: none matched, or all are in "${name}" already.` : "No email matched, so nothing is sorted.", isError: true };
  }

  const groups = new Map<string, PreparedSort["groups"][number]>();
  for (const place of [...chosen.values()].flat()) {
    const key = `${place.mailboxId}:${place.folderId}`;
    const group = groups.get(key) ?? { mailboxId: place.mailboxId, folderId: place.folderId, threadIds: [] };
    group.threadIds.push(place.threadId);
    groups.set(key, group);
  }
  const shown = [...chosen.keys()].slice(0, SORT_SUBJECTS).map((key) => oneLine(subjects.get(key) ?? "") || "(no subject)");
  const makesFolder = [...targets.values()].some((id) => id === null);
  return {
    workspaceId,
    did,
    folder: did === "move" ? name : null,
    targets,
    groups: [...groups.values()],
    first: { subject: shown[0] },
    threads: chosen.size,
    more,
    action: { action: "sortMail", target: null, title: did === "move" ? name : null, changes: [], content: null, mailSort: { did, threads: chosen.size, subjects: shown, makesFolder } },
  };
}

/** Sorts the threads the person approved (making the folder of a move first), or says that nothing changed. */
export async function applyMailSort(userId: string, prepared: PreparedSort, decision: "approve" | "always" | "decline"): Promise<ToolOutcome> {
  const { did, folder } = prepared;
  const step = { kind: "mail" as const, action: "sort" as const, subject: prepared.first.subject, did, folder, threads: prepared.threads };
  if (decision === "decline") {
    return { content: "The person declined this: nothing was sorted. Don't try it again; ask them what they want instead.", step: { ...step, url: null, outcome: "declined" } };
  }
  let made = false;
  let place: string | null = null;
  for (const [boxId, existing] of prepared.targets) {
    if (existing) continue;
    try {
      const box = await requireOwnMailbox(userId, boxId);
      const row = await withImap(box, (client) => makeOwnFolder(client, box, folder ?? ""));
      prepared.targets.set(boxId, row.id);
      made = true;
    } catch (error) {
      if (!(error instanceof RowMailError || error instanceof AccessError || error instanceof MailConnectError || isImapRefusal(error))) throw error;
    }
  }
  const sorted = new Set<string>();
  for (const group of prepared.groups) {
    const to = did === "move" ? prepared.targets.get(group.mailboxId) : undefined;
    if (did === "move" && !to) continue;
    try {
      await mailAction(userId, { mailboxId: group.mailboxId, folderId: group.folderId, threadIds: group.threadIds, action: did, ...(to ? { to } : {}) });
      for (const threadId of group.threadIds) sorted.add(threadKey({ mailboxId: group.mailboxId, threadId }));
      place ??= to ? mailPath(prepared.workspaceId, { mailboxId: group.mailboxId, folderId: to }) : did === "archive" ? null : mailPath(prepared.workspaceId, group);
    } catch (error) {
      if (!(error instanceof RowMailError || error instanceof AccessError || error instanceof MailConnectError)) throw error;
    }
  }
  if (!sorted.size) {
    return { content: "The mail server didn't take the change: nothing was sorted. Say so, and that the Mail tab can do it.", isError: true, step: { ...step, url: null, outcome: "failed" } };
  }
  const count = sorted.size;
  const left = prepared.threads - count;
  const done = `${SORT_DONE[did]}${folder ? ` "${folder}"` : ""}`;
  return {
    content: [
      `Done: ${count} ${count === 1 ? "thread" : "threads"} ${done}${made ? " (the folder was made)" : ""}.`,
      left ? `${left} couldn't be sorted: the mail server didn't take them.` : "",
      prepared.more ? `More threads match than one call takes: call ${CHAT_SORT_TOOL.name} again with the same query for the next ones.` : "",
    ]
      .filter(Boolean)
      .join(" "),
    step: { ...step, threads: count, url: place, ...(made ? { made: true as const } : {}) },
  };
}

/** A folder rule add_mail_rule would make: its folder by name, and its id (null: made for it). */
type PreparedRuleItem = { folder: string; folderId: string | null; sender: string | null; subject: string | null; markRead: boolean };

/** The folder rules one add_mail_rule call would make, as the person is asked about them, all at once. */
export type PreparedRule = {
  action: ChatActionView;
  workspaceId: string;
  box: { id: string; address: string };
  rules: PreparedRuleItem[];
};

/** What a rule names, as the model is told and the step says it: from:, subject: or both. */
const ruleWhat = (rule: { sender: string | null; subject: string | null }) =>
  [rule.sender ? `from:${rule.sender}` : "", rule.subject ? `subject:"${rule.subject.replace(/"/g, "'")}"` : ""].filter(Boolean).join(" ");

/** The step's text of several rules: what each holds for, cut where the line would be long anyway. */
const rulesWhat = (rules: readonly PreparedRuleItem[]) => {
  const all = rules.map(ruleWhat).join(", ");
  return all.length > 500 ? `${all.slice(0, 499)}…` : all;
};

const RULE_ARGUMENTS = Object.keys(RULE_ITEM.properties);

/**
 * Checks the rules of an add_mail_rule call against the person's mailbox and its folders (a call
 * of one rule's fields, as the tool once took them, is read as a list of one). A rule repeating an
 * earlier one's sender and words replaces it.
 */
export async function prepareMailRule(userId: string, workspaceId: string, args: Record<string, unknown>): Promise<PreparedRule | ToolOutcome> {
  const single = args.rules === undefined && args.folder !== undefined;
  const refused = unknownArguments(CHAT_RULE_TOOL.name, args, single ? [...RULE_ARGUMENTS, "mailbox"] : argumentNames(CHAT_RULE_TOOL));
  if (refused) return refused;
  const asked = single ? [Object.fromEntries(RULE_ARGUMENTS.map((k) => [k, args[k]]))] : args.rules;
  if (!Array.isArray(asked) || !asked.length) return { content: "rules lists the rules to set, at least one.", isError: true };
  if (asked.length > MAX_RULES_PER_CALL) return { content: `One call sets at most ${MAX_RULES_PER_CALL} rules: set the rest in another call.`, isError: true };

  const boxes = await db.select().from(mailbox).where(and(eq(mailbox.workspaceId, workspaceId), eq(mailbox.userId, userId))).orderBy(desc(mailbox.isDefault), asc(mailbox.createdAt));
  const wantedBox = text(args.mailbox, 320).toLowerCase();
  const box = wantedBox ? boxes.find((b) => b.address.toLowerCase() === wantedBox) : boxes[0];
  if (!box) return { content: wantedBox ? `The person has no mailbox ${wantedBox} here. Their mailboxes: ${boxes.map((b) => b.address).join(", ") || "none"}.` : "The person has no mailbox here.", isError: true };
  const folders = await db.select().from(mailFolder).where(eq(mailFolder.mailboxId, box.id));
  const own = folders.filter((f) => fileableTo(f));
  const delimiter = folders.find((f) => f.delimiter)?.delimiter ?? "/";
  const made = new Set<string>();

  const rules: PreparedRuleItem[] = [];
  for (const [i, item] of asked.entries()) {
    const at = asked.length > 1 ? `rules[${i}]: ` : "";
    if (!item || typeof item !== "object" || Array.isArray(item)) return { content: `${at}a rule is an object with folder and sender, subject or both.`, isError: true };
    const rule = item as Record<string, unknown>;
    const extra = Object.keys(rule).filter((k) => !RULE_ARGUMENTS.includes(k));
    if (extra.length) return { content: `${at}a rule takes only ${RULE_ARGUMENTS.join(", ")}, not ${extra.join(", ")}.`, isError: true };
    const sender = folderRuleSender(rule.sender);
    if (sender === undefined) return { content: `${at}sender is an email address or a domain (not a public mail service's, such as gmail.com).`, isError: true };
    const subject = folderRuleSubject(rule.subject);
    if (subject === undefined) return { content: `${at}subject is at most ${FOLDER_RULE_SUBJECT_CHARS} characters.`, isError: true };
    if (!sender && !subject) return { content: `${at}a rule needs a sender, subject words or both.`, isError: true };
    if (rule.mark_read !== undefined && typeof rule.mark_read !== "boolean") return { content: `${at}mark_read is true or false.`, isError: true };
    const name = oneLine(text(rule.folder, FOLDER_NAME_CHARS + 1));
    if (!name) return { content: `${at}a rule needs the folder's name.`, isError: true };
    if (name.length > FOLDER_NAME_CHARS) return { content: `${at}a folder's name has at most ${FOLDER_NAME_CHARS} characters.`, isError: true };
    const wanted = name.toLocaleLowerCase();
    const found = own.find((f) => f.name.toLocaleLowerCase() === wanted || f.path.toLocaleLowerCase() === wanted);
    if (!found && !made.has(wanted)) {
      if (rule.new_folder !== true) {
        return { content: `${at}there is no folder "${name}" a rule can file in, in ${box.address}. Its folders: ${own.map((f) => `"${f.name}"`).join(", ") || "none"}. Nothing was set; with new_folder true it is made, if that is what the person wants.`, isError: true };
      }
      if (name.includes(delimiter) || name.includes("/") || /[\u0000-\u001f*%]/.test(name)) return { content: `${at}a new folder's name can't hold "${delimiter}", "/", "*" or "%".`, isError: true };
      if (folders.length + made.size >= MAX_MAIL_FOLDERS) return { content: `The mailbox has ${MAX_MAIL_FOLDERS} folders, the most the Mail tab lists: no new one is made.`, isError: true };
      if (folders.some((f) => f.name.toLocaleLowerCase() === wanted)) return { content: `${at}"${name}" is a folder mail can't be filed in (the inbox, sent mail, drafts, the trash or junk). Pick another.`, isError: true };
      made.add(wanted);
    }
    const kept = { folder: found?.name ?? rules.find((r) => !r.folderId && r.folder.toLocaleLowerCase() === wanted)?.folder ?? name, folderId: found?.id ?? null, sender, subject, markRead: rule.mark_read === true };
    const same = rules.findIndex((r) => r.sender === sender && r.subject === subject);
    if (same >= 0) rules.splice(same, 1);
    rules.push(kept);
  }
  return {
    workspaceId,
    box: { id: box.id, address: box.address },
    rules,
    action: {
      action: "mailRule",
      eachTime: true,
      target: null,
      title: rules.length === 1 ? rules[0].folder : null,
      changes: [],
      content: null,
      mailRule: { mailbox: box.address, rules: rules.map((r) => ({ sender: r.sender, subject: r.subject, folder: r.folder, markRead: r.markRead, makesFolder: !r.folderId })) },
    },
  };
}

/** Makes the rules the person approved (and the folders made for them first), or says that nothing was set; a rule the server or the limit refuses leaves the others set. */
export async function applyMailRule(userId: string, prepared: PreparedRule, decision: "approve" | "always" | "decline"): Promise<ToolOutcome> {
  const { rules } = prepared;
  const several = rules.length > 1;
  const stepOf = (list: readonly PreparedRuleItem[], url: string | null, outcome?: "failed" | "declined") => ({
    kind: "mail" as const,
    action: "rule" as const,
    what: several ? rulesWhat(list) : ruleWhat(list[0]),
    folder: list[0].folder,
    url,
    ...(several ? { count: list.length } : {}),
    ...(outcome ? { outcome } : {}),
  });
  if (decision === "decline") {
    return { content: `The person declined ${several ? "these rules" : "this rule"}: nothing was set. Don't try again; ask them what they want instead.`, step: stepOf(rules, null, "declined") };
  }
  const refused = (error: unknown) => error instanceof RowMailError || error instanceof AccessError || error instanceof MailConnectError || isImapRefusal(error);
  const madeIds = new Map<string, string | null>();
  const set: (PreparedRuleItem & { folderId: string; had: string | null })[] = [];
  const failed: PreparedRuleItem[] = [];
  for (const rule of rules) {
    let folderId = rule.folderId;
    if (!folderId) {
      const key = rule.folder.toLocaleLowerCase();
      if (!madeIds.has(key)) {
        try {
          const box = await requireOwnMailbox(userId, prepared.box.id);
          madeIds.set(key, (await withImap(box, (client) => makeOwnFolder(client, box, rule.folder))).id);
        } catch (error) {
          if (!refused(error)) throw error;
          madeIds.set(key, null);
        }
      }
      folderId = madeIds.get(key) ?? null;
    }
    if (!folderId) {
      failed.push(rule);
      continue;
    }
    try {
      await setFolderRule(userId, { mailboxId: prepared.box.id, folderId, sender: rule.sender, subject: rule.subject, markRead: rule.markRead });
      set.push({ ...rule, folderId, had: rule.folderId });
    } catch (error) {
      if (!refused(error)) throw error;
      failed.push(rule);
    }
  }
  if (!set.length) {
    return { content: `${several ? "No rule" : "The rule"} could be set: the mail server didn't make the folder, or the mailbox keeps too many rules. Say so.`, isError: true, step: stepOf(rules, null, "failed") };
  }
  // Several folders: the step opens the first one's.
  const url = mailPath(prepared.workspaceId, { mailboxId: prepared.box.id, folderId: set[0].folderId });
  const told = set.map((r) => `${ruleWhat(r)} → "${r.folder}"${r.markRead ? " (marked read)" : ""}`);
  const madeNames = [...new Set(set.filter((r) => !r.had).map((r) => r.folder))];
  return {
    content: [
      `Done: mail coming to ${prepared.box.address} now goes to its folder as it arrives: ${told.join("; ")}.`,
      madeNames.length ? `Folders made: ${madeNames.map((n) => `"${n}"`).join(", ")}.` : "",
      failed.length ? `Not set (the mail server didn't make the folder, or the mailbox keeps too many rules): ${failed.map(ruleWhat).join("; ")}. Say so.` : "",
      "Mail already there wasn't moved. The person removes a rule in their account's Mail settings.",
    ]
      .filter(Boolean)
      .join(" "),
    step: stepOf(set, url),
  };
}

/** The mail server refused an IMAP command (a CREATE it won't take): imapflow's error carries the tagged answer's status. */
const isImapRefusal = (error: unknown) => error instanceof Error && ((error as { responseStatus?: string }).responseStatus === "NO" || (error as { responseStatus?: string }).responseStatus === "BAD");
