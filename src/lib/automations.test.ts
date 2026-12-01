import { describe, expect, it } from "vitest";
import {
  changedProperties,
  dateCheckIntervalMs,
  datePassedCutoffs,
  datePassedFires,
  dateStart,
  hasActor,
  hasRow,
  isDynamicValue,
  matchesTrigger,
  needsRow,
  NEW_ROW_QUIET_MS,
  NEW_ROW_WAIT_MS,
  newRowWaitsUntil,
  runEvent,
  startPassed,
  statusMatch,
  statusMeets,
  thresholdFires,
  thresholdMet,
  thresholdValue,
  trashProblem,
  retriable,
  retryDelayMs,
  runStatusOf,
  signatureHeader,
  signedContent,
  waitingApproval,
  type AutomationAction,
  type AutomationStep,
  type AutomationTrigger,
} from "./automations";

const update = (before: Record<string, unknown>, after: Record<string, unknown>) => ({ before, after, created: false });
const create = (after: Record<string, unknown>) => ({ before: {}, after, created: true });

describe("changedProperties", () => {
  it("lists properties added, removed and changed, comparing lists by value", () => {
    expect(changedProperties({ a: 1, b: ["x"], c: "same" }, { a: 2, b: ["x"], c: "same", d: true }).sort()).toEqual(["a", "d"]);
    expect(changedProperties({ a: 1 }, {})).toEqual(["a"]);
    expect(changedProperties({ a: null }, {})).toEqual([]);
  });
});

describe("matchesTrigger", () => {
  it("row_created matches new rows only", () => {
    expect(matchesTrigger({ type: "row_created" }, create({}))).toBe(true);
    expect(matchesTrigger({ type: "row_created" }, update({}, { a: 1 }))).toBe(false);
  });

  it("any property matches a change, not a new row or a save of the same values", () => {
    const any = { type: "property_changed", propertyId: null } as const;
    expect(matchesTrigger(any, update({ a: 1 }, { a: 2 }))).toBe(true);
    expect(matchesTrigger(any, update({ a: 1 }, { a: 1 }))).toBe(false);
    expect(matchesTrigger(any, create({ a: 1 }))).toBe(false);
  });

  it("one property matches when it changes, whatever to, not on a new row", () => {
    const t = { type: "property_changed", propertyId: "a" } as const;
    expect(matchesTrigger(t, update({ a: 1, b: 1 }, { a: 2, b: 1 }))).toBe(true);
    expect(matchesTrigger(t, update({ a: 1, b: 1 }, { a: 1, b: 2 }))).toBe(false);
    expect(matchesTrigger(t, create({ a: 1 }))).toBe(false);
    expect(matchesTrigger(t, create({}))).toBe(false);
  });

  it("select and status: only when the value becomes the option", () => {
    const t = { type: "property_changed", propertyId: "s", to: "done" } as const;
    expect(matchesTrigger(t, update({ s: "doing" }, { s: "done" }))).toBe(true);
    expect(matchesTrigger(t, update({ s: "done" }, { s: "done", x: 1 }))).toBe(false);
    expect(matchesTrigger(t, update({ s: "done" }, { s: "doing" }))).toBe(false);
    expect(matchesTrigger(t, update({}, { s: "doing" }))).toBe(false);
    expect(matchesTrigger(t, create({ s: "done" }))).toBe(true);
  });

  it("checkbox: unset counts as unchecked", () => {
    const on = { type: "property_changed", propertyId: "c", to: true } as const;
    const off = { type: "property_changed", propertyId: "c", to: false } as const;
    expect(matchesTrigger(on, update({}, { c: true }))).toBe(true);
    expect(matchesTrigger(off, update({ c: true }, { c: false }))).toBe(true);
    expect(matchesTrigger(off, update({ c: true }, {}))).toBe(true);
    expect(matchesTrigger(off, update({}, { c: false }))).toBe(false);
  });

  it("several properties: when any of them changes, not on a new row", () => {
    const t: AutomationTrigger = { type: "property_changed", propertyId: null, propertyIds: ["a", "b"] };
    expect(matchesTrigger(t, update({ a: 1, b: 1, c: 1 }, { a: 1, b: 2, c: 1 }))).toBe(true);
    expect(matchesTrigger(t, update({ a: 1, b: 1, c: 1 }, { a: 1, b: 1, c: 2 }))).toBe(false);
    expect(matchesTrigger(t, create({ a: 1 }))).toBe(false);
  });

  it("schedules and incoming webhooks never match a row write", () => {
    expect(matchesTrigger({ type: "schedule", schedule: { frequency: "daily", time: "09:00" } }, update({ a: 1 }, { a: 2 }))).toBe(false);
    expect(matchesTrigger({ type: "incoming_webhook" }, create({ a: 1 }))).toBe(false);
  });

  it("person and multi-select: when the id gets added", () => {
    const t = { type: "property_changed", propertyId: "p", to: "u1" } as const;
    expect(matchesTrigger(t, update({ p: ["u2"] }, { p: ["u2", "u1"] }))).toBe(true);
    expect(matchesTrigger(t, update({ p: ["u1"] }, { p: ["u1", "u2"] }))).toBe(false);
    expect(matchesTrigger(t, update({ p: ["u1"] }, { p: [] }))).toBe(false);
  });
});

