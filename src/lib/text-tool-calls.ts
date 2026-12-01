/**
 * Tool calls a model wrote as text instead of through the provider's tool calling. Local and
 * OpenAI-compatible models (Ollama, LM Studio, vLLM and the like) sometimes fall back to the markup
 * they were trained on: a `tool_call` tag holding JSON (Qwen, Hermes and others), or `invoke` tags
 * with `parameter` tags inside, often in a `function_calls` wrapper and with a namespace prefix
 * (Anthropic's format). `readTextToolCalls` reads such calls so they run like native ones, and the
 * reply is shown and saved without the markup, even when it stopped partway through a tag.
 * `textToolFilter` does the same to a reply while it streams, holding back what may turn out to be
 * markup. Markup inside fenced code or inline code is left alone, so an answer about the syntax
 * still reads; so is a reply with no call in it, whose tags (named in prose, quoted) stay as written,
 * unless it stopped in the middle of writing a call. `accept` names the tools offered: a call of
 * another is no call. Pure, and scanned without regular expressions that retry runs, since the text
 * comes from a model.
 */

export type TextToolCall = { name: string; arguments: Record<string, unknown> };

/** Which tool names count as calls: those offered. */
export type AcceptCall = (name: string) => boolean;
const ANY: AcceptCall = () => true;

/** The tags this reads, without a namespace prefix. */
const TAGS = ["tool_call", "function_calls", "invoke", "parameter"] as const;
type TagName = (typeof TAGS)[number];

type Tag = { name: TagName; closing: boolean; start: number; end: number; attrs: string };

function isWordChar(c: string) {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "-";
}

/** The tag that starts at `at` (a "<"), when it is one of ours and closes with ">"; else null. */
function tagAt(text: string, at: number): Tag | null {
  let i = at + 1;
  const closing = text[i] === "/";
  if (closing) i++;
  let word = "";
  while (i < text.length && (isWordChar(text[i]) || text[i] === ":")) word += text[i++];
  const name = word.slice(word.lastIndexOf(":") + 1).toLowerCase();
  if (!(TAGS as readonly string[]).includes(name)) return null;
  const next = text[i];
  if (next !== ">" && next !== " " && next !== "\t" && next !== "\n" && next !== "\r" && next !== "/") return null;
  const close = text.indexOf(">", i);
  if (close < 0) return null;
  return { name: name as TagName, closing, start: at, end: close + 1, attrs: text.slice(i, close) };
}

/** The `name` attribute of a tag's attributes, quoted or not. */
function nameAttr(attrs: string): string | null {
  const at = attrs.search(/\bname\s*=/);
  if (at < 0) return null;
  let i = attrs.indexOf("=", at) + 1;
  while (attrs[i] === " ") i++;
  const quote = attrs[i];
  if (quote === '"' || quote === "'") {
    const end = attrs.indexOf(quote, i + 1);
    return end < 0 ? null : attrs.slice(i + 1, end);
  }
  let value = "";
  while (i < attrs.length && attrs[i] !== " " && attrs[i] !== "/") value += attrs[i++];
  return value || null;
}

/** A parameter's value: JSON when it reads as an object, list, number or true/false/null, else the text. */
function parameterValue(raw: string): unknown {
  const text = raw.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed) || /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)$/.test(trimmed)) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Not JSON after all: the text it is.
    }
  }
  return text;
}

/** An object, or a JSON string of one; anything else is no arguments. */
function argumentsOf(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return argumentsOf(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A `tool_call` tag's body: `{"name", "arguments"}` (or `parameters`), possibly fenced as JSON. */
function jsonCall(body: string): TextToolCall | null {
  const text = body.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    const fn = v.function && typeof v.function === "object" ? (v.function as Record<string, unknown>) : v;
    if (typeof fn.name !== "string" || !fn.name.trim()) return null;
    return { name: fn.name.trim(), arguments: argumentsOf(fn.arguments ?? fn.parameters ?? fn.input ?? {}) };
  } catch {
    return null;
  }
}

/** The stretches of `text` outside fenced code blocks (an unclosed one runs to the end) and inline code. */
function outsideCode(text: string): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  let i = 0;
  const atLineStart = (k: number) => k === 0 || text[k - 1] === "\n";
  while (i < text.length) {
    const c = text[i];
    if ((c === "`" || c === "~") && atLineStart(i) && text.startsWith(c.repeat(3), i)) {
      let run = 0;
      while (text[i + run] === c) run++;
      const fence = c.repeat(run);
      out.push([from, i]);
      const lineEnd = text.indexOf("\n", i);
      let close = -1;
      let k = lineEnd < 0 ? -1 : lineEnd + 1;
      while (k >= 0 && k < text.length) {
        if (text.startsWith(fence, k)) {
          close = k;
          break;
        }
        const n = text.indexOf("\n", k);
        k = n < 0 ? -1 : n + 1;
      }
      if (close < 0) return out;
      const after = text.indexOf("\n", close);
      i = after < 0 ? text.length : after + 1;
      from = i;
      continue;
    }
    if (c === "`") {
      let run = 0;
      while (text[i + run] === "`") run++;
      const ticks = "`".repeat(run);
      let close = text.indexOf(ticks, i + run);
      // A run of more backticks isn't this span's end.
      while (close >= 0 && text[close + run] === "`") {
        let more = close;
        while (text[more] === "`") more++;
        close = text.indexOf(ticks, more);
      }
      if (close < 0) {
        i += run;
        continue;
      }
      out.push([from, i]);
      i = close + run;
      from = i;
      continue;
    }
    i++;
  }
  out.push([from, text.length]);
  return out.filter(([a, b]) => b > a);
}

