/**
 * Decision cards: an agent (or anyone writing a message) asks the people reading it to approve a
 * pull request or to pick between options by putting a marker in its message, an HTML comment
 * holding one JSON object. The Markdown renderer hides comments, so other readers see the words;
 * the Messages page draws each marker as a card whose buttons send a fixed reply as the reader's
 * message, which the agent acts on like any other.
 *
 *     <!-- leafdesk:ask {"id":"launch-post","title":"Publish the launch post","options":[{"label":"Publish","reply":"go on launch-post"}]} -->
 *     <!-- leafdesk:ship {"repo":"acme/app","number":244,"title":"Seek bar","sha":"abc1234"} -->
 *     <!-- leafdesk:close {"id":"launch-post"} -->
 *
 * A card stays open until its own reply comes, a later message names it, its author asks it again
 * (the older card is replaced) or closes it with a close marker, or its pull request lands. The
 * cards and their states ride on the message's `data.cards` (server/messages/cards.ts). Pure.
 */
import { markers, withoutCardMarkers } from "./card-markers";

export { onlyCloses, withoutCardMarkers } from "./card-markers";

export const CARD_LIMITS = { cards: 6, options: 5, title: 140, summary: 300, label: 80, reply: 200, note: 200, ref: 80 } as const;

export type CardOption = { label: string; reply: string; primary?: boolean };

export type CardState =
  | { status: "open" }
  /** An option was picked (by its reply); `declined` when the reply starts with "no on". */
  | { status: "chosen"; choice: string; declined: boolean; by: string; at: string }
  /** A ship card's Approve or Deny. */
  | { status: "approved" | "declined"; by: string; at: string }
  /** A message named the card, or answered it under its ref. */
  | { status: "answered"; note: string; by: string; at: string }
  /** Asked again by its author; `sha` is the new head when a ship card came back at another commit. */
  | { status: "replaced"; at: string; sha?: string }
  /** Its author closed it with a close marker. */
  | { status: "closed"; by: string | null; at: string }
  /** A ship card's pull request merged, or closed without landing. */
  | { status: "shipped" | "prClosed"; at: string };

type CardBase = { ref: string; title: string; summary?: string; state: CardState };
export type AskCard = CardBase & { kind: "ask"; options: CardOption[]; other: boolean };
export type ShipCard = CardBase & { kind: "ship"; repo: string; number: number; sha?: string };
export type DecisionCard = AskCard | ShipCard;

/** A close marker: a decision's ref, or a ship request's pull request. */
export type CardClose = { ref: string };

const OPEN: CardState = { status: "open" };

/** Whitespace collapsed to single spaces, trimmed, at most `max` characters. */
function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** How replies and names are compared: lower case, single spaces, no closing punctuation. */
export function normalReply(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "");
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A name of dots alone ("..") would step out of GitHub's `/repos/` path. */
const DOTS = /^\.+$/;

/** `owner/name` from `owner/name` or a GitHub link to the repository. */
function repoOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\.git$/, "");
  const link = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/?$/.exec(text);
  const repo = link ? link[1] : text;
  return REPO.test(repo) && !repo.split("/").some((part) => DOTS.test(part)) ? repo : null;
}

