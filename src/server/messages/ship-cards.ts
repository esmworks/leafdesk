/**
 * Ship cards follow their pull requests (lib/decision-cards.ts `pullOutcome`): every two minutes
 * the open ones of the last weeks are looked up on GitHub, a few at a time, each again only after
 * RECHECK_MS, and a card whose pull request merged (or whose squash commit is on its base branch,
 * which a merge through the API can land before it marks the pull request merged) folds to
 * Shipped; one closed without landing folds to Closed. A pull request GitHub doesn't show (private
 * without GITHUB_TOKEN, gone) leaves its card as it is. Off with SHIP_CARD_CHECKS=off.
 */
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { channelMessage } from "@/db/schema";
import { isSquashOf, pullOutcome, SHIP_WATCHED, type PullFacts, type ShipCard } from "@/lib/decision-cards";
import { env } from "@/lib/env";
import { startSweep } from "@/server/sweep";
import { applyChanges } from "./cards";
import { write } from "./core";

/** How often the open ship cards are looked at. */
const EVERY_MS = 2 * 60_000;
/** A pull request is asked about again only after this long. */
const RECHECK_MS = 2 * 60_000;
/** The most pull requests one round asks GitHub about. */
const PULLS_PER_ROUND = 8;
/** Cards on messages older than this are left as they are. */
const WATCHED_DAYS = 30;
/** Commits of the base branch read to find a squash commit. */
const BASE_COMMITS = 50;
const TIMEOUT_MS = 10_000;

/** When each pull request was last asked about, by ref; in this process's memory. */
const checked: Map<string, number> = ((globalThis as { __leafdeskShipChecks?: Map<string, number> }).__leafdeskShipChecks ??= new Map());

type Fetcher = typeof fetch;

async function github(fetcher: Fetcher, path: string): Promise<unknown> {
  const token = env.githubToken;
  const response = await fetcher(`https://api.github.com${path}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "Leafdesk", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return response.json();
}

/** What GitHub says of a pull request, or null when it can't be read. */
export async function pullFacts(card: Pick<ShipCard, "repo" | "number" | "state">, fetcher: Fetcher = fetch): Promise<PullFacts | null> {
  try {
    const pull = (await github(fetcher, `/repos/${card.repo}/pulls/${card.number}`)) as { merged?: boolean; state?: string; base?: { ref?: string } };
    const state = pull.state === "closed" ? "closed" : "open";
    if (pull.merged) return { merged: true, state, squashed: false };
    // Only where a merge may have half happened: closed, or approved and still open.
    const look = state === "closed" || card.state.status === "approved";
    let squashed = false;
    if (look && pull.base?.ref) {
      const commits = (await github(fetcher, `/repos/${card.repo}/commits?sha=${encodeURIComponent(pull.base.ref)}&per_page=${BASE_COMMITS}`)) as { commit?: { message?: string } }[];
      squashed = Array.isArray(commits) && commits.some((c) => typeof c.commit?.message === "string" && isSquashOf(c.commit.message, card.number));
    }
    return { merged: false, state, squashed };
  } catch {
    return null;
  }
}

/** One round: the open ship cards due for a look, each pull request asked about once. */
export async function runShipCardChecks(now = Date.now(), fetcher: Fetcher = fetch): Promise<number> {
  const since = new Date(now - WATCHED_DAYS * 86_400_000);
  const rows = await db
    .select({ id: channelMessage.id, workspaceId: channelMessage.workspaceId, data: channelMessage.data })
    .from(channelMessage)
    .where(
      and(
        gt(channelMessage.createdAt, since),
        isNull(channelMessage.deletedAt),
        sql`exists (select 1 from jsonb_array_elements(coalesce(${channelMessage.data} -> 'cards', '[]'::jsonb)) c
          where c ->> 'kind' = 'ship' and c -> 'state' ->> 'status' in (${sql.join(SHIP_WATCHED.map((s) => sql`${s}`), sql`, `)}))`,
      ),
    )
    .orderBy(desc(channelMessage.createdAt))
    .limit(200);
  // Each pull request once a round, the least recently asked first.
  const due = new Map<string, ShipCard>();
  for (const r of rows) {
    for (const card of r.data?.cards ?? []) {
      if (card.kind !== "ship" || !SHIP_WATCHED.includes(card.state.status) || due.has(card.ref)) continue;
      if (now - (checked.get(card.ref) ?? 0) < RECHECK_MS) continue;
      due.set(card.ref, card);
    }
  }
  const picked = [...due.values()].sort((a, b) => (checked.get(a.ref) ?? 0) - (checked.get(b.ref) ?? 0)).slice(0, PULLS_PER_ROUND);
  let changedCards = 0;
  for (const card of picked) {
    checked.set(card.ref, now);
    const facts = await pullFacts(card, fetcher);
    if (!facts) continue;
    // Every open card of that pull request, on any message, follows it.
    for (const r of rows) {
      if (!r.data?.cards?.some((c) => c.kind === "ship" && c.ref === card.ref)) continue;
      changedCards += await settleOne(r.workspaceId, r.id, card.ref, facts, new Date(now).toISOString());
    }
  }
  return changedCards;
}

/** Applies a pull request's facts to its cards on one message, read again inside the write. */
async function settleOne(workspaceId: string, messageId: string, ref: string, facts: PullFacts, at: string): Promise<number> {
  return write(workspaceId, async (tx, changed) => {
    const [row] = await tx.select({ id: channelMessage.id, data: channelMessage.data }).from(channelMessage).where(eq(channelMessage.id, messageId)).for("update");
    const changes = (row?.data?.cards ?? []).flatMap((card, index) => {
      if (card.kind !== "ship" || card.ref !== ref) return [];
      const state = pullOutcome(card, facts, at);
      return state ? [{ messageId, index, state }] : [];
    });
    if (changes.length && row) await applyChanges(tx, changed, [row], changes);
    return changes.length;
  });
}

export function startShipCardChecks() {
  if (!env.shipCardChecks) return () => {};
  return startSweep(EVERY_MS, () => runShipCardChecks(), "[messages] checking ship cards' pull requests failed");
}