describe("isDynamicValue", () => {
  it("knows now and actor, and nothing else", () => {
    expect(isDynamicValue({ $: "now" })).toBe(true);
    expect(isDynamicValue({ $: "actor" })).toBe(true);
    expect(isDynamicValue({ $: "now", x: 1 })).toBe(false);
    expect(isDynamicValue({ $: "later" })).toBe(false);
    expect(isDynamicValue("now")).toBe(false);
    expect(isDynamicValue(null)).toBe(false);
    expect(isDynamicValue([{ $: "now" }])).toBe(false);
  });
});

describe("retries", () => {
  it("backs off and stops growing", () => {
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(2)).toBe(300_000);
    expect(retryDelayMs(4)).toBe(7_200_000);
    expect(retryDelayMs(9)).toBe(7_200_000);
  });

  it("retries network errors, 408, 429 and 5xx only", () => {
    expect(retriable(null)).toBe(true);
    expect(retriable(500)).toBe(true);
    expect(retriable(503)).toBe(true);
    expect(retriable(429)).toBe(true);
    expect(retriable(408)).toBe(true);
    expect(retriable(400)).toBe(false);
    expect(retriable(404)).toBe(false);
  });
});

describe("runStatusOf", () => {
  const step = (status: AutomationStep["status"]): AutomationStep => ({ type: "webhook", status, attempts: 1 });
  it("waits while a step waits, fails when one failed, else is done", () => {
    expect(runStatusOf([step("done"), step("pending")])).toBe("pending");
    expect(runStatusOf([step("done"), step("failed")])).toBe("failed");
    expect(runStatusOf([step("done"), step("skipped")])).toBe("done");
    expect(runStatusOf([])).toBe("done");
  });

  it("is stopped when an approval was rejected or timed out, unless a step still waits or failed", () => {
    expect(runStatusOf([step("done"), step("stopped"), step("skipped")])).toBe("stopped");
    expect(runStatusOf([step("failed"), step("stopped")])).toBe("failed");
    expect(runStatusOf([step("stopped"), step("pending")])).toBe("pending");
  });
});

