import assert from "node:assert/strict";
import { test } from "node:test";
import { STRINGS } from "./strings.ts";
import { duration, itemLine, readToday, readTraySetting, startingBlocks, todayUrl, trayView, type TodayItem } from "./tray.ts";

const ZONE = "Europe/Istanbul";
const at = (iso: string) => Date.parse(iso);
const item = (title: string, start: string, end: string | null, href: string | null = `/w/ws/p/${title}`): TodayItem => ({
  id: null,
  kind: null,
  title,
  start: at(start),
  end: end === null ? null : at(end),
  href,
});

test("the setting is on unless turned off", () => {
  assert.equal(readTraySetting(undefined), undefined);
  assert.equal(readTraySetting("off"), "off");
  assert.equal(readTraySetting(true), undefined);
});

test("the address asks for the shown tab's workspace and the computer's time zone", () => {
  assert.equal(todayUrl("https://ld.example.com", "ws 1", ZONE), "https://ld.example.com/api/desktop/today?workspace=ws+1&tz=Europe%2FIstanbul");
  assert.equal(todayUrl("https://ld.example.com", undefined, undefined), "https://ld.example.com/api/desktop/today");
});

test("the server's answer is read strictly", () => {
  assert.equal(readToday(null), null);
  assert.equal(readToday("<html>"), null);
  assert.equal(readToday({ items: "no" }), null);
  const today = readToday({
    workspaceId: "ws",
    items: [
      { title: "Late", startsAt: "2026-12-01T14:00:00.000Z", endsAt: "2026-12-01T15:00:00.000Z", href: "/w/ws/p/late" },
      { title: "Early", startsAt: "2026-12-01T08:00:00.000Z", endsAt: null, href: null },
      { title: "Elsewhere", startsAt: "2026-12-01T09:00:00.000Z", endsAt: null, href: "https://evil.example/x" },
      { title: "Protocol-relative", startsAt: "2026-12-01T09:30:00.000Z", endsAt: null, href: "//evil.example/x" },
      { title: "Backwards", startsAt: "2026-12-01T10:00:00.000Z", endsAt: "2026-12-01T09:00:00.000Z", href: null },
      { title: "No time", startsAt: "soon", endsAt: null, href: null },
      { startsAt: "2026-12-01T10:00:00.000Z" },
    ],
  });
  assert.deepEqual(
    today?.items.map((i) => [i.title, i.href]),
    [
      ["Early", null],
      ["Elsewhere", null],
      ["Protocol-relative", null],
      ["Late", "/w/ws/p/late"],
    ],
  );
  assert.equal(today?.workspaceId, "ws");
  assert.equal(readToday({ items: [] })?.workspaceId, null);
  // An item's id and kind when sent; null from a server that sends neither.
  const block = readToday({ items: [{ id: "block:b1", kind: "block", title: "Focus", startsAt: "2026-12-01T08:00:00.000Z", endsAt: null, href: null }] });
  assert.deepEqual([block?.items[0].id, block?.items[0].kind], ["block:b1", "block"]);
  assert.deepEqual([today?.items[0].id, today?.items[0].kind], [null, null]);
});

test("planned blocks starting, each once, not too late and not over", () => {
  const block = (id: string, start: string, end: string): TodayItem => ({ ...item(id, start, end), id, kind: "block" });
  const items = [
    block("b1", "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z"),
    block("b2", "2026-12-01T09:20:00Z", "2026-12-01T09:40:00Z"),
    { ...item("meeting", "2026-12-01T09:00:00Z", "2026-12-01T09:30:00Z"), id: "event:m", kind: "event" },
  ];
  const ids = (since: string, now: string, told: string[] = []) => startingBlocks(items, at(since), at(now), new Set(told)).map((i) => i.id);
  assert.deepEqual(ids("2026-12-01T08:59:30Z", "2026-12-01T09:00:00Z"), ["b1"]);
  assert.deepEqual(ids("2026-12-01T08:59:30Z", "2026-12-01T09:00:00Z", ["b1"]), []);
  // Seen late (asleep, a slow read): still told within ten minutes, not after.
  assert.deepEqual(ids("2026-12-01T08:00:00Z", "2026-12-01T09:09:00Z"), ["b1"]);
  assert.deepEqual(ids("2026-12-01T08:00:00Z", "2026-12-01T09:10:00Z"), []);
  assert.deepEqual(ids("2026-12-01T09:00:00Z", "2026-12-01T09:25:00Z"), ["b2"]);
});