/** The pull request a ship marker names, or null when it names none or two different ones. */
function pullOf(v: Record<string, unknown>): { repo: string; number: number } | null {
  const found: { repo: string | null; number: number }[] = [];
  const repo = v.repo === undefined ? null : repoOf(v.repo);
  if (v.repo !== undefined && !repo) return null;
  if (typeof v.number === "number" && Number.isInteger(v.number) && v.number > 0) found.push({ repo, number: v.number });
  if (typeof v.pr === "number" && Number.isInteger(v.pr) && v.pr > 0) found.push({ repo, number: v.pr });
  if (typeof v.pr === "string") {
    const m = /^(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#(\d+)$/.exec(v.pr.trim());
    if (!m || (m[1] && !repoOf(m[1]))) return null;
    found.push({ repo: m[1] ?? repo, number: Number(m[2]) });
  }
  if (typeof v.url === "string") {
    const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/.exec(v.url.trim());
    if (!m || !repoOf(m[1])) return null;
    found.push({ repo: m[1], number: Number(m[2]) });
  }
  if (!found.length) return null;
  const first = found[0];
  const named = found.find((f) => f.repo)?.repo ?? null;
  if (!named || found.some((f) => f.number !== first.number || (f.repo && f.repo.toLowerCase() !== named.toLowerCase()))) return null;
  return { repo: named, number: first.number };
}

/** A ship card's ref, as replies name it: `owner/name#244`. */
export const pullRef = (repo: string, number: number) => `${repo}#${number}`;

function askCard(v: Record<string, unknown>): AskCard | null {
  const id = clean(v.id, CARD_LIMITS.ref);
  const title = clean(v.title, CARD_LIMITS.title) || id;
  const ref = id || title;
  if (!ref) return null;
  let options: CardOption[] = [];
  if (v.options !== undefined) {
    if (!Array.isArray(v.options)) return null;
    const seen = new Set<string>();
    for (const o of v.options) {
      if (!o || typeof o !== "object") continue;
      const label = clean((o as Record<string, unknown>).label, CARD_LIMITS.label);
      if (!label) continue;
      const reply = clean((o as Record<string, unknown>).reply, CARD_LIMITS.reply) || `${label} on ${ref}`;
      const key = normalReply(label);
      const replyKey = normalReply(reply);
      if (seen.has(`l:${key}`) || seen.has(`r:${replyKey}`)) continue;
      seen.add(`l:${key}`);
      seen.add(`r:${replyKey}`);
      options.push({ label, reply, ...((o as Record<string, unknown>).primary === true ? { primary: true } : {}) });
      if (options.length === CARD_LIMITS.options) break;
    }
    if (!options.length) return null;
    // The primary option, or else the first, leads.
    const lead = options.findIndex((o) => o.primary);
    if (lead > 0) options = [options[lead], ...options.slice(0, lead), ...options.slice(lead + 1)];
  }
  const summary = clean(v.summary, CARD_LIMITS.summary);
  return { kind: "ask", ref, title, ...(summary ? { summary } : {}), options, other: v.other === true, state: OPEN };
}

function shipCard(v: Record<string, unknown>): ShipCard | null {
  const pull = pullOf(v);
  if (!pull) return null;
  const ref = pullRef(pull.repo, pull.number);
  const sha = typeof v.sha === "string" && /^[0-9a-f]{7,40}$/i.test(v.sha.trim()) ? v.sha.trim().toLowerCase() : undefined;
  const summary = clean(v.summary, CARD_LIMITS.summary);
  return { kind: "ship", ref, title: clean(v.title, CARD_LIMITS.title) || ref, ...(summary ? { summary } : {}), repo: pull.repo, number: pull.number, ...(sha ? { sha } : {}), state: OPEN };
}

function objectOf(json: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The cards and close markers in a message's body, in order. A marker that isn't readable (not
 * JSON, or missing what it needs) is skipped; a second card with the same ref is ignored.
 */
export function readCards(body: string): { cards: DecisionCard[]; closes: CardClose[] } {
  const cards: DecisionCard[] = [];
  const closes: CardClose[] = [];
  const refs = new Set<string>();
  for (const marker of markers(body)) {
    const v = objectOf(marker.json);
    if (!v) continue;
    if (marker.kind === "close") {
      const pull = v.repo !== undefined || v.number !== undefined || v.pr !== undefined || v.url !== undefined ? pullOf(v) : null;
      const ref = pull ? pullRef(pull.repo, pull.number) : clean(v.id ?? v.title, CARD_LIMITS.ref);
      if (ref) closes.push({ ref });
      continue;
    }
    if (cards.length === CARD_LIMITS.cards) continue;
    const card = marker.kind === "ask" ? askCard(v) : shipCard(v);
    if (!card || refs.has(normalReply(card.ref))) continue;
    refs.add(normalReply(card.ref));
    cards.push(card);
  }
  return { cards, closes };
}

/** What an ask card's buttons send: its options, or Approve and Deny. */
export function askOptions(card: AskCard): CardOption[] {
  return card.options.length ? card.options : [{ label: "Approve", reply: `go on ${card.ref}`, primary: true }, { label: "Deny", reply: `no on ${card.ref}` }];
}

/** The reply of a ship card's Approve and Deny. */
export const shipReply = (card: ShipCard, approve: boolean) => `${approve ? "ship it" : "no on"} ${approve ? "on " : ""}${card.ref}`;

/** The reply "Other…" sends: `<ref>: what they wrote`. */
export const otherReply = (card: AskCard, text: string) => `${card.ref}: ${text.trim()}`;

/** Whether `text` holds `name` as a whole word (not inside a longer word). */
function namesWord(text: string, name: string): boolean {
  if (!name) return false;
  let at = text.indexOf(name);
  while (at >= 0) {
    const before = at === 0 ? "" : text[at - 1];
    const after = text[at + name.length] ?? "";
    if (!/[\p{L}\p{N}_-]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) return true;
    at = text.indexOf(name, at + 1);
  }
  return false;
}

/** Whether a message names a ship card's pull request: `owner/name#244`, its link, or `#244` alone. */
function namesPull(text: string, card: ShipCard): boolean {
  const ref = card.ref.toLowerCase();
  if (text.includes(ref) || text.includes(`github.com/${card.repo.toLowerCase()}/pull/${card.number}`)) return true;
  return namesWord(text, `#${card.number}`);
}

const APPROVALS = new Set(["ship it", "ship", "approve", "approved", "lgtm", "merge it", "ok, merge it", "lgtm, ship it", "ship it please"]);

/** A short note of what someone said, for an answered card. */
const noteOf = (text: string) => clean(text, CARD_LIMITS.note);

/**
 * What a message from someone other than the card's author does to an open card: its own reply
 * picks an option (or approves or denies a ship request), `<ref>: …` answers it in their words, and
 * a message naming it (its ref, or its pull request) answers it. Null when it leaves the card open.
 * `onlyShip` is true when this is the one open ship card, which a bare approval ("ship it") approves.
 */
export function answerCard(card: DecisionCard, text: string, by: string, at: string, onlyShip = false): CardState | null {
  if (card.state.status !== "open") return null;
  const said = normalReply(text);
  if (!said) return null;
  const ref = normalReply(card.ref);
  if (card.kind === "ship") {
    if (said.startsWith(`ship it on ${ref}`)) return { status: "approved", by, at };
    if (said.startsWith(`no on ${ref}`)) return { status: "declined", by, at };
    if (onlyShip && APPROVALS.has(said)) return { status: "approved", by, at };
    if (namesPull(said, card)) return { status: "answered", note: noteOf(text), by, at };
    return null;
  }
  for (const o of askOptions(card)) {
    const reply = normalReply(o.reply);
    if (said === reply) return { status: "chosen", choice: o.label, declined: reply.startsWith("no on "), by, at };
  }
  if (said.startsWith(`${ref}:`)) return { status: "answered", note: noteOf(text.slice(text.indexOf(":") + 1)), by, at };
  // An id with no spaces is named as a word; a title (no id) only written out in full. A ref of one
  // plain word ("deploy") isn't told apart from talk: only its replies and `<ref>: …` answer it.
  if (/[^\p{L}]/u.test(ref) && namesWord(said, ref)) return { status: "answered", note: noteOf(text), by, at };
  return null;
}

/** A card on an earlier message in the same conversation. */
export type PlacedCard = { messageId: string; index: number; authorId: string | null; card: DecisionCard };
/** A new state for one of them. */
export type CardChange = { messageId: string; index: number; state: CardState };

/**
 * What a new message does to the open cards before it (oldest first): from the cards' author, its
 * close markers close them and its cards asked again replace them; from anyone else, it answers
 * those it answers. `authorId` is the new message's writer.
 */
export function settleCards(
  earlier: PlacedCard[],
  message: { authorId: string | null; body: string; at: string; cards: DecisionCard[]; closes: CardClose[] },
): CardChange[] {
  const changes: CardChange[] = [];
  const open = earlier.filter((p) => p.card.state.status === "open");
  const asked = new Map(message.cards.map((c) => [normalReply(c.ref), c]));
  const closed = new Set(message.closes.map((c) => normalReply(c.ref)));
  const openShips = open.filter((p) => p.card.kind === "ship" && p.authorId !== message.authorId);
  for (const p of open) {
    const ref = normalReply(p.card.ref);
    if (message.authorId !== null && p.authorId === message.authorId) {
      if (closed.has(ref)) changes.push({ messageId: p.messageId, index: p.index, state: { status: "closed", by: message.authorId, at: message.at } });
      else if (asked.has(ref)) {
        const again = asked.get(ref)!;
        const sha = again.kind === "ship" && p.card.kind === "ship" && again.sha && again.sha !== p.card.sha ? again.sha : undefined;
        changes.push({ messageId: p.messageId, index: p.index, state: { status: "replaced", at: message.at, ...(sha ? { sha } : {}) } });
      }
      continue;
    }
    if (!message.authorId) continue;
    const state = answerCard(p.card, withoutCardMarkers(message.body), message.authorId, message.at, openShips.length === 1);
    if (state) changes.push({ messageId: p.messageId, index: p.index, state });
  }
  return changes;
}

/** Cards of an edited message: read again, each keeping the state of the card it had under the same ref. */
export function editedCards(before: DecisionCard[] | undefined, body: string): DecisionCard[] {
  const states = new Map((before ?? []).map((c) => [normalReply(c.ref), c.state]));
  return readCards(body).cards.map((c) => ({ ...c, state: states.get(normalReply(c.ref)) ?? c.state }));
}

/** Whether a card is done: its buttons are gone and it shows as one line. */
export const cardDone = (card: DecisionCard) => card.state.status !== "open";

/** A ship card's pull request as GitHub tells it. `squashed`: its squash commit is on the base branch. */
export type PullFacts = { merged: boolean; state: "open" | "closed"; squashed: boolean };

/** States a ship card's pull request may still change: open, or answered but not done for good. */
export const SHIP_WATCHED: readonly CardState["status"][] = ["open", "approved", "declined", "answered"];

/**
 * What a ship card becomes from its pull request: Shipped once it merged or its squash commit is on
 * the base branch, whatever was said about it; Closed when it closed without landing while the card
 * still waited or was approved. Null when it stays as it is.
 */
export function pullOutcome(card: ShipCard, facts: PullFacts, at: string): CardState | null {
  if (!SHIP_WATCHED.includes(card.state.status)) return null;
  if (facts.merged || facts.squashed) return { status: "shipped", at };
  if (facts.state === "closed" && (card.state.status === "open" || card.state.status === "approved")) return { status: "prClosed", at };
  return null;
}

/** Whether a commit's first line is GitHub's squash of pull request `number`: it ends in "(#number)". */
export function isSquashOf(message: string, number: number): boolean {
  const first = message.split("\n", 1)[0].trimEnd();
  return first.endsWith(`(#${number})`);
}
