import { describe, expect, it } from "vitest";
import { rowAgents, rowAgentState } from "./row-agents";

describe("rowAgentState", () => {
  it("shows runs that haven't ended", () => {
    expect(rowAgentState("running")).toBe("working");
    expect(rowAgentState("pending")).toBe("queued");
    expect(rowAgentState("awaiting_approval")).toBe("waiting");
    expect(rowAgentState("done")).toBeNull();
    expect(rowAgentState("failed")).toBeNull();
  });
});

describe("rowAgents", () => {
  it("keeps one entry per agent, the furthest along, working ones first", () => {
    const shown = rowAgents([
      { userId: "b", name: "Builder", icon: null, status: "pending" },
      { userId: "b", name: "Builder", icon: null, status: "running" },
      { userId: "a", name: "Auditor", icon: "🔎", status: "pending" },
      { userId: "c", name: "Closer", icon: null, status: "done" },
      { userId: "r", name: "Reviewer", icon: null, status: "awaiting_approval" },
    ]);
    expect(shown.map((s) => [s.userId, s.state])).toEqual([
      ["b", "working"],
      ["r", "waiting"],
      ["a", "queued"],
    ]);
  });
});