describe("newRowWaitsUntil", () => {
  const addedAt = 1_000_000;
  const untitled = { addedUntitled: true, closed: false, addedAt };
  it("starts at once on a row that came with its title", () => {
    expect(newRowWaitsUntil({ title: "Acme", updatedAt: addedAt }, { ...untitled, addedUntitled: false }, addedAt)).toBeNull();
  });

  it("waits for a title, even once the row was closed", () => {
    expect(newRowWaitsUntil({ title: " ", updatedAt: addedAt }, untitled, addedAt + 5_000)).toBe(addedAt + 15_000);
    expect(newRowWaitsUntil({ title: "", updatedAt: addedAt }, { ...untitled, closed: true }, addedAt + 5_000)).toBe(addedAt + 15_000);
  });

  it("then waits until the row was left alone for a while, or closed", () => {
    const edited = addedAt + 60_000;
    expect(newRowWaitsUntil({ title: "Acme", updatedAt: edited }, untitled, edited + 1_000)).toBe(edited + NEW_ROW_QUIET_MS);
    expect(newRowWaitsUntil({ title: "Acme", updatedAt: edited }, untitled, edited + NEW_ROW_QUIET_MS)).toBeNull();
    expect(newRowWaitsUntil({ title: "Acme", updatedAt: edited }, { ...untitled, closed: true }, edited + 1_000)).toBeNull();
  });

  it("waits no longer than NEW_ROW_WAIT_MS after the row was added", () => {
    expect(newRowWaitsUntil({ title: "", updatedAt: addedAt }, untitled, addedAt + NEW_ROW_WAIT_MS - 1_000)).toBe(addedAt + NEW_ROW_WAIT_MS);
    expect(newRowWaitsUntil({ title: "", updatedAt: addedAt }, untitled, addedAt + NEW_ROW_WAIT_MS)).toBeNull();
    const late = addedAt + NEW_ROW_WAIT_MS - 30_000;
    expect(newRowWaitsUntil({ title: "Acme", updatedAt: late }, untitled, late + 1_000)).toBe(addedAt + NEW_ROW_WAIT_MS);
  });
});

describe("approval steps", () => {
  const approval = (propertyIds: string[]): AutomationAction => ({
    id: "approval",
    type: "approval",
    userIds: ["u1"],
    propertyIds,
    message: "",
    timeoutDays: 30,
    onTimeout: "stop",
  });
  it("need a row only when they ask the people a row names", () => {
    expect(needsRow(approval([]))).toBe(false);
    expect(needsRow(approval(["owner"]))).toBe(true);
  });
  it("find the approval a run waits for: asked, not answered", () => {
    const asked = { changeId: "c1", approvers: [], expiresAt: "2026-11-01T00:00:00.000Z" };
    const waiting: AutomationStep = { type: "approval", status: "pending", attempts: 1, approval: asked };
    expect(waitingApproval([{ type: "log", status: "done", attempts: 1 }, waiting])).toBe(waiting);
    expect(waitingApproval([{ ...waiting, approval: { ...asked, answer: "approved" } }])).toBeNull();
    expect(waitingApproval([{ ...waiting, approval: undefined }])).toBeNull();
    expect(waitingApproval([{ type: "wait", status: "pending", attempts: 1 }])).toBeNull();
  });
});

describe("signature format", () => {
  it("signs the timestamp and the body", () => {
    expect(signedContent(1700000000, '{"a":1}')).toBe('1700000000.{"a":1}');
    expect(signatureHeader(1700000000, "abc")).toBe("t=1700000000,v1=abc");
  });
});

