import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { ApprovalDecision, ApprovalRule, ApprovalStatus } from "@/lib/page-approvals";
import type { Attendee } from "@/lib/meetings";
import type { SiteHeaderLink, SiteTheme } from "@/lib/site";
import type { WebLinkStatus } from "@/lib/web-links";
import { databaseView, page, pageSnapshot, workspace } from "./app";
import { user } from "./auth";

/**
 * A meeting block of a page (lib/meetings), for the Meetings page: derived from the page's body on
 * every save (server/meetings.ts syncMeetingNotes), so the block stays the source of truth. Who may
 * see one, and whether its page is in the trash, is worked out from its page when it is listed.
 */
export const meetingNote = pgTable(
  "meeting_note",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    meetingId: text("meeting_id").notNull(),
    title: text("title").notNull().default(""),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    seconds: integer("seconds").notNull().default(0),
    attendees: jsonb("attendees").$type<Attendee[]>().notNull().default([]),
    status: text("status").notNull().default(""),
    /** The summary's first point. */
    preview: text("preview").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.meetingId] })],
);

/**
 * An unticked to-do of a page body that mentions a person (lib/page-tasks), for their My tasks and
 * home page: one row per to-do block and person, derived from the body on every save
 * (server/page-tasks.ts syncPageTasks), so the block stays the source of truth. `updatedAt` is
 * when its text or date last changed. Who may see one, and whether its page is in the trash, is
 * worked out from its page when it is listed.
 */
export const pageTask = pgTable(
  "page_task",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The to-do's text without its mentions, short (PAGE_TASK_TEXT_MAX). */
    text: text("text").notNull().default(""),
    /** The first date mentioned in it, as the mention stores it (a day or a time), or null. */
    date: text("date"),
    /**
     * That date mention's reminder, or null. One on the mention's own day (in the viewer's zone)
     * is the to-do's time: the Calendar shows it then (server/calendar.ts).
     */
    remindAt: timestamp("remind_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.blockId, t.userId] }), index("page_task_user_idx").on(t.userId, t.updatedAt)],
);

/**
 * Time a person blocked out on their Calendar for one of their tasks (server/work-blocks.ts): a
 * row (`blockId` null) or a to-do of a page (its block id, as in `page_task`). Their own plan:
 * nobody else reads it. A task may have several; the task's own date stays as it is. `title` is the
 * task's title when it was planned, shown once a ticked to-do has left `page_task`. Whether its page
 * is in the trash or still theirs to open is worked out from the page when it is listed.
 */
export const workBlock = pgTable(
  "work_block",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    blockId: text("block_id"),
    title: text("title").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /**
     * When the person's devices are told the block starts (server/work-block-notices.ts): its start
     * when planned or moved, ten minutes on when they put it off, null once told (or never, for a
     * block planned to start already).
     */
    noticeAt: timestamp("notice_at", { withTimezone: true }),
    /**
     * The calendar event the person added the block to (server/work-blocks.ts
     * `addWorkBlockToCalendar`): a row of a Google Calendar synced both ways, moved with the block.
     */
    eventRowId: text("event_row_id").references(() => page.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("work_block_user_idx").on(t.userId, t.startsAt),
    index("work_block_notice_idx").on(t.noticeAt).where(sql`${t.noticeAt} is not null`),
    index("work_block_page_idx").on(t.pageId),
    check("work_block_length_check", sql`${t.endsAt} >= ${t.startsAt} + interval '15 minutes' and ${t.endsAt} <= ${t.startsAt} + interval '12 hours'`),
  ],
);

/**
 * A booking link (server/booking.ts): a person's public page `/b/<token>` where visitors pick a
 * free time (lib/booking.ts, worked out from the person's calendar) and book it as a row of
 * `databaseId`, a Google Calendar synced both ways in the workspace. Kept per person; the link
 * stops working when it is turned off, deleted, or its owner leaves the workspace or loses the
 * database. `weekdays` are 0 (Sunday) to 6; the hours are minutes past midnight in `timeZone`.
 */
export const bookingLink = pgTable(
  "booking_link",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    token: text("token").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    databaseId: text("database_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    description: text("description").notNull().default(""),
    durationMinutes: integer("duration_minutes").notNull(),
    weekdays: jsonb("weekdays").$type<number[]>().notNull(),
    startMinute: integer("start_minute").notNull(),
    endMinute: integer("end_minute").notNull(),
    bufferMinutes: integer("buffer_minutes").notNull().default(0),
    daysAhead: integer("days_ahead").notNull(),
    minNoticeMinutes: integer("min_notice_minutes").notNull().default(0),
    timeZone: text("time_zone").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("booking_link_token_idx").on(t.token),
    index("booking_link_user_idx").on(t.userId, t.workspaceId),
    index("booking_link_database_idx").on(t.databaseId),
    check("booking_link_hours_check", sql`${t.startMinute} >= 0 and ${t.endMinute} <= 1440 and ${t.endMinute} - ${t.startMinute} >= ${t.durationMinutes}`),
    check("booking_link_ranges_check", sql`${t.durationMinutes} between 5 and 480 and ${t.bufferMinutes} between 0 and 120 and ${t.daysAhead} between 1 and 60 and ${t.minNoticeMinutes} >= 0`),
  ],
);

/**
 * Pages whose to-dos are still to be indexed (server/page-tasks.ts backfillPageTasks): the pages
 * written before the index, and those of a workspace restored from a backup made before it. Each
 * is read once, then taken off.
 */
export const pageTaskBackfill = pgTable("page_task_backfill", {
  pageId: text("page_id")
    .primaryKey()
    .references(() => page.id, { onDelete: "cascade" }),
});

/**
 * A `#tag` written in a page's text (lib/tags), for search: derived from the body on every save
 * (server/page-tags.ts syncPageTags). `key` is the tag folded for comparing, `label` its first
 * spelling on the page, `count` how often it appears there. Who may see one is its page's matter.
 */
export const pageTag = pgTable(
  "page_tag",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    count: integer("count").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.key] }), index("page_tag_key_idx").on(t.key.op("text_pattern_ops"))],
);

