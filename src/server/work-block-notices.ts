/**
 * Telling a person's devices that time they planned for a task starts (table `work_block`'s
 * `notice_at`, rules pure in lib/work-blocks.ts): every minute the due blocks are claimed in one
 * update, so a notice goes once however many processes sweep, and each is pushed (server/push.ts)
 * only while the person may still open the task and it is still open. The notification opens the
 * task; its Later button (`/api/work-blocks/<id>/later`) puts the notice off ten minutes. Blocks
 * whose notice is overdue by more than WORK_BLOCK_NOTICE_LATE_MS (a server stopped meanwhile) are
 * let go without one. No push service, no notices.
 */
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { page, pageTask, workBlock } from "@/db/schema";
import { blockPath } from "@/lib/mentions";
import type { PushPayload, PushTranslator } from "@/lib/push";
import { laterNoticeAt, WORK_BLOCK_LATER_MINUTES, WORK_BLOCK_NOTICE_LATE_MS } from "@/lib/work-blocks";
import { hasLevel, levelFromRank } from "@/server/access";
import { pushToPerson } from "@/server/push";
import { startSweep } from "@/server/sweep";

const EVERY_MS = 60_000;
/** The most notices one round sends; the rest go the next minute. */
const PER_ROUND = 200;

/** A block whose start was announced: what the push message says. */
export type BlockNotice = { id: string; userId: string; workspaceId: string; title: string; minutes: number; url: string };

/** What the push message about a block says: the task and how long, never a clock time (the server has no device's zone). */
export function blockNoticePayload(notice: BlockNotice, t: PushTranslator): PushPayload {
  return {
    title: notice.title.trim() || t("workBlockUntitled"),
    body: t("workBlockStarts", { minutes: notice.minutes }),
    url: notice.url,
    tag: `block:${notice.id}`,
    read: "",
    snooze: "",
    block: notice.id,
    later: t("workBlockLater", { minutes: WORK_BLOCK_LATER_MINUTES }),
  };
}

/** One round: claims the due notices, lets overdue ones go, and pushes those still the person's. Returns what it sent. */
export async function runWorkBlockNotices(now = new Date()): Promise<BlockNotice[]> {
  const late = new Date(now.getTime() - WORK_BLOCK_NOTICE_LATE_MS);
  // Raw SQL takes times as text: the driver sends a Date in a template as it is, and fails.
  const nowText = now.toISOString();
  const lateText = late.toISOString();
  await db.update(workBlock).set({ noticeAt: null }).where(lte(workBlock.noticeAt, late));
  const claimed = await db.execute<{ id: string }>(sql`
    update work_block set notice_at = null
    where id in (
      select id from work_block
      where notice_at <= ${nowText}::timestamptz and notice_at > ${lateText}::timestamptz and ends_at > ${nowText}::timestamptz
      order by notice_at
      limit ${PER_ROUND}
      for update skip locked
    )
    returning id`);
  const ids = claimed.map((r) => r.id);
  if (!ids.length) return [];
  const rows = await db
    .select({
      id: workBlock.id,
      userId: workBlock.userId,
      workspaceId: workBlock.workspaceId,
      pageId: workBlock.pageId,
      blockId: workBlock.blockId,
      title: workBlock.title,
      startsAt: workBlock.startsAt,
      endsAt: workBlock.endsAt,
      pageTitle: page.title,
      todoText: pageTask.text,
      level: sql<number>`page_access_level(${workBlock.userId}, ${page.id})`,
    })
    .from(workBlock)
    .innerJoin(page, eq(page.id, workBlock.pageId))
    .leftJoin(pageTask, and(eq(pageTask.pageId, workBlock.pageId), eq(pageTask.blockId, workBlock.blockId), eq(pageTask.userId, workBlock.userId)))
    .where(
      and(
        sql`${workBlock.id} in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`,
        eq(page.workspaceId, workBlock.workspaceId),
        isNull(page.archivedAt),
        eq(page.isTemplate, false),
        eq(page.inTemplate, false),
        gt(workBlock.endsAt, now),
      ),
    );
  const sent: BlockNotice[] = [];
  for (const r of rows) {
    if (!hasLevel(levelFromRank(r.level), "view")) continue;
    // A ticked to-do has left page_task: nothing to start on.
    if (r.blockId !== null && r.todoText === null) continue;
    const notice: BlockNotice = {
      id: r.id,
      userId: r.userId,
      workspaceId: r.workspaceId,
      title: r.blockId !== null ? r.todoText || r.title || r.pageTitle : r.pageTitle,
      minutes: Math.round((r.endsAt.getTime() - r.startsAt.getTime()) / 60_000),
      url: r.blockId !== null ? blockPath(r.workspaceId, r.pageId, r.blockId) : `/w/${r.workspaceId}/p/${r.pageId}`,
    };
    sent.push(notice);
    pushToPerson(notice.userId, notice.workspaceId, (t) => blockNoticePayload(notice, t));
  }
  return sent;
}

/**
 * Later on a block's notice: told again in ten minutes, unless the block is over by then. Only the
 * person's own block; false when it isn't (or is gone).
 */
export async function noticeLater(userId: string, id: string, now = new Date()): Promise<boolean> {
  const [found] = await db.select({ endsAt: workBlock.endsAt }).from(workBlock).where(and(eq(workBlock.id, id), eq(workBlock.userId, userId)));
  if (!found) return false;
  await db
    .update(workBlock)
    .set({ noticeAt: laterNoticeAt(found.endsAt, now) })
    .where(and(eq(workBlock.id, id), eq(workBlock.userId, userId)));
  return true;
}

export function startWorkBlockNotices() {
  return startSweep(EVERY_MS, () => runWorkBlockNotices(), "[work blocks] sending start notices failed");
}
