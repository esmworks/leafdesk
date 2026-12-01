/**
 * Decision cards in team messages (lib/decision-cards.ts): a message's cards are read as it is
 * sent and kept on its `data.cards`, open; every later message in the same conversation (the
 * thread it is in, or the channel's main list) settles them inside the same write: the cards'
 * author closes or asks them again, anyone else answers them. A changed card's message is
 * announced like any other change, so every reader's card folds at once.
 */
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { channelMessage } from "@/db/schema";
import { settleCards, type CardChange, type CardClose, type DecisionCard, type PlacedCard } from "@/lib/decision-cards";
import type { MessageData } from "@/lib/messages";
import type { Tx } from "@/server/workspaces";
import type { Changed } from "./core";

type MessageRow = typeof channelMessage.$inferSelect;

/** How many earlier messages with cards a new message is checked against. */
const EARLIER_WITH_CARDS = 20;

/**
 * Settles the open cards before a new message in its conversation. `root` is the thread's first
 * message when the new one is a reply. Returns the authors of the cards it answered, so an agent
 * among them hears the answer (agents/channel-mentions.ts).
 */
export async function settleMessageCards(
  tx: Tx,
  changed: Changed,
  where: { channelId: string; root: MessageRow | null },
  message: { id: string; authorId: string | null; body: string; at: Date; cards: DecisionCard[]; closes: CardClose[] },
): Promise<string[]> {
  const conversation = where.root
    ? or(eq(channelMessage.id, where.root.id), eq(channelMessage.threadId, where.root.id))
    : or(isNull(channelMessage.threadId), eq(channelMessage.alsoInChannel, true));
  const rows = await tx
    .select({ id: channelMessage.id, authorId: channelMessage.authorId, data: channelMessage.data })
    .from(channelMessage)
    .where(
      and(
        eq(channelMessage.channelId, where.channelId),
        conversation,
        ne(channelMessage.id, message.id),
        isNull(channelMessage.deletedAt),
        sql`(${channelMessage.data} -> 'cards') is not null`,
      ),
    )
    .orderBy(desc(channelMessage.seq))
    .limit(EARLIER_WITH_CARDS);
  const earlier: PlacedCard[] = rows.reverse().flatMap((r) => (r.data?.cards ?? []).map((card, index) => ({ messageId: r.id, index, authorId: r.authorId, card })));
  const changes = settleCards(earlier, { authorId: message.authorId, body: message.body, at: message.at.toISOString(), cards: message.cards, closes: message.closes });
  if (!changes.length) return [];
  await applyChanges(tx, changed, rows, changes);
  const answered = changes.filter((c) => c.state.status !== "closed" && c.state.status !== "replaced");
  return [...new Set(answered.flatMap((c) => rows.find((r) => r.id === c.messageId)?.authorId ?? []))];
}

/** Writes new card states onto their messages and announces them. */
export async function applyChanges(tx: Tx, changed: Changed, rows: { id: string; data: MessageData | null }[], changes: CardChange[]) {
  for (const id of new Set(changes.map((c) => c.messageId))) {
    const data = rows.find((r) => r.id === id)?.data;
    if (!data?.cards) continue;
    const cards = data.cards.map((card, index) => {
      const change = changes.find((c) => c.messageId === id && c.index === index);
      return change ? { ...card, state: change.state } : card;
    });
    await tx
      .update(channelMessage)
      .set({ data: { ...data, cards }, rev: changed.rev })
      .where(eq(channelMessage.id, id));
    changed.message(id);
  }
}