/**
 * Pages whose tags are still to be read from their body (server/page-tags.ts): those written before
 * tags were indexed (filled by the migration) and those of a restored workspace. Each is read once.
 */
export const pageTagQueue = pgTable("page_tag_queue", {
  pageId: text("page_id")
    .primaryKey()
    .references(() => page.id, { onDelete: "cascade" }),
});

/**
 * Someone opened a page, database or row in the app (server/page-views.ts): one row per page,
 * person and UTC day, with how many times (a reopening within VIEW_REPEAT_MS doesn't count again)
 * and when last. For analytics only, never content; kept a year (PAGE_VIEW_RETENTION_DAYS).
 */
export const pageView = pgTable(
  "page_view",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull().default(1),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId, t.day] }), index("page_view_user_idx").on(t.userId), index("page_view_day_idx").on(t.day)],
);

/** Pages a user starred; listed under Favorites in their sidebar. Private to that user. */
export const pageFavorite = pgTable(
  "page_favorite",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.pageId] }), index("page_favorite_page_idx").on(t.pageId)],
);

/**
 * A page someone with full access marked as verified (server/verification.ts): checked and right,
 * until `expiresAt` (null: with no end). Editing the page leaves it; verifying again replaces it.
 * Once `expiresAt` passes the page shows "Verification expired" and counts as unverified. The
 * reminder sweep sets `remindedAt` when it told the verifier the end is near and `expiredAt` when
 * it told them it came, so each goes out once.
 */
export const pageVerification = pgTable(
  "page_verification",
  {
    pageId: text("page_id")
      .primaryKey()
      .references(() => page.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    verifiedBy: text("verified_by").references(() => user.id, { onDelete: "set null" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
  },
  (t) => [
    index("page_verification_workspace_idx").on(t.workspaceId),
    index("page_verification_expires_idx").on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
  ],
);

/**
 * Requests to approve a page (server/page-approvals.ts, rules in lib/page-approvals): one row per
 * round. Sending one saves the page as a named version (`snapshot_id`), which the approvers
 * approve; page history retention keeps every version a round points at. One open round per page
 * at a time: a new one withdraws it. Deleting the page deletes its rounds.
 */
export const pageApproval = pgTable(
  "page_approval",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    snapshotId: text("snapshot_id").references(() => pageSnapshot.id, { onDelete: "set null" }),
    requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
    rule: text("rule").$type<ApprovalRule>().notNull(),
    note: text("note"),
    dueDate: date("due_date", { mode: "string" }),
    status: text("status").$type<ApprovalStatus>().notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    index("page_approval_page_idx").on(t.pageId, t.createdAt),
    index("page_approval_snapshot_idx").on(t.snapshotId),
    uniqueIndex("page_approval_open_idx").on(t.pageId).where(sql`${t.status} = 'open'`),
  ],
);

/** Each approver of a round and what they decided (null while they haven't). */
export const pageApprovalDecision = pgTable(
  "page_approval_decision",
  {
    approvalId: text("approval_id")
      .notNull()
      .references(() => pageApproval.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    decision: text("decision").$type<ApprovalDecision>(),
    comment: text("comment"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.approvalId, t.userId] }), index("page_approval_decision_user_idx").on(t.userId)],
);

/**
 * Emoji reactions to a page itself, as a feed view shows them under each database row (see
 * server/reactions.ts): one row per person and emoji. Reactions to comments live with the comments,
 * in the page's document.
 */
export const pageReaction = pgTable(
  "page_reaction",
  {
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId, t.emoji] }), index("page_reaction_user_idx").on(t.userId)],
);

/**
 * A page published to the web: anyone with the link can read it without signing in. The token is
 * the only way in, so unpublishing (deleting the row) or publishing again with a new token cuts off
 * old links.
 */
