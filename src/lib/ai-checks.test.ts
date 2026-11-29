import { describe, expect, it } from "vitest";
import { MAX_AUTOFILL_PROMPT } from "./ai";
import { aiCheckSetup, MAX_AI_CHECK_RULES } from "./ai-checks";

describe("AI checks", () => {
  const labels = { pass: "Passes", fail: "Needs work" };

  it("sets up a select that AI fills in from the row and its page, following the row", () => {
    const check = aiCheckSetup(" Memo check ", "Names the problem.\nNames the users.", labels);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.name).toBe("Memo check");
    expect([check.pass, check.fail]).toEqual(["Passes", "Needs work"]);
    expect(check.config).toMatchObject({ mode: "custom", includeBody: true, auto: true });
    expect(check.config.prompt).toContain("Names the users.");
    expect(check.config.prompt).toContain('Answer "Passes"');
    expect(check.config.prompt).toContain('answer "Needs work"');
  });

  it("keeps braces in rules as text, so they read no property", () => {
    const check = aiCheckSetup("", "Mentions {Owner}", labels);
    expect(check.ok && check.config.prompt).toContain("Mentions (Owner)");
    expect(check.ok && check.name).toBe("Passes");
  });

  it("fits the prompt within autofill's limit", () => {
    const check = aiCheckSetup("", "x".repeat(MAX_AI_CHECK_RULES), { pass: "p".repeat(40), fail: "f".repeat(40) });
    expect(check.ok && check.config.prompt!.length).toBeLessThanOrEqual(MAX_AUTOFILL_PROMPT);
    expect(aiCheckSetup("", "x".repeat(MAX_AI_CHECK_RULES + 1), labels)).toEqual({ ok: false, code: "promptTooLong" });
  });

  it("refuses empty rules and labels that can't be told apart", () => {
    expect(aiCheckSetup("", "  ", labels)).toEqual({ ok: false, code: "promptRequired" });
    expect(aiCheckSetup("", "Rule", { pass: "OK", fail: "ok" })).toEqual({ ok: false, code: "noOptions" });
    expect(aiCheckSetup("", "Rule", { pass: "", fail: "No" })).toEqual({ ok: false, code: "noOptions" });
  });
});
