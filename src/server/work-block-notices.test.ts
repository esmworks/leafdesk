import { describe, expect, it, vi } from "vitest";
import { encodePushPayload } from "@/lib/push";

vi.mock("@/db", () => ({ db: {} }));

const { blockNoticePayload } = await import("./work-block-notices");

const t = (key: string, values?: Record<string, string | number>) => `${key}${values ? JSON.stringify(values) : ""}`;

describe("a block's start notice", () => {
  const notice = { id: "b1", userId: "u1", workspaceId: "w1", title: "Write the report", minutes: 90, url: "/w/w1/p/p1" };
  it("names the task and its length, opens it and offers Later", () => {
    expect(blockNoticePayload(notice, t)).toEqual({
      title: "Write the report",
      body: 'workBlockStarts{"minutes":90}',
      url: "/w/w1/p/p1",
      tag: "block:b1",
      read: "",
      snooze: "",
      block: "b1",
      later: 'workBlockLater{"minutes":10}',
    });
  });
  it("has a title when the task has none, and no inbox buttons for an older worker", () => {
    const payload = blockNoticePayload({ ...notice, title: "  " }, t);
    expect(payload.title).toBe("workBlockUntitled");
    const json = JSON.parse(encodePushPayload(payload));
    expect([json.read, json.snooze, json.block]).toEqual(["", "", "b1"]);
  });
});
