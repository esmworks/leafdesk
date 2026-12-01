import { describe, expect, it } from "vitest";
import { activityLabel, activityState, shownActivity, sortActivity, type AgentActivityItem } from "./agent-activity";

const none = { chat: null, request: null, schedule: null, mention: null, channel: null, handoff: null, mail: null, rowTitle: null };
const item = (runId: string, state: AgentActivityItem["state"], at: string): AgentActivityItem => ({ runId, agentId: "a", label: runId, state, at, href: "/" });

describe("the agents' Now list", () => {
  it("names a run by what it was asked", () => {
    expect(activityLabel({ ...none, chat: { by: "u", byName: "U", message: "Sum up\nthe   week" } })).toBe("Sum up the week");
    expect(activityLabel({ ...none, mail: { by: "u", byName: "U", subject: "Invoice 12" } })).toBe("Invoice 12");
    expect(activityLabel({ ...none, rowTitle: "Acme" })).toBe("Acme");
    expect(activityLabel(none)).toBe("");
  });
  it("reads states from run statuses", () => {
    expect(["awaiting_approval", "running", "pending", "done", "failed"].map((s) => activityState(s as never))).toEqual(["waiting", "running", "queued", "done", "failed"]);
  });
  it("puts what waits for you first, then the newest of each kind", () => {
    const sorted = sortActivity([
      item("old-done", "done", "2026-12-01T08:00:00Z"),
      item("queued", "queued", "2026-12-01T09:00:00Z"),
      item("new-done", "failed", "2026-12-01T09:30:00Z"),
      item("waiting", "waiting", "2026-12-01T07:00:00Z"),
      item("running", "running", "2026-12-01T09:10:00Z"),
    ]);
    expect(sorted.map((i) => i.runId)).toEqual(["waiting", "running", "queued", "new-done", "old-done"]);
  });
  it("hides what ended before it was cleared, never what still goes", () => {
    const items = [item("done", "done", "2026-12-01T08:00:00Z"), item("later", "done", "2026-12-01T09:00:00Z"), item("running", "running", "2026-12-01T07:00:00Z")];
    expect(shownActivity(items, Date.parse("2026-12-01T08:30:00Z")).map((i) => i.runId)).toEqual(["later", "running"]);
    expect(shownActivity(items, null)).toHaveLength(3);
  });
});
