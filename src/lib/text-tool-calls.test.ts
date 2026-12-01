import { describe, expect, it } from "vitest";
import { readTextToolCalls, textToolFilter, withoutTextToolCalls } from "./text-tool-calls";

// Tags are built here rather than written out, so the test reads the same as a model's markup.
const open = (name: string, attrs = "") => `<${name}${attrs}>`;
const close = (name: string) => `</${name}>`;
const NS = "antml:";
const invoke = (tool: string, params: Record<string, string>, ns = "") =>
  open(`${ns}invoke`, ` name="${tool}"`) +
  Object.entries(params)
    .map(([k, v]) => `\n${open(`${ns}parameter`, ` name="${k}"`)}${v}${close(`${ns}parameter`)}`)
    .join("") +
  `\n${close(`${ns}invoke`)}`;

describe("readTextToolCalls", () => {
  it("leaves a reply without markup alone", () => {
    const text = "Plain answer with a < sign and <b>bold</b>.";
    expect(readTextToolCalls(text)).toEqual({ calls: [], text });
  });

  it("reads tool_call tags holding JSON", () => {
    const text = `Let me look.\n${open("tool_call")}\n{"name": "search_pages", "arguments": {"query": "budget", "limit": 5}}\n${close("tool_call")}`;
    expect(readTextToolCalls(text)).toEqual({
      calls: [{ name: "search_pages", arguments: { query: "budget", limit: 5 } }],
      text: "Let me look.",
    });
    // Arguments as a JSON string, and the function-call shape some servers echo.
    const shaped = `${open("tool_call")}{"function": {"name": "get_page", "arguments": "{\\"id\\": \\"p1\\"}"}}${close("tool_call")}`;
    expect(readTextToolCalls(shaped).calls).toEqual([{ name: "get_page", arguments: { id: "p1" } }]);
  });

  it("reads invoke and parameter tags, with or without a prefix and a wrapper", () => {
    for (const ns of ["", NS]) {
      const text = `I'll search.\n${open(`${ns}function_calls`)}\n${invoke("web_search", { query: "leafdesk release", count: "3", flags: '{"fresh": true}' }, ns)}\n${close(`${ns}function_calls`)}`;
      expect(readTextToolCalls(text)).toEqual({
        calls: [{ name: "web_search", arguments: { query: "leafdesk release", count: 3, flags: { fresh: true } } }],
        text: "I'll search.",
      });
    }
  });

  it("reads several calls in order", () => {
    const text = `${invoke("a", { x: "1" })}\n${open("tool_call")}{"name":"b","arguments":{}}${close("tool_call")}`;
    expect(readTextToolCalls(text).calls.map((c) => c.name)).toEqual(["a", "b"]);
    expect(readTextToolCalls(text).text).toBe("");
  });

  it("leaves markup inside code alone", () => {
    const fenced = "Write it like this:\n```xml\n" + invoke("web_search", { query: "q" }) + "\n```\nDone.";
    expect(readTextToolCalls(fenced)).toEqual({ calls: [], text: fenced });
    const inline = `The tag is \`${open("tool_call")}\` in Qwen's format.`;
    expect(readTextToolCalls(inline)).toEqual({ calls: [], text: inline });
  });

  it("drops stray parameters and closers beside a call, and a call cut off before it closed", () => {
    const call = invoke("a", { x: "1" });
    expect(withoutTextToolCalls(`Answer.${call}${close("invoke")}${close(`${NS}function_calls`)}`)).toBe("Answer.");
    expect(withoutTextToolCalls(`Answer. ${open("parameter", ' name="note"')}x${close("parameter")}${call}`)).toBe("Answer.");
    expect(readTextToolCalls(`Looking.\n${open("invoke", ' name="web_search"')}\n${open("parameter", ' name="query"')}half`)).toEqual({ calls: [], text: "Looking." });
  });

  it("drops a tag the reply stopped in the middle of", () => {
    for (const end of ["<", "</", "</inv", "<tool_c", `<${NS}inv`, '<invoke name="web_s', `<${NS}parameter name="q`]) {
      expect(withoutTextToolCalls(`Answer.\n${end}`)).toBe("Answer.");
    }
    // What can't become one of ours stays.
    expect(withoutTextToolCalls("a <b")).toBe("a <b");
    expect(withoutTextToolCalls("x < y")).toBe("x < y");
  });

  it("leaves a reply with no call as written: tags named in prose, quoted or stray", () => {
    for (const text of [
      `Wrap each value in a ${open("parameter")} element, then close the list.`,
      `Use ${open("invoke", ' name="x"')} to call a tool, and ${open("tool_call")} in Qwen's format.`,
      `Hi ${open("tool_call")}not json${close("tool_call")} there`,
      `Answer.${close("invoke")}${close(`${NS}function_calls`)}`,
    ]) {
      expect(readTextToolCalls(text)).toEqual({ calls: [], text });
    }
  });

  it("takes only the tools offered as calls", () => {
    const text = `Hm.\n${invoke("delete_everything", { x: "1" })}`;
    const offered = (name: string) => name === "search_pages";
    expect(readTextToolCalls(text, offered)).toEqual({ calls: [], text });
    expect(readTextToolCalls(`${invoke("search_pages", { query: "q" })}`, offered).calls).toEqual([{ name: "search_pages", arguments: { query: "q" } }]);
  });
});

describe("textToolFilter", () => {
  const streamed = (pieces: string[]) => {
    const f = textToolFilter();
    const out = pieces.map((p) => f.push(p));
    return { out, end: f.end(), joined: out.join("") };
  };

  it("passes plain text through as it comes", () => {
    const { out, end } = streamed(["Hel", "lo ", "there"]);
    expect(out).toEqual(["Hel", "lo ", "there"]);
    expect(end).toBe("");
  });

  it("holds back markup and never shows it", () => {
    const text = `Let me check.\n${invoke("web_search", { query: "q" }, NS)}`;
    const pieces = text.match(/[\s\S]{1,3}/g)!;
    const { out, end, joined } = streamed(pieces);
    for (const piece of out) expect(piece).not.toMatch(/invoke|parameter|<\//);
    expect((joined + end).trim()).toBe("Let me check.");
  });

  it("shows held text once it turns out not to be markup", () => {
    const { joined, end } = streamed(["a <", "b>bold</b> and x <", " y"]);
    expect(joined + end).toBe("a <b>bold</b> and x < y");
  });

  it("shows a tag named in prose once the reply ends", () => {
    const text = `Wrap each value in a ${open("parameter")} element, then close the list.`;
    for (const size of [1, 4, 11]) {
      const { joined, end } = streamed(text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g"))!);
      expect(joined + end).toBe(text);
    }
  });

  it("adds up to the finished reply", () => {
    const text = `Intro \`<code>\` ${open("tool_call")}{"name":"x","arguments":{}}${close("tool_call")} after.\n\`\`\`\n${open("tool_call")}kept${close("tool_call")}\n\`\`\``;
    for (const size of [1, 2, 5, 9]) {
      const pieces = text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g"))!;
      const { joined, end } = streamed(pieces);
      expect((joined + end).replace(/\n{3,}/g, "\n\n").trim()).toBe(readTextToolCalls(text).text);
    }
  });
});
