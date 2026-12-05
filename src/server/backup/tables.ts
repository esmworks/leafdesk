/**
 * Which tables a workspace backup holds (server/backup), which rows of each, and in what order a
 * restore inserts them. Columns, keys and foreign keys come from the Drizzle schema, so a new column
 * is backed up without a change here; a new table must be put in BACKED_UP or LEFT_OUT (a test
 * checks that each one is).
 */
import { getTableColumns, getTableName, is, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import type { ColumnKind } from "@/lib/backup";

type Scope = (workspaceId: string) => SQL;

const own: Scope = (ws) => sql`workspace_id = ${ws}`;
const pages = (ws: string) => sql`(select id from page where workspace_id = ${ws})`;
const ofPages =
  (column: string): Scope =>
  (ws) =>
    sql`${sql.identifier(column)} in ${pages(ws)}`;
const ofTeamspaces: Scope = (ws) => sql`teamspace_id in (select id from teamspace where workspace_id = ${ws})`;
const ofAgents: Scope = (ws) => sql`agent_id in (select id from workspace_agent where workspace_id = ${ws})`;
const ofConnections: Scope = (ws) => sql`connection_id in (select id from connection where workspace_id = ${ws})`;
/**
 * Agents' notes: what the AI remembers about a person is theirs alone, like their chats. Only those
 * kept: a proposal waits on the run that made it, which isn't backed up, and without it would read
 * as anyone's to see (agents/memory.ts readable).
 */
const agentsNotes: Scope = (ws) => sql`workspace_id = ${ws} and status = 'kept' and user_id in (select user_id from workspace_agent where workspace_id = ${ws})`;
/**
 * Team messages' channels, but direct conversations, which are private to their people like AI
 * chats (server/messages/).
 */
const channels = (ws: string) => sql`(select id from channel where workspace_id = ${ws} and kind <> 'direct')`;
const ofChannels: Scope = (ws) => sql`channel_id in ${channels(ws)}`;
const ofChannelMessages: Scope = (ws) => sql`message_id in (select id from channel_message where channel_id in ${channels(ws)})`;
/** The workspace's files but those of people's conversations and direct messages, which are private to them like the conversations. */
const files = (ws: string) => sql`(select id from file where workspace_id = ${ws} and id not in (select file_id from conversation_file)
  and id not in (select file_id from message_file where channel_id not in ${channels(ws)}))`;
const ofFiles: Scope = (ws) => sql`file_id in ${files(ws)}`;

/** The tables a backup holds, by SQL name, with the rows of the workspace in each. */
export const BACKED_UP: Record<string, Scope> = {
  workspace: (ws) => sql`id = ${ws}`,
  workspace_member: own,
  teamspace: own,
  teamspace_member: ofTeamspaces,
  teamspace_watch: ofTeamspaces,
  member_group: own,
  member_group_member: own,
  teamspace_group: own,
  page: own,
  database_property: ofPages("database_id"),
  database_view: ofPages("database_id"),
  page_snapshot: ofPages("page_id"),
  row_activity: own,
  database_change: own,
  property_comment: own,
  page_permission: own,
  database_row_access: own,
  page_group_permission: ofPages("page_id"),
  property_permission: own,
  page_favorite: ofPages("page_id"),
  page_reaction: ofPages("page_id"),
  meeting_note: ofPages("page_id"),
  // Derived from page bodies like meeting_note; a backup made before it holds none, and a restore
  // of one queues its pages for the backfill instead (page_task_backfill, server/page-tasks.ts).
  page_task: ofPages("page_id"),
  page_watch: ofPages("page_id"),
  page_verification: ofPages("page_id"),
  // Quizzes with what people answered and who was asked: the page's training record.
  quiz: own,
  quiz_attempt: (ws) => sql`quiz_id in (select id from quiz where workspace_id = ${ws})`,
  quiz_assignment: (ws) => sql`quiz_id in (select id from quiz where workspace_id = ${ws})`,
  // After page_snapshot: a round points at the version it sent.
  page_approval: ofPages("page_id"),
  page_approval_decision: (ws) => sql`approval_id in (select id from page_approval where page_id in ${pages(ws)})`,
  thread_mute: ofPages("page_id"),
  thread_state: ofPages("page_id"),
  row_follower: ofPages("row_id"),
  row_reminder: ofPages("row_id"),
  row_repeat: ofPages("row_id"),
  // People's planned time for their tasks: theirs alone, like task_list and daily_note, kept with the workspace.
  work_block: own,
  page_publication: ofPages("page_id"),
  form_publication: (ws) => sql`view_id in (select id from database_view where database_id in ${pages(ws)})`,
  form_submission: ofPages("row_id"),
  workspace_site: own,
  file: (ws) => sql`id in ${files(ws)}`,
  file_reference: ofFiles,
  file_text: ofFiles,
  page_link: ofPages("source_id"),
  synced_block_reference: ofPages("page_id"),
  page_mention: ofPages("page_id"),
  page_reminder: ofPages("page_id"),
  ai_property_state: ofPages("row_id"),
  page_chunk: own,
  page_index_state: own,
  ai_usage: own,
  ai_memory: agentsNotes,
  shared_memory: own,
  workspace_agent: own,
  agent_usage: ofAgents,
  agent_database_share: ofAgents,
  agent_skill: ofAgents,
  agent_version: ofAgents,
  agent_helper: ofAgents,
  agent_draft: ofAgents,
  agent_eval_case: ofAgents,
  agent_share: own,
  agent_creator: own,
  database_automation: own,
  page_webhook: own,
  automation_fire: (ws) => sql`automation_id in (select id from database_automation where workspace_id = ${ws})`,
  automation_threshold: (ws) => sql`automation_id in (select id from database_automation where workspace_id = ${ws})`,
  automation_version: (ws) => sql`automation_id in (select id from database_automation where workspace_id = ${ws})`,
  schedule: own,
  database_sync: own,
  github_sync: own,
  connection: own,
  agent_grant: ofConnections,
  agent_tool_rule: ofConnections,
  connection_trigger: ofConnections,
  journal: own,
  daily_note: own,
  task_list: own,
  meeting_page: own,
  mail_database: own,
  row_email: own,
  row_email_attachment: (ws) => sql`row_email_id in (select id from row_email where workspace_id = ${ws})`,
  email_sequence: own,
  // The workspace's own snippets; people's personal ones have no workspace and stay out.
  snippet: own,
  pdf_letterhead: own,
  // Legal holds come back with the workspace: a restore mustn't be a way out of one.
  legal_hold: own,
  legal_hold_person: (ws) => sql`hold_id in (select id from legal_hold where workspace_id = ${ws})`,
  message_clock: own,
  channel: (ws) => sql`id in ${channels(ws)}`,
  channel_section: own,
  channel_member: ofChannels,
  channel_message: ofChannels,
  message_mention: ofChannelMessages,
  message_version: ofChannelMessages,
  message_reaction: ofChannelMessages,
  message_poll: ofChannelMessages,
  message_poll_vote: ofChannelMessages,
  message_thread: ofChannels,
  message_file: ofChannels,
};

/** Tables older backups held and later ones leave out: a restore passes over them. */
export const NO_LONGER_BACKED_UP = new Set(["ai_conversation"]);

/** The table of a workspace's members and their roles. */
export const WORKSPACE_MEMBERS = "workspace_member";
/**
 * Tables that make someone a member of something, or name them on an agent's sharing list or among
 * those who may create agents (a restore leaves out who has no account).
 */
export const MEMBERSHIP_TABLES = [WORKSPACE_MEMBERS, "teamspace_member", "member_group_member", "agent_share", "agent_creator"];

/** The tables a backup leaves out, and why. */
export const LEFT_OUT: Record<string, string> = {
  user: "accounts belong to the server; the people a backup names are in its manifest",
  session: "signed-in sessions",
  account: "passwords and provider accounts",
  verification: "sign-in and email verification codes",
  two_factor: "two-step verification secrets",
  passkey: "passkeys",
  jwks: "the server's signing keys",
  oauth_client: "apps registered on the server",
  oauth_resource: "the server's OAuth setup",
  oauth_client_resource: "the server's OAuth setup",
  oauth_refresh_token: "app tokens",
  oauth_access_token: "app tokens",
  oauth_consent: "people's consent to apps on the server",
  oauth_client_assertion: "the server's OAuth setup",
  sso_provider: "single sign-on secrets, set up again on the new server",
  workspace_sso: "single sign-on, set up again on the new server",
  scim_token: "SCIM tokens",
  scim_identity: "the identity provider provisions people again",
  scim_group: "the identity provider provisions groups again",
  api_token: "API tokens",
  api_idempotency_key: "answers kept for API retries, which belong to the old server's tokens",
  calendar_feed: "calendar feed links (secret tokens)",
  booking_link: "booking links (public secret tokens): set up again after a restore",
  external_agent_binding: "which app or token an outside agent is reached through (tokens and connected apps aren't backed up): bind it again after a restore",
  external_agent_mention: "comments waiting for an outside agent: transient work",
  phone_sign_in: "QR codes signing phones in, valid for two minutes",
  channel_link: "Chat-app accounts (Telegram, Slack) linked to people, linked again on the new server",
  channel_link_code: "Chat-app link codes in progress",
  connected_app_use: "when apps reached the workspace on the old server",
  connected_app_tools: "which tools people's apps list, which belong to the old server's apps",
  connected_app_cut_off: "people's apps and tokens cut off from the workspace, which belong to the old server's tokens",
  push_subscription: "browsers subscribed to push on the old server",
  user_preference: "people's own settings on the old server",
  account_memory: "people's own notes for the AI in all their workspaces, which go with their accounts",
  memory_embedding: "embeddings of the notes for the AI, made again from the notes when a search needs them",
  memory_summary: "the summary of a person's own notes for the AI, private to them like the notes it sums up",
  workspace_invitation: "pending invitations (their links)",
  workspace_join_request: "pending requests to join",
  page_invitation: "pending page invitations (their links)",
  access_request: "pending access requests",
  agent_limit_request: "requests for a higher agent limit, answered on the old server or asked again",
  notification: "inboxes",
  audit_event: "the old server's audit log; a backup file can be edited, so it would prove nothing",
  audit_stream: "where audit events are streamed, with its sealed signing secret: set up again on the new server",
  audit_stream_outbox: "audit events waiting to be streamed, like the audit log itself",
  sensitive_finding: "what the sensitive content scan found; it reads the restored pages again",
  sensitive_scan: "which pages the sensitive content scan has read; it reads the restored pages again",
  page_task_backfill: "pages waiting for the old server to index their to-dos; a restore queues its own",
  web_link_check: "which web links in pages work; Settings > Health checks the restored pages again",
  page_report: "visitors' reports about published pages; the restored pages are not published",
  page_tag: "the #tags in pages' text, read from the restored pages again (server/page-tags.ts)",
  page_tag_queue: "pages waiting for their #tags to be read; a restore queues its own pages",
  agent_run: "agent runs, kept a few weeks only",
  agent_run_feedback: "what people thought of agent runs, which go with the runs",
  agent_eval_run: "results of agents' tests, run again on the new server",
  agent_chain_run: "chains of agents' runs, whose step runs aren't backed up either",
  message_draft: "what people were writing in channels and hadn't sent",
  saved_message: "people's own messages saved for later and their reminders",
  scheduled_message: "messages waiting to be sent later; a restore mustn't send them again",
  channel_webhook: "secret addresses tools post to; a restored workspace makes new ones",
  message_status: "people's statuses and quiet hours in team messages",
  agent_daily_change: "agents' changes counted against their daily limits, kept a few days only",
  pending_change: "changes agents proposed for review, kept a few weeks only; the runs that proposed them aren't backed up",
  automation_run: "automation runs; pending ones would run again",
  connection_event: "events received from connected services",
  github_delivery: "deliveries GitHub sent, kept to show how they went",
  sheets_write: "changes waiting to be written to a Google spreadsheet; a restored database reads its sheet again",
  connection_oauth: "connection sign-ins in progress",
  storage_deletion: "the old server's queue of files to delete",
  assignment_email: "emails waiting to go out",
  row_update_pending: "emails waiting to go out",
  page_update_pending: "emails waiting to go out",
  page_update_email: "emails waiting to go out",
  page_webhook_pending: "page edits waiting to go to webhooks",
  page_webhook_delivery: "the old server's webhook deliveries; pending ones would be sent again",
  mailbox: "members' mailboxes and their passwords, connected again on the new server",
  sequence_enrollment: "follow-ups under way, which would send from mailboxes the new server hasn't connected",
  sequence_send: "the steps follow-ups sent, kept with their enrollments",
  workspace_storage: "the workspace's place in its owners' own file storage, connected again on the new server",
  storage_account: "people's own file storage and its keys, connected again on the new server",
  storage_oauth: "storage sign-ins in progress",
  mailbox_oauth: "mailbox sign-ins with Google in progress",
  agent_mailbox: "mailboxes members opened to agents, which go with the mailboxes left out",
  mail_folder: "the Mail tab's folders of members' mailboxes, read again once a mailbox is connected on the new server",
  mail_message: "the headers of members' own mail and AI summaries of their threads, kept for the Mail tab and read again from the mail server",
  mail_image_sender: "senders whose images a member's mailbox always shows, which goes with the mailboxes left out",
  mail_sender_rule: "where a member's inbox puts each sender's mail, a person's own rules that go with the mailboxes left out",
  mail_folder_rule: "the folders a member's mailbox files mail in as it comes, which go with the mailboxes left out",
  mail_send: "when a member's mailbox last sent mail from the Mail tab, an hour's count that goes with the mailboxes left out",
  mail_snooze: "conversations a member snoozed in the Mail tab, which go with the mailboxes left out",
  mail_sender_logo: "logos of the domains mail came from, fetched again from those domains",
  storage_move: "moves of files between storages on the old server",
  conversation: "people's AI chats and chats with agents, which only each of them may read (agents' answers are agent runs, not backed up either)",
  conversation_file: "files of people's conversations, attached to questions or by agents to answers, private to those people like the conversations (their files are left out too)",
  ai_saved_prompt: "the prompts each person saved for the AI assistant, theirs alone like their chats",
  ai_account: "people's own AI provider keys; the workspace uses the new server's AI until an owner attaches one again",
  ai_usage_person: "AI usage by person, which names people of the old server; the workspace's own totals (ai_usage) are backed up",
  page_view: "who opened which page when, for analytics only: not content, and it names people of the old server",
  unique_value: "the values of properties kept unique, which Postgres counts again as the restored rows and properties go in",
};

export type BackupColumn = {
  /** The SQL name, as backups key their rows. */
  name: string;
  /** The Drizzle property name, for inserts. */
  key: string;
  kind: ColumnKind;
  notNull: boolean;
  hasDefault: boolean;
};

export type BackupForeignKey = { columns: string[]; table: string; foreignColumns: string[] };

export type BackupTable = {
  name: string;
  table: PgTable;
  scope: Scope;
  /** Without generated columns (search vectors), which Postgres fills in. */
  columns: BackupColumn[];
  primaryKey: string[];
  foreignKeys: BackupForeignKey[];
};

/** Every table of the schema, by SQL name. */
export function schemaTables(): Map<string, PgTable> {
  const tables = new Map<string, PgTable>();
  for (const value of Object.values(schema)) if (is(value, PgTable)) tables.set(getTableName(value), value);
  return tables;
}

function describe(name: string, table: PgTable, scope: Scope): BackupTable {
  const config = getTableConfig(table);
  const columns = Object.entries(getTableColumns(table))
    .filter(([, column]) => !column.generated)
    .map(([key, column]) => ({
      name: column.name,
      key,
      kind: (column.columnType === "PgTimestamp" ? "timestamp" : column.getSQLType() === "bytea" ? "bytes" : "other") as ColumnKind,
      notNull: column.notNull,
      hasDefault: column.hasDefault,
    }));
  const primaryKey = [
    ...Object.values(getTableColumns(table))
      .filter((column) => column.primary)
      .map((column) => column.name),
    ...config.primaryKeys.flatMap((key) => key.columns.map((column) => column.name)),
  ];
  const foreignKeys = config.foreignKeys.map((key) => {
    const reference = key.reference();
    return {
      columns: reference.columns.map((column) => column.name),
      table: getTableName(reference.foreignTable),
      foreignColumns: reference.foreignColumns.map((column) => column.name),
    };
  });
  return { name, table, scope, columns, primaryKey, foreignKeys };
}

let cached: BackupTable[] | null = null;

/**
 * The backed-up tables in the order a restore inserts them: each after the tables its foreign keys
 * point at (a table's keys to itself, like a page's parent, are ordered row by row instead).
 */
export function backupTables(): BackupTable[] {
  if (cached) return cached;
  const all = schemaTables();
  const described = new Map(Object.entries(BACKED_UP).map(([name, scope]) => [name, describe(name, all.get(name)!, scope)]));
  const order: BackupTable[] = [];
  const placed = new Set<string>();
  while (order.length < described.size) {
    const ready = [...described.values()]
      .filter((t) => !placed.has(t.name))
      .filter((t) => t.foreignKeys.every((key) => key.table === t.name || placed.has(key.table) || !described.has(key.table)))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!ready.length) throw new Error("backup tables refer to each other in a circle");
    for (const t of ready) {
      order.push(t);
      placed.add(t.name);
    }
  }
  cached = order;
  return order;
}