/**
 * Where a tag the text stopped in the middle of starts, at its very end: "<", "</", "<tool_c",
 * "</inv", a namespace prefix alone, or an opening tag of ours still writing its attributes. With
 * `streaming`, any word after a final "<" counts, since it may still become one of ours.
 */
function cutTagStart(text: string, streaming: boolean): number {
  const at = text.lastIndexOf("<");
  if (at < 0 || text.indexOf(">", at) >= 0) return -1;
  let rest = text.slice(at + 1);
  if (rest.startsWith("/")) rest = rest.slice(1);
  let word = "";
  let i = 0;
  while (i < rest.length && (isWordChar(rest[i]) || rest[i] === ":")) word += rest[i++];
  const name = word.slice(word.lastIndexOf(":") + 1).toLowerCase();
  if (i === rest.length) {
    if (streaming) return at;
    // Done: only what could only have become one of ours.
    return name === "" ? (word === "" ? at : -1) : TAGS.some((t) => t.startsWith(name)) ? at : -1;
  }
  const next = rest[i];
  const spaced = next === " " || next === "\t" || next === "\n" || next === "\r";
  return spaced && (TAGS as readonly string[]).includes(name) ? at : -1;
}

type Read = { calls: TextToolCall[]; text: string; cut?: boolean };

/** An invoke element's call: its name and parameters, or null without a name. */
function invokeCall(tag: Tag, body: string): TextToolCall | null {
  const name = nameAttr(tag.attrs)?.trim();
  return name ? { name, arguments: invokeArguments(body) } : null;
}

/**
 * Whether an element that never closes is a call the reply stopped in the middle of (true, or the
 * call itself when a tool_call's JSON is whole and only its closer is missing), rather than a tag
 * named in prose (null): a tool_call followed by nothing or by JSON, an invoke with a name followed
 * by nothing or by its parameters.
 */
function cutOffCall(tag: Tag, rest: string, accept: AcceptCall): TextToolCall | true | null {
  const after = rest.trim();
  if (tag.name === "tool_call") {
    if (!after) return true;
    const call = jsonCall(after);
    if (call) return accept(call.name) ? call : true;
    return after.startsWith("{") ? true : null;
  }
  if (tag.name === "invoke" && nameAttr(tag.attrs)?.trim()) {
    if (!after) return true;
    for (let at = rest.indexOf("<"); at >= 0; at = rest.indexOf("<", at + 1)) {
      if (tagAt(rest, at)?.name === "parameter" || startsParameter(rest, at)) return true;
    }
  }
  return null;
}

/** Whether the "<" at `at` is the text's last tag, unfinished, and may still become a parameter tag. */
function startsParameter(text: string, at: number): boolean {
  if (text.indexOf(">", at) >= 0) return false;
  let word = "";
  for (let i = at + 1; i < text.length && (isWordChar(text[i]) || text[i] === ":"); i++) word += text[i];
  const name = word.slice(word.lastIndexOf(":") + 1).toLowerCase();
  return name.length > 0 && (name.startsWith("parameter") ? name === "parameter" : "parameter".startsWith(name));
}

/**
 * Reads one stretch of text outside code: its calls, and the text without our markup. While
 * streaming, anything of ours not yet a whole call (a wrapper, a closer, an element still open or
 * not a call) holds back the rest (`cut`), since what it turns out to be is known only later.
 */
function readStretch(text: string, streaming: boolean, accept: AcceptCall): Read {
  const calls: TextToolCall[] = [];
  let kept = "";
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      kept += text.slice(i);
      break;
    }
    const tag = tagAt(text, lt);
    if (!tag) {
      kept += text.slice(i, lt + 1);
      i = lt + 1;
      continue;
    }
    kept += text.slice(i, lt);
    if (tag.closing || tag.name === "function_calls") {
      // A wrapper, or a stray closer: the tag alone goes (when the reply turns out to hold a call).
      if (streaming) return { calls, text: kept, cut: true };
      i = tag.end;
      continue;
    }
    // An element: tool_call, invoke or a parameter on its own, up to its own closer.
    const closer = findCloser(text, tag);
    if (closer < 0) {
      if (streaming) return { calls, text: kept, cut: true };
      const call = cutOffCall(tag, text.slice(tag.end), accept);
      if (call) {
        // Cut off before it closed: nothing after it shows.
        if (call !== true) calls.push(call);
        return { calls, text: kept, cut: true };
      }
      // A tag named in prose: it stays as written.
      kept += text.slice(lt, tag.end);
      i = tag.end;
      continue;
    }
    const body = text.slice(tag.end, closer);
    const call = tag.name === "tool_call" ? jsonCall(body) : tag.name === "invoke" ? invokeCall(tag, body) : null;
    if (call && accept(call.name)) calls.push(call);
    else if (streaming) return { calls, text: kept, cut: true };
    i = text.indexOf(">", closer) + 1;
  }
  const cut = cutTagStart(kept, streaming);
  return { calls, text: cut < 0 ? kept : kept.slice(0, cut) };
}

