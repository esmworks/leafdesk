/**
 * The menu bar item (the tray on Windows and Linux): Leafdesk's icon alone, since text beside it
 * takes the menu bar's room; its menu says what is on now in the person's Calendar and the time
 * left, what comes next and the rest of the day, and its tooltip sums that up. main.ts reads the
 * server's `/api/desktop/today` (src/app/api/desktop/today in the web app, which says what it
 * sends) with the window's session cookie and the app's header, so on macOS, where the app runs on
 * without a window, it keeps going with none open; and draws what this file works out. Pure, without Electron (tested).
 */
import { fill, type Strings } from "./strings.ts";

export const TODAY_PATH = "/api/desktop/today";
/** How often the day is read again; the time left moves on its own in between. */
export const TODAY_READ_MS = 5 * 60_000;
/** How often the menu and tooltip are drawn again, so the time left counts down. */
export const TRAY_TICK_MS = 30_000;
/** Only something starting this soon goes into the tooltip; the menu still names it. */
const NEXT_IN_SUMMARY_MS = 12 * 60 * 60_000;
/** The longest title in the tooltip, before its time. */
const TITLE_CHARS = 24;
/** The most items under Later Today. */
const LATER_MAX = 8;

/** `id` and `kind` are the Calendar item's (null from a server before they were sent): a planned block's start is told by them. */
export type TodayItem = { id: string | null; kind: string | null; title: string; start: number; end: number | null; href: string | null };
export type Today = { workspaceId: string | null; items: TodayItem[] };

/** The setting: unset is on; "off" when the person turned the item off. */
export function readTraySetting(value: unknown): "off" | undefined {
  return value === "off" ? "off" : undefined;
}

/** The address to read, for the workspace of the shown tab (if any) and the computer's time zone. */
export function todayUrl(origin: string, workspace: string | undefined, timeZone: string | undefined): string {
  const params = new URLSearchParams();
  if (workspace) params.set("workspace", workspace);
  if (timeZone) params.set("tz", timeZone);
  const query = params.toString();
  return `${origin}${TODAY_PATH}${query ? `?${query}` : ""}`;
}

/** The server's answer, checked; null for anything else (an older server without the route, a proxy's page). */
export function readToday(body: unknown): Today | null {
  if (!body || typeof body !== "object") return null;
  const { workspaceId, items } = body as { workspaceId?: unknown; items?: unknown };
  if (!Array.isArray(items)) return null;
  const read = items.flatMap((item): TodayItem[] => {
    if (!item || typeof item !== "object") return [];
    const { id, kind, title, startsAt, endsAt, href } = item as Record<string, unknown>;
    const start = typeof startsAt === "string" ? Date.parse(startsAt) : NaN;
    const end = typeof endsAt === "string" ? Date.parse(endsAt) : null;
    if (typeof title !== "string" || Number.isNaN(start) || (end !== null && (Number.isNaN(end) || end < start))) return [];
    // Only a path on the server: the app opens it there, never an address elsewhere.
    const path = typeof href === "string" && href.startsWith("/") && !href.startsWith("//") ? href : null;
    const text = (value: unknown) => (typeof value === "string" && value ? value : null);
    return [{ id: text(id), kind: text(kind), title: title.trim() || "…", start, end, href: path }];
  });
  read.sort((a, b) => a.start - b.start);
  return { workspaceId: typeof workspaceId === "string" && workspaceId ? workspaceId : null, items: read };
}

export type TrayView = {
  /** What is on and the time left, or what comes next and when; empty for neither. */
  summary: string;
  /** The tooltip: the summary, or the app's name when there is none. */
  tooltip: string;
  now: TodayItem | null;
  /** The time left of `now`, as the menu's heading says it. */
  left: string | null;
  next: TodayItem | null;
  /** The rest of today after `next`, on the computer's clock. */
  later: TodayItem[];
};

/** What the item shows at `now`, in `locale` and `timeZone` (the computer's, unless a test gives one). */
export function trayView(items: TodayItem[], now: number, t: Strings, locale: string, timeZone?: string): TrayView {
  const current = items.filter((item) => item.end !== null && item.start <= now && now < item.end);
  // Of two going on at once, the one that started last: a meeting inside a planned block.
  const nowItem = current.at(-1) ?? null;
  const upcoming = items.filter((item) => item.start > now);
  const next = upcoming[0] ?? null;
  const today = dayOf(now, timeZone);
  const later = upcoming.slice(1).filter((item) => dayOf(item.start, timeZone) === today).slice(0, LATER_MAX);

  const left = nowItem ? duration(nowItem.end! - now, locale) : null;
  let summary = "";
  if (nowItem) {
    summary = fill(t.trayTitleNow, { title: shorten(nowItem.title), left: left! });
  } else if (next && next.start - now <= NEXT_IN_SUMMARY_MS) {
    summary = fill(t.trayTitleNext, { title: shorten(next.title), time: clock(next.start, locale, timeZone) });
  }
  return { summary, tooltip: summary || "Leafdesk", now: nowItem, left, next, later };
}

/** A line of the menu: the item's time (and end), then its title; its weekday first when it isn't on `now`'s day. */
export function itemLine(item: TodayItem, now: number, locale: string, timeZone?: string): string {
  const start = clock(item.start, locale, timeZone);
  const time = item.end !== null && item.end > item.start ? `${start}–${clock(item.end, locale, timeZone)}` : start;
  const day = dayOf(item.start, timeZone) === dayOf(now, timeZone) ? "" : `${new Intl.DateTimeFormat(locale, { weekday: "short", timeZone }).format(item.start)} `;
  return `${day}${time}  ${item.title}`;
}

/** A time of day on the computer's clock, as `locale` writes it short (09:05 in Turkish, 9:05 AM in English). */
export function clock(at: number, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(at);
}

/** Time left, in whole minutes rounded up: "25 min", "1 hr 20 min" as `locale` writes units. */
export function duration(ms: number, locale: string): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const unit = (value: number, name: "hour" | "minute") => new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return unit(rest, "minute");
  return rest ? `${unit(hours, "hour")} ${unit(rest, "minute")}` : unit(hours, "hour");
}

function shorten(title: string) {
  const chars = [...title];
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS - 1).join("").trimEnd()}…` : title;
}

/** The calendar day of an instant on the computer's clock (or `timeZone`'s), as YYYY-MM-DD. */
function dayOf(at: number, timeZone?: string) {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(at);
}

/** How late a planned block's start is still told: a computer asleep longer says nothing. */
export const BLOCK_NOTICE_LATE_MS = 10 * 60_000;
/** How long "In 10 min" puts the notice off. */
export const BLOCK_LATER_MS = 10 * 60_000;

/**
 * The planned blocks (time a person set aside for a task on their Calendar) that started after
 * `since` and by `now`, not too long ago and not over, skipping those already told (`told`, by id).
 */
export function startingBlocks(items: TodayItem[], since: number, now: number, told: ReadonlySet<string>): TodayItem[] {
  return items.filter(
    (item) =>
      item.kind === "block" &&
      item.id !== null &&
      !told.has(item.id) &&
      item.start > since &&
      item.start <= now &&
      now - item.start < BLOCK_NOTICE_LATE_MS &&
      (item.end === null || item.end > now),
  );
}