describe("date passed", () => {
  const now = new Date("2026-10-11T12:00:00.000Z");

  it("is never started by a write", () => {
    const t = { type: "date_passed", date: "last_edited_time", days: 0 } as const;
    expect(matchesTrigger(t, create({ a: 1 }))).toBe(false);
    expect(matchesTrigger(t, update({ a: 1 }, { a: 2 }))).toBe(false);
  });

  it("counts days by the calendar and times by the clock", () => {
    expect(datePassedCutoffs(0, now, "UTC")).toEqual({ day: "2026-10-11", instant: "2026-10-11T12:00:00.000Z" });
    expect(datePassedCutoffs(14, now, "UTC")).toEqual({ day: "2026-09-27", instant: "2026-09-27T12:00:00.000Z" });
    // Across a month and a year.
    expect(datePassedCutoffs(30, new Date("2026-01-15T00:00:00Z"), "UTC").day).toBe("2025-12-16");
  });

  it("counts days by the calendar of the automation's time zone", () => {
    // 23:30 UTC on the 10th: already the 11th in Istanbul (UTC+3), still the 10th in Los Angeles.
    const lateUtc = new Date("2026-10-10T23:30:00.000Z");
    expect(datePassedCutoffs(0, lateUtc, "Europe/Istanbul").day).toBe("2026-10-11");
    expect(datePassedCutoffs(0, lateUtc, "UTC").day).toBe("2026-10-10");
    expect(datePassedCutoffs(0, lateUtc, "America/Los_Angeles").day).toBe("2026-10-10");
    // 03:00 UTC on the 11th: the 11th in Istanbul and UTC, the evening of the 10th in Los Angeles.
    const earlyUtc = new Date("2026-10-11T03:00:00.000Z");
    expect(datePassedCutoffs(0, earlyUtc, "Europe/Istanbul").day).toBe("2026-10-11");
    expect(datePassedCutoffs(0, earlyUtc, "America/Los_Angeles").day).toBe("2026-10-10");
    // So a row due on the 11th is past for Istanbul but not yet for Los Angeles; days count back from there.
    expect(startPassed("2026-10-11", datePassedCutoffs(0, earlyUtc, "Europe/Istanbul"))).toBe(true);
    expect(startPassed("2026-10-11", datePassedCutoffs(0, earlyUtc, "America/Los_Angeles"))).toBe(false);
    expect(datePassedCutoffs(14, earlyUtc, "America/Los_Angeles").day).toBe("2026-09-26");
    // Times and the row's added/edited times are the same instant whatever the zone.
    expect(datePassedCutoffs(1, earlyUtc, "America/Los_Angeles").instant).toBe(datePassedCutoffs(1, earlyUtc, "Asia/Tokyo").instant);
  });

  it("takes the start of a date value, of either kind", () => {
    expect(dateStart("2026-10-01")).toBe("2026-10-01");
    expect(dateStart("2026-10-01/2026-10-05")).toBe("2026-10-01");
    expect(dateStart("2026-10-01T09:30:00.000Z/2026-10-01T10:00:00.000Z")).toBe("2026-10-01T09:30:00.000Z");
    expect(dateStart("")).toBeNull();
    expect(dateStart(null)).toBeNull();
    expect(dateStart("soon")).toBeNull();
  });

  it("a date is past on its day (0 days), a time once it has come", () => {
    const today = datePassedCutoffs(0, now, "UTC");
    expect(startPassed("2026-10-11", today)).toBe(true);
    expect(startPassed("2026-10-12", today)).toBe(false);
    expect(startPassed("2026-10-11T11:59:00.000Z", today)).toBe(true);
    expect(startPassed("2026-10-11T12:01:00.000Z", today)).toBe(false);
    const twoWeeks = datePassedCutoffs(14, now, "UTC");
    expect(startPassed("2026-09-27", twoWeeks)).toBe(true);
    expect(startPassed("2026-09-28", twoWeeks)).toBe(false);
  });

  it("matches status groups, a row without a (known) status counting as to do", () => {
    const options = [
      { id: "a", group: "todo" as const },
      { id: "b", group: "in_progress" as const },
      { id: "c", group: "done" as const },
      { id: "d" },
    ];
    const notDone = statusMatch(options, ["todo", "in_progress"]);
    expect(notDone.optionIds).toEqual(["a", "b", "d"]);
    expect(statusMeets("a", notDone)).toBe(true);
    expect(statusMeets("c", notDone)).toBe(false);
    expect(statusMeets(undefined, notDone)).toBe(true);
    expect(statusMeets("gone", notDone)).toBe(true);
    const done = statusMatch(options, ["done"]);
    expect(statusMeets("c", done)).toBe(true);
    expect(statusMeets(undefined, done)).toBe(false);
    expect(statusMeets("a", done)).toBe(false);
  });

  it("fires once per value of the date, again for a new value that is past too", () => {
    const cutoffs = datePassedCutoffs(30, now, "UTC");
    const trigger = { status: null };
    const old = { basis: "2026-08-01T10:00:00.000000Z" };
    expect(datePassedFires(old, trigger, cutoffs, null, null)).toBe(true);
    // Fired for this value already: a restored row, or a check that runs again.
    expect(datePassedFires(old, trigger, cutoffs, null, old.basis)).toBe(false);
    // Edited since, and stale again.
    expect(datePassedFires({ basis: "2026-09-01T10:00:00.000000Z" }, trigger, cutoffs, null, old.basis)).toBe(true);
    // Edited since, not stale yet.
    expect(datePassedFires({ basis: "2026-10-01T10:00:00.000000Z" }, trigger, cutoffs, null, old.basis)).toBe(false);
    // No date, nothing to count from.
    expect(datePassedFires({ basis: null }, trigger, cutoffs, null, null)).toBe(false);
  });

  it("a row that stops meeting the status condition stops firing", () => {
    const cutoffs = datePassedCutoffs(14, now, "UTC");
    const match = statusMatch([{ id: "open", group: "todo" }, { id: "closed", group: "done" }], ["done"]);
    const trigger = { status: { propertyId: "s", groups: ["done" as const] } };
    expect(datePassedFires({ basis: "2026-09-01", status: "closed" }, trigger, cutoffs, match, null)).toBe(true);
    expect(datePassedFires({ basis: "2026-09-01", status: "open" }, trigger, cutoffs, match, null)).toBe(false);
  });

  it("is checked every ten minutes unless set otherwise, never more often than every 10 seconds", () => {
    expect(dateCheckIntervalMs(undefined)).toBe(600_000);
    expect(dateCheckIntervalMs("")).toBe(600_000);
    expect(dateCheckIntervalMs("soon")).toBe(600_000);
    expect(dateCheckIntervalMs("-5")).toBe(600_000);
    expect(dateCheckIntervalMs("60")).toBe(60_000);
    expect(dateCheckIntervalMs("1")).toBe(10_000);
  });

  it("names a date-passed run's event apart", () => {
    expect(runEvent({ created: false, basis: "2026-10-01" })).toBe("row.date_passed");
    expect(runEvent({ created: true, basis: null })).toBe("row.created");
    expect(runEvent({ created: false, basis: null })).toBe("row.updated");
  });
});

