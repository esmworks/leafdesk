import { describe, expect, it } from "vitest";
import { checkEvalCase, isAgentRunRating, MAX_EVAL_INPUT, parseEvalTarget, parseVerdict, runTaskText, tally } from "./agent-quality";

describe("agent quality", () => {
  it("knows its ratings", () => {
    expect(isAgentRunRating("good")).toBe(true);
    expect(isAgentRunRating("bad")).toBe(true);
    expect(isAgentRunRating("meh")).toBe(false);
  });

  it("reads test targets", () => {
    expect(parseEvalTarget({ kind: "current" })).toEqual({ kind: "current" });
    expect(parseEvalTarget({ kind: "draft", extra: 1 })).toEqual({ kind: "draft" });
    expect(parseEvalTarget({ kind: "version", number: 3 })).toEqual({ kind: "version", number: 3 });
    expect(parseEvalTarget({ kind: "version", number: 0 })).toBeNull();
    expect(parseEvalTarget({ kind: "version", number: "3" })).toBeNull();
    expect(parseEvalTarget("current")).toBeNull();
  });

  it("checks a test", () => {
    expect(checkEvalCase({ name: " A ", input: " Do it ", criteria: "" })).toEqual({ ok: true, value: { name: "A", input: "Do it", criteria: "" } });
    expect(checkEvalCase({ input: "  " })).toEqual({ ok: false, reason: "evalInput" });
    expect(checkEvalCase({ input: "x".repeat(MAX_EVAL_INPUT + 1) })).toEqual({ ok: false, reason: "evalInputLength" });
    expect(checkEvalCase({ input: "x", name: 5 })).toEqual({ ok: true, value: { name: "", input: "x", criteria: "" } });
  });

  it("reads the judge's verdict wherever it sits", () => {
    expect(parseVerdict('{"pass": true, "reason": "Names the customer."}')).toEqual({ pass: true, reason: "Names the customer." });
    expect(parseVerdict('```json\n{"pass": false, "reason": "Too long"}\n```')).toEqual({ pass: false, reason: "Too long" });
    expect(parseVerdict('Here: {"pass": false}')).toEqual({ pass: false, reason: "" });
    expect(parseVerdict('{"pass": "yes"}')).toBeNull();
    expect(parseVerdict("no json")).toBeNull();
    expect(parseVerdict("{broken")).toBeNull();
  });

  it("counts results", () => {
    const r = (verdict: "pass" | "fail" | "unjudged" | "error") => ({ caseId: verdict, name: "", output: "", verdict, reason: "" });
    expect(tally([r("pass"), r("fail"), r("pass")])).toEqual({ passed: 2, judged: true });
    expect(tally([r("pass"), r("unjudged")])).toEqual({ passed: 1, judged: false });
    expect(tally([])).toEqual({ passed: 0, judged: true });
  });

  it("takes a run's task to start a test from", () => {
    const none = { request: null, chat: null, schedule: null, mention: null, channel: null, handoff: null };
    expect(runTaskText(none)).toBe("");
    expect(runTaskText({ ...none, chat: { message: " Write the update " } })).toBe("Write the update");
    expect(runTaskText({ ...none, request: { task: "" }, schedule: { task: "Daily scan" } })).toBe("Daily scan");
  });
});