/** Where the closer of `tag`'s element starts, skipping nested elements of the same name; -1 when it never closes. */
function findCloser(text: string, tag: Tag): number {
  let depth = 1;
  let i = tag.end;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) return -1;
    const t = tagAt(text, lt);
    if (t && t.name === tag.name) {
      if (t.closing) {
        depth--;
        if (depth === 0) return lt;
      } else depth++;
      i = t.end;
    } else i = lt + 1;
  }
  return -1;
}

/** The parameters inside an invoke's body, by name. */
function invokeArguments(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  let i = 0;
  while (i < body.length) {
    const lt = body.indexOf("<", i);
    if (lt < 0) break;
    const tag = tagAt(body, lt);
    if (!tag || tag.closing || tag.name !== "parameter") {
      i = lt + 1;
      continue;
    }
    const closer = findCloser(body, tag);
    if (closer < 0) break;
    const name = nameAttr(tag.attrs)?.trim();
    if (name) args[name] = parameterValue(body.slice(tag.end, closer));
    i = body.indexOf(">", closer) + 1;
  }
  return args;
}

/** Whether `text` may hold markup of ours at all; most replies don't, and skip the scan. */
function mayHoldMarkup(text: string) {
  return text.includes("<");
}

function read(text: string, streaming: boolean, accept: AcceptCall): Read {
  if (!mayHoldMarkup(text)) return { calls: [], text };
  const calls: TextToolCall[] = [];
  let out = "";
  let last = 0;
  let cut = false;
  const stretches = outsideCode(text);
  for (let s = 0; s < stretches.length; s++) {
    const [a, b] = stretches[s];
    out += text.slice(last, a);
    const r = readStretch(text.slice(a, b), streaming, accept);
    calls.push(...r.calls);
    out += r.text;
    last = b;
    // A call cut off before it closed hides the rest of the reply, code and all.
    if (r.cut) {
      cut = true;
      break;
    }
  }
  if (!cut) out += text.slice(last);
  if (streaming || calls.length || cut) return { calls, text: out };
  // No call at all: the reply stays as written, but for a tag it stopped in the middle of.
  const end = stretches[stretches.length - 1];
  if (end && end[1] === text.length) {
    const at = cutTagStart(text, false);
    if (at >= end[0]) return { calls, text: text.slice(0, at) };
  }
  return { calls, text };
}

/**
 * The calls a reply wrote as markup, in order, outside code, and the reply without any of that
 * markup: whole calls, wrappers, stray parameters and closers, a call cut off before it closed
 * (with everything after it) and a tag it stopped partway through. Empty text when the markup was
 * all it had.
 */
export function readTextToolCalls(text: string, accept: AcceptCall = ANY): Read {
  const r = read(text, false, accept);
  return { calls: r.calls, text: r.calls.length || r.text !== text ? r.text.replace(/\n{3,}/g, "\n\n").trim() : text };
}

/** The reply without tool-call markup, as `readTextToolCalls` would show it. */
export function withoutTextToolCalls(text: string, accept: AcceptCall = ANY): string {
  return readTextToolCalls(text, accept).text;
}

/**
 * A filter for a reply as it streams: `push` takes each piece and returns the text that may show
 * now, holding back what may still turn out to be markup; `end` returns what the held part comes
 * to once the reply is complete. What it returned is never taken back, so the pieces it gives add up
 * to a prefix of the finished reply's text (before `readTextToolCalls`' final trim).
 */
export function textToolFilter(accept: AcceptCall = ANY) {
  let all = "";
  let shown = "";
  let stuck = false;
  const next = (streaming: boolean) => {
    if (stuck) return "";
    const clean = read(all, streaming, accept).text;
    if (!clean.startsWith(shown)) {
      // Never expected; rather show no more than take back what showed.
      stuck = true;
      return "";
    }
    const add = clean.slice(shown.length);
    shown = clean;
    return add;
  };
  return {
    push(delta: string): string {
      all += delta;
      if (!stuck && !mayHoldMarkup(all)) {
        shown += delta;
        return delta;
      }
      return next(true);
    },
    end(): string {
      return next(false);
    },
  };
}