describe("trashProblem", () => {
  const of = (...types: string[]) => types.map((type) => ({ type }) as { type: "notify" });
  it("lets moving to the trash come last only, once, and not with an agent", () => {
    expect(trashProblem(of("notify", "webhook"))).toBeNull();
    expect(trashProblem(of("notify", "move_to_trash"))).toBeNull();
    expect(trashProblem(of("move_to_trash"))).toBeNull();
    expect(trashProblem(of("move_to_trash", "notify"))).toBe("trashNotLast");
    expect(trashProblem(of("move_to_trash", "move_to_trash"))).toBe("trashNotLast");
    expect(trashProblem(of("run_agent", "move_to_trash"))).toBe("trashWithAgent");
  });
});

describe("thresholds", () => {
  const below = { comparison: "below" as const, value: 50_000 };
  const above = { comparison: "above" as const, value: 0 };

  it("is past the line only strictly beyond it, and never without a value", () => {
    expect(thresholdMet(49_999.5, below)).toBe(true);
    expect(thresholdMet(50_000, below)).toBe(false);
    expect(thresholdMet(60_000, below)).toBe(false);
    expect(thresholdMet(1, above)).toBe(true);
    expect(thresholdMet(0, above)).toBe(false);
    expect(thresholdMet(null, below)).toBe(false);
    expect(thresholdMet(Number.NaN, above)).toBe(false);
  });

  it("starts once per crossing: down, staying down, back up, down again", () => {
    const values = [60_000, 40_000, 30_000, 45_000, 55_000, 52_000, 20_000, 10_000];
    let before: boolean | null = null;
    const fired: number[] = [];
    for (const value of values) {
      const met = thresholdMet(value, below);
      if (thresholdFires(before, met)) fired.push(value);
      before = met;
    }
    expect(fired).toEqual([40_000, 20_000]);
  });

  it("doesn't take the first check for a crossing", () => {
    expect(thresholdFires(null, true)).toBe(false);
    expect(thresholdFires(null, false)).toBe(false);
    expect(thresholdFires(false, true)).toBe(true);
    expect(thresholdFires(true, true)).toBe(false);
    expect(thresholdFires(true, false)).toBe(false);
  });

  it("keeps averages and medians to two decimals", () => {
    expect(thresholdValue("average", 10 / 3)).toBe(3.33);
    expect(thresholdValue("median", 2.005)).toBe(2.01);
    expect(thresholdValue("sum", 10 / 3)).toBe(10 / 3);
  });

  it("names the run's event", () => {
    expect(runEvent({ created: false, basis: null, origin: "view_threshold" })).toBe("threshold.crossed");
    expect(runEvent({ created: false, basis: null, origin: "button" })).toBe("row.button_clicked");
  });
});

