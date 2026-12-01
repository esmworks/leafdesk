import { describe, expect, it } from "vitest";
import type { CalendarItem } from "./calendar-items";
import { TODAY_ITEMS_MAX, todayItems } from "./today-items";

const item = (id: string, date: string, more: Partial<CalendarItem> = {}): CalendarItem => ({
  id,
  kind: "event",
  title: id,
  icon: null,
  date,
  href: `/w/ws/p/${id}`,
  detail: null,
  moves: null,
  ...more,
});

describe("today's items for the menu bar", () => {
  it("keeps the timed items, in the order they start, as instants", () => {
    const items = todayItems([
      item("late", "2026-12-01T14:00:00.000Z/2026-12-01T15:00:00.000Z"),
      item("early", "2026-12-01T08:30:00.000Z"),
    ]);
    expect(items).toEqual([
      { id: "early", title: "early", startsAt: "2026-12-01T08:30:00.000Z", endsAt: null, href: "/w/ws/p/early", kind: "event" },
      { id: "late", title: "late", startsAt: "2026-12-01T14:00:00.000Z", endsAt: "2026-12-01T15:00:00.000Z", href: "/w/ws/p/late", kind: "event" },
    ]);
  });

  it("leaves out whole days, planned time for a task already done, and what isn't a date", () => {
    const items = todayItems([
      item("day", "2026-12-01"),
      item("days", "2026-12-01/2026-12-03"),
      item("done", "2026-12-01T09:00:00.000Z/2026-12-01T10:00:00.000Z", { kind: "block", done: true }),
      item("broken", "soon"),
      item("open", "2026-12-01T11:00:00.000Z/2026-12-01T12:00:00.000Z", { kind: "block", done: false }),
    ]);
    expect(items.map((i) => i.title)).toEqual(["open"]);
  });

  it("keeps a reminder about no page, and trims long titles", () => {
    const [reminder] = todayItems([item(`  ${"x".repeat(300)} `, "2026-12-01T09:00:00.000Z", { kind: "reminder", href: null })]);
    expect(reminder.href).toBeNull();
    expect(reminder.title).toHaveLength(120);
  });

  it("sends at most a day's worth", () => {
    const many = Array.from({ length: TODAY_ITEMS_MAX + 5 }, (_, i) => item(`i${i}`, new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()));
    expect(todayItems(many)).toHaveLength(TODAY_ITEMS_MAX);
  });
});