export const pagePublication = pgTable("page_publication", {
  pageId: text("page_id")
    .primaryKey()
    .references(() => page.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  publishedBy: text("published_by").references(() => user.id, { onDelete: "set null" }),
  /** Search engines may index the page and its subpages; off unless the publisher allows it. */
  indexable: boolean("indexable").notNull().default(false),
  /**
   * Listed in the workspace's site (`workspace_site`): its navigation shows the page and its
   * subpages, and site addresses serve them. Off by default, so a page shared by link only is
   * never listed without someone choosing to.
   */
  inSite: boolean("in_site").notNull().default(false),
  /** Signed-in visitors may copy the page (as published) into a workspace of theirs. Off by default. */
  allowDuplicate: boolean("allow_duplicate").notNull().default(false),
  /** What search results and link previews say about the page; empty: the site's default. */
  description: text("description").notNull().default(""),
  /**
   * Databases outside the page that its body shows (dashboard widgets, linked views) and the
   * publisher chose to show there anyway. Only through those blocks: they get no address of their
   * own, and every request checks again that the publisher can still see them (see publication.ts
   * outsideShown). Ids the body no longer shows are ignored.
   */
  outsideDatabaseIds: text("outside_database_ids").array().notNull().default([]),
  /**
   * When the link stops working; null: it doesn't. Checked whenever the publication is read
   * (publication.ts `livePublication`): once past, it is served nowhere (its link, the site, its
   * files) as if it were unpublished, but the row stays so the publisher can extend or clear it.
   */
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A workspace's public site (see server/site.ts): a readable address (`/s/<slug>`) that opens the
 * home page, with navigation between the workspace's published pages listed in it (`inSite`).
 * Owners set it up; without a row the workspace has no site, and its pages only have their links.
 */
export const workspaceSite = pgTable("workspace_site", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => workspace.id, { onDelete: "cascade" }),
  /** Lowercase letters, digits and hyphens (see lib/site.ts); unique across the server. */
  slug: text("slug").notNull().unique(),
  /** Shown at the top of every page of the site. */
  title: text("title").notNull().default(""),
  /** A published page of the workspace; while it isn't served, the site opens its first listed page. */
  homePageId: text("home_page_id").references(() => page.id, { onDelete: "set null" }),
  /**
   * A host name of the site's own (`docs.example.com`, lowercase; see lib/site.ts): requests for it
   * are served the site at its root and nothing else (server/site-hosts.ts). Unique across the
   * server. DNS and certificates are the operator's.
   */
  domain: text("domain").unique(),
  /** Light, dark, or the visitor's system setting, for every page of the site. */
  theme: text("theme").$type<SiteTheme>().notNull().default("system"),
  /** Search description of the pages without one of their own. */
  description: text("description").notNull().default(""),
  /** Links in the site's header, to pages it serves or web addresses (lib/site.ts). */
  headerLinks: jsonb("header_links").$type<SiteHeaderLink[]>().notNull().default([]),
  /** A Google Analytics 4 measurement ID (`G-…`): the site's pages then load Google's tag. */
  analyticsId: text("analytics_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * A form view open to people outside the workspace (`/f/<token>`): anyone with the link can add a
 * row through it, signed in or, with `anonymous`, without an account. Like a published page, the
 * token is the only way in, and the form stops taking answers once the person who opened it loses
 * edit access to the database. Copies of the database never carry the row along.
 */
export const formPublication = pgTable("form_publication", {
  viewId: text("view_id")
    .primaryKey()
    .references(() => databaseView.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  /** Answers without signing in, and without recording who answered even when signed in. */
  anonymous: boolean("anonymous").notNull().default(false),
  publishedBy: text("published_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A row someone signed in added through a form, in the app or by its public link: what lets them
 * see their own answers later (server/forms ownSubmissions) without any access to the database.
 * Anonymous answers have none. Goes with the row when it is deleted for good, and with the view.
 */
export const formSubmission = pgTable(
  "form_submission",
  {
    rowId: text("row_id")
      .primaryKey()
      .references(() => page.id, { onDelete: "cascade" }),
    viewId: text("view_id")
      .notNull()
      .references(() => databaseView.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("form_submission_view_user_idx").on(t.viewId, t.userId, t.createdAt.desc())],
);

/**
 * Web addresses in a workspace's pages and URL properties and whether they still answer (see
 * server/web-links.ts): the workspace check asks about the addresses of the pages it looks at, and a
 * background job fetches the ones not checked lately. A cache: which page holds an address is read
 * from the pages each time, and an address no check asked about for a while is forgotten.
 */
export const webLinkCheck = pgTable(
  "web_link_check",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /** pending (not fetched yet), ok, broken, unreachable or skipped (an address the server doesn't fetch). */
    status: text("status").$type<WebLinkStatus>().notNull().default("pending"),
    /** The HTTP status of the last answer, when there was one. */
    httpStatus: integer("http_status"),
    /** Why it is broken or unreachable (lib/web-links WebLinkReason). */
    reason: text("reason"),
    /** Checks in a row that found it broken or unreachable. */
    failures: integer("failures").notNull().default(0),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** The last time a workspace check asked about it. */
    wantedAt: timestamp("wanted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.url] }), index("web_link_check_due_idx").on(t.checkedAt)],
);