// How units are abbreviated is the system's own (ICU): the numbers and their order are what counts.
test("time left, rounded up to the minute", () => {
  assert.match(duration(25 * 60_000, "en"), /^25 min\.?$/);
  assert.match(duration(24 * 60_000 + 1, "en"), /^25 min\.?$/);
  assert.match(duration(5_000, "en"), /^1 min\.?$/);
  assert.match(duration(80 * 60_000, "en"), /^1 hr? 20 min\.?$/);
  assert.match(duration(120 * 60_000, "en"), /^2 hr?$/);
});

const t = STRINGS.en;
// 11:00 in Istanbul (UTC+3).
const NOW = at("2026-12-01T08:00:00.000Z");

test("what is on now, with the time left", () => {
  const items = [item("Block", "2026-12-01T07:30:00.000Z", "2026-12-01T09:00:00.000Z"), item("Lunch", "2026-12-01T10:00:00.000Z", "2026-12-01T11:00:00.000Z")];
  const view = trayView(items, NOW, t, "en", ZONE);
  assert.equal(view.now?.title, "Block");
  assert.match(view.summary, /^Block · 1 hr? left$/);
  assert.match(view.left ?? "", /^1 hr?$/);
  assert.equal(view.next?.title, "Lunch");
  assert.deepEqual(view.later, []);
});

test("of two at once, the one that started last", () => {
  const items = [item("Block", "2026-12-01T07:00:00.000Z", "2026-12-01T10:00:00.000Z"), item("Standup", "2026-12-01T07:55:00.000Z", "2026-12-01T08:10:00.000Z")];
  assert.match(trayView(items, NOW, t, "en", ZONE).summary, /^Standup · 10 min\.? left$/);
});

test("with nothing on, what comes next and when", () => {
  const items = [
    item("Done", "2026-12-01T06:00:00.000Z", "2026-12-01T07:00:00.000Z"),
    item("Reminder", "2026-12-01T07:00:00.000Z", null),
    item("Review", "2026-12-01T11:30:00.000Z", null),
    item("Call", "2026-12-01T13:00:00.000Z", "2026-12-01T13:30:00.000Z"),
    item("Tomorrow", "2026-12-02T06:00:00.000Z", null),
  ];
  const view = trayView(items, NOW, t, "en", ZONE);
  assert.equal(view.now, null);
  assert.equal(trayView(items, NOW, t, "en-GB", ZONE).summary, "Review at 14:30");
  assert.deepEqual(
    view.later.map((i) => i.title),
    ["Call"],
  );
});

test("something far off is left out of the summary, but stays in the menu", () => {
  const view = trayView([item("Tomorrow", "2026-12-02T09:00:00.000Z", null)], NOW, t, "en", ZONE);
  assert.equal(view.summary, "");
  assert.equal(view.tooltip, "Leafdesk");
  assert.equal(view.next?.title, "Tomorrow");
});

test("a long title is cut short in the summary", () => {
  const view = trayView([item("A very long title for a planned block of focused work", "2026-12-01T07:00:00.000Z", "2026-12-01T09:00:00.000Z")], NOW, t, "en", ZONE);
  assert.match(view.summary, /^A very long title for a… · 1 hr? left$/);
});

test("in another language", () => {
  const view = trayView([item("Toplantı", "2026-12-01T07:30:00.000Z", "2026-12-01T08:25:00.000Z")], NOW, STRINGS.tr, "tr", ZONE);
  assert.match(view.summary, /^Toplantı · 25 dk\.? kaldı$/);
});

test("a line of the menu", () => {
  assert.equal(itemLine(item("Call", "2026-12-01T13:00:00.000Z", "2026-12-01T13:30:00.000Z"), NOW, "en-GB", ZONE), "16:00–16:30  Call");
  assert.equal(itemLine(item("Review", "2026-12-01T11:30:00.000Z", null), NOW, "en-GB", ZONE), "14:30  Review");
  // Tomorrow's: its weekday first (how the hour is padded is the system's own).
  assert.match(itemLine(item("Early", "2026-12-02T06:00:00.000Z", null), NOW, "en-GB", ZONE), /^Wed 0?9:00 {2}Early$/);
  assert.equal(itemLine(item("Sabah", "2026-12-01T05:05:00.000Z", null), NOW, "tr", ZONE), "08:05  Sabah");
});