describe("meetings written up", () => {
  const meeting: AutomationTrigger = { type: "meeting_summarized" };

  it("runs about a row, with whoever ended the meeting as its actor", () => {
    expect(hasRow(meeting)).toBe(true);
    expect(hasActor(meeting)).toBe(true);
    expect(hasActor({ type: "date_passed" })).toBe(false);
    expect(hasActor({ type: "schedule" })).toBe(false);
  });

  it("is never started by a row write", () => {
    expect(matchesTrigger(meeting, { created: true, before: {}, after: { a: 1 } })).toBe(false);
    expect(matchesTrigger(meeting, { created: false, before: { a: 1 }, after: { a: 2 } })).toBe(false);
  });

  it("names the run's event", () => {
    expect(runEvent({ created: false, basis: null, origin: "meeting" })).toBe("row.meeting_summarized");
  });
});

describe("an agent step's volume", () => {
  it("reads daily limits and samples", async () => {
    const { parseDailyLimit, parseSample, MAX_AGENT_DAILY_LIMIT } = await import("./automations");
    expect(parseDailyLimit(undefined)).toBeUndefined();
    expect(parseDailyLimit(null)).toBeUndefined();
    expect(parseDailyLimit("")).toBeUndefined();
    expect(parseDailyLimit("5")).toBe(5);
    expect(parseDailyLimit(0)).toBeNull();
    expect(parseDailyLimit(2.5)).toBeNull();
    expect(parseDailyLimit(MAX_AGENT_DAILY_LIMIT + 1)).toBeNull();
    expect(parseSample(100)).toBeUndefined();
    expect(parseSample("25")).toBe(25);
    expect(parseSample(0)).toBeNull();
    expect(parseSample(101)).toBeNull();
  });

  it("keeps the same rows in a sample, about as many as asked", async () => {
    const { inSample } = await import("./automations");
    expect(inSample("a:row-1", 30)).toBe(inSample("a:row-1", 30));
    const keys = Array.from({ length: 2000 }, (_, i) => `automation:row-${i}`);
    const share = keys.filter((k) => inSample(k, 30)).length / keys.length;
    expect(share).toBeGreaterThan(0.25);
    expect(share).toBeLessThan(0.35);
    // A larger sample keeps every row a smaller one has.
    expect(keys.filter((k) => inSample(k, 10)).every((k) => inSample(k, 50))).toBe(true);
    expect(keys.every((k) => !inSample(k, 0))).toBe(true);
  });
});
