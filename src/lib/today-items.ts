/**
 * What the desktop app's menu bar item shows (app/api/desktop/today, desktop/src/tray.ts): the
 * Calendar place's items that have a time, as instants the app reads without the web app's date
 * rules. Whole days stay out, as does planned time for a task already done. Pure and client-safe.
 */
import type { CalendarItem, CalendarItemKind } from "./calendar-items";
import { parseDateValue } from "./date-value";

export type TodayItem = {
  /** The Calendar item's id (`block:<id>` for planned time): the app tells of a block's start once by it. */
  id: string;
  title: string;
  /** ISO instants; `endsAt` is null for an item at a time with no end (a reminder, a task's due time). */
  startsAt: string;
  endsAt: string | null;
  /** The page it opens, a path on the server; null for a reminder about no page. */
  href: string | null;
  kind: CalendarItemKind;
};

/** The most items sent: a day's worth, with room. */
export const TODAY_ITEMS_MAX = 50;
/** The longest title sent; the menu bar shows far less. */
const TITLE_CHARS = 120;

/** The timed items among `items`, in the order they start. */
export function todayItems(items: CalendarItem[]): TodayItem[] {
  const timed = items.flatMap((item): TodayItem[] => {
    const parts = parseDateValue(item.date);
    if (!parts?.time || item.done) return [];
    return [
      {
        id: item.id,
        title: item.title.trim().slice(0, TITLE_CHARS),
        startsAt: parts.start,
        endsAt: parts.end,
        href: item.href,
        kind: item.kind,
      },
    ];
  });
  timed.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return timed.slice(0, TODAY_ITEMS_MAX);
}
