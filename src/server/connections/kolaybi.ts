/**
 * KolayBi's REST API as a connection. KolayBi's own MCP server sends no official e-documents,
 * deletes nothing and doesn't show the movements of a connected bank; its API does. There is no
 * server to ask for tools, so they are a table (kolaybi-tools.json), one for each address of the
 * API, and Leafdesk makes the request a call stands for. To everything above (what agents may call,
 * the approval a write waits for, the audit log) they are a connection's tools like any other.
 *
 * The API takes a token, given for a key and the company's channel; the channel goes with every
 * request too.
 */
import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { CONNECTION_CALL_TIMEOUT_MS, MAX_TOOL_RESULT_CHARS, type ConnectionTool } from "@/lib/connections";
import { capResponse, connectionFetch, ConnectionFetchError } from "./fetch";
import table from "./kolaybi-tools.json";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type KolaybiTool = {
  name: string;
  title: string;
  description: string;
  method: string;
  path: string;
  input: { type: string; properties: Record<string, unknown>; required?: string[] };
  /** How its fields go, as KolayBi's own examples of that address send them (a form unless said). */
  body?: string;
  /** Fields of the answer of no use to a model, as a logo's bytes. */
  drop?: string[];
  destroys?: boolean;
};
export const KOLAYBI_TOOLS = table as unknown as KolaybiTool[];

export type KolaybiSignIn = { id: string; url: string; key: string; channel: string };

/** KolayBi didn't take the key or the channel (client.ts `classify` knows it by its name). */
export class KolaybiUnauthorized extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** A change was asked for and no answer came: it may have been made (`classify`: a timeout). */
class AnswerLost extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

/** Rows of a page when a call names no number: unpaged, a list comes whole, which can be years of invoices. */
const PER_PAGE = 10;
/** An answer's length, within what a model is given of one. */
const MAX_ANSWER = MAX_TOOL_RESULT_CHARS - 300;
const MAX_TOKENS = 200;

/** Tokens given so far, by connection, with what each was given for: KolayBi gives the same one until the key is renewed. */
const tokens = new Map<string, { given: string; token: string }>();

/** The API's tools, as a connection's tools are listed. */
export function kolaybiTools(): Omit<ConnectionTool, "kind">[] {
  return KOLAYBI_TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.input as unknown as Record<string, unknown>,
    hinted: tool.method === "GET" ? "read" : "write",
  }));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What is wrong with a call's input, told to the model instead of asking KolayBi. */
class InputError extends Error {}

/** Fields as an address or a form carries them: what is inside a list or an object is `outer[inner]`, and a yes or no is 1 or 0. */
function pairs(fields: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  const put = (name: string, value: unknown) => {
    if (value === null || value === undefined) return;
    if (typeof value === "boolean") out.push([name, value ? "1" : "0"]);
    else if (Array.isArray(value)) value.forEach((item, i) => put(`${name}[${i}]`, item));
    else if (isRecord(value)) for (const [key, item] of Object.entries(value)) put(`${name}[${key}]`, item);
    else out.push([name, String(value)]);
  };
  for (const [name, value] of Object.entries(fields)) put(name, value);
  return out;
}

type ApiRequest = { method: string; path: string; body?: string; contentType?: string };

/**
 * The request a call stands for. A field the tool doesn't have is refused rather than passed over: a
 * filter silently dropped would give a list that looks like the answer. An id is letters, digits, `-`
 * and `_`, so it stays one part of the address and leads nowhere else in the API.
 */
export function kolaybiRequest(tool: KolaybiTool, args: Record<string, unknown>): ApiRequest {
  const known = tool.input.properties;
  const given = Object.entries(args).filter(([, value]) => value !== null && value !== undefined);
  const extra = given.find(([key]) => !Object.hasOwn(known, key));
  if (extra) throw new InputError(`${tool.name} has no field ${extra[0]}; it has ${Object.keys(known).join(", ")}`);
  const rest = Object.fromEntries(given);
  const missing = tool.input.required?.find((key) => !Object.hasOwn(rest, key));
  if (missing) throw new InputError(`${missing} is needed`);
  const path = tool.path
    .split("/")
    .map((part) => {
      const key = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!key) return part;
      const value = rest[key];
      delete rest[key];
      const id = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new InputError(`${key} is an id as KolayBi gives it`);
      return id;
    })
    .join("/");
  if (tool.method === "GET") {
    const query = new URLSearchParams(pairs(Object.hasOwn(known, "per_page") ? { page: 1, per_page: PER_PAGE, ...rest } : rest)).toString();
    return { method: "GET", path: query ? `${path}?${query}` : path };
  }
  if (tool.method === "DELETE") return { method: "DELETE", path };
  return tool.body === "json"
    ? { method: tool.method, path, body: JSON.stringify(rest), contentType: "application/json" }
    : { method: tool.method, path, body: new URLSearchParams(pairs(rest)).toString(), contentType: "application/x-www-form-urlencoded" };
}

/** `unread`: something came that is no answer of the API's, as a page of the network's. */
type Answer = { status: number; ok: boolean; body: Json | undefined; unread?: boolean };

async function send(signIn: KolaybiSignIn, request: ApiRequest, token: string | null, signal: AbortSignal | undefined): Promise<Answer> {
  const timeout = AbortSignal.timeout(CONNECTION_CALL_TIMEOUT_MS);
  const headers: Record<string, string> = { Accept: "application/json", Channel: signIn.channel };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (request.contentType) headers["Content-Type"] = request.contentType;
  let response: Response;
  let text: string;
  try {
    // No redirect is followed: it would turn a change into a read that looks done, and take the channel elsewhere.
    response = capResponse(
      await connectionFetch(
        `${signIn.url.replace(/\/+$/, "")}/${request.path}`,
        { method: request.method, headers, body: request.body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout },
        { stay: true },
      ),
    );
    text = await response.text();
  } catch (error) {
    // Only a request that never left is sure to have done nothing.
    const cause = (error as { cause?: { code?: string } }).cause?.code ?? "";
    const neverLeft = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EBLOCKED|UND_ERR_CONNECT_TIMEOUT)$/.test(cause) || error instanceof ConnectionFetchError;
    if (request.method !== "GET" && token && !neverLeft) throw new AnswerLost(`KolayBi's answer was lost: ${(error as Error).message}`);
    throw error;
  }
  try {
    return { status: response.status, ok: response.ok, body: text ? (JSON.parse(text) as Json) : undefined };
  } catch {
    return { status: response.status, ok: response.ok, body: undefined, unread: true };
  }
}

/** Why KolayBi refused, in its own words, with each field it found wrong and what helps. */
function refusal({ status, body }: Answer): string {
  const answer = isRecord(body) ? body : {};
  const words = [answer.message, answer.description].filter((w): w is string => typeof w === "string" && w.trim() !== "");
  const fields = isRecord(answer.data) ? Object.entries(answer.data).map(([field, wrong]) => `${field}: ${Array.isArray(wrong) ? wrong.join(" ") : String(wrong)}`) : [];
  const helps: Record<number, string> = {
    402: "(KolayBi's subscription does not cover it.)",
    403: "(The user whose key this is may not do it in KolayBi.)",
    429: "(Too many requests; try again in a minute.)",
  };
  return [...new Set(words), ...fields, helps[status]].filter(Boolean).join(" ") || `KolayBi answered ${status}`;
}

async function tokenOf(signIn: KolaybiSignIn, fresh: boolean, signal: AbortSignal | undefined): Promise<string> {
  const given = createHash("sha256").update(JSON.stringify([signIn.url, signIn.key, signIn.channel])).digest("hex");
  const kept = tokens.get(signIn.id);
  if (!fresh && kept?.given === given) return kept.token;
  const request = { method: "POST", path: "access_token", body: JSON.stringify({ api_key: signIn.key }), contentType: "application/json" };
  const answer = await send(signIn, request, null, signal);
  const token = isRecord(answer.body) ? answer.body.data : undefined;
  if (!answer.ok || typeof token !== "string" || !token) {
    // Nothing but the key and the channel is in this request, so a refusal is about them.
    if (answer.status >= 400 && answer.status < 500 && answer.status !== 429) throw new KolaybiUnauthorized(refusal(answer));
    throw new Error(`KolayBi gave no token: ${refusal(answer)}`);
  }
  tokens.delete(signIn.id);
  if (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value!);
  tokens.set(signIn.id, { given, token });
  return token;
}

async function ask(signIn: KolaybiSignIn, request: ApiRequest, signal: AbortSignal | undefined): Promise<Answer> {
  let answer = await send(signIn, request, await tokenOf(signIn, false, signal), signal);
  // Refused for its sign-in, the request did nothing, so it is safe to make again with a new token.
  if (answer.status === 401) answer = await send(signIn, request, await tokenOf(signIn, true, signal), signal);
  if (answer.status === 401) throw new KolaybiUnauthorized(refusal(answer));
  return answer;
}

/** Whether KolayBi takes the key and the channel; throws when it doesn't, or can't be reached. */
export async function checkKolaybi(signIn: KolaybiSignIn): Promise<void> {
  await tokenOf(signIn, true, undefined);
  const answer = await ask(signIn, { method: "GET", path: "companies" }, undefined);
  // A key whose user may not read the company still works for what they may.
  if (answer.ok ? answer.unread : answer.status !== 403) throw new Error(refusal(answer));
}

/** Calls one of the API's tools. KolayBi's refusal, or a wrong input, comes back in the result as a tool's own error does. */
export async function callKolaybi(signIn: KolaybiSignIn, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  const said = (text: string, isError = false): CallToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });
  const tool = KOLAYBI_TOOLS.find((t) => t.name === name);
  if (!tool) return said(`No tool ${name}`, true);
  let request: ApiRequest;
  try {
    request = kolaybiRequest(tool, args);
  } catch (error) {
    if (error instanceof InputError) return said(error.message, true);
    throw error;
  }
  const answer = await ask(signIn, request, signal);
  const body = isRecord(answer.body) ? answer.body : {};
  // An answer that can't be read, or a server's own trouble (a gateway's too), doesn't say whether a change was made.
  if ((answer.ok && answer.unread) || (answer.status >= 500 && tool.method !== "GET")) {
    const why = answer.ok ? "KolayBi gave an answer that can't be read." : `KolayBi answered ${answer.status}: ${refusal(answer)}`;
    return said(tool.method === "GET" ? why : `${why} It may have been done: look at the record before trying again.`, true);
  }
  if (!answer.ok || body.success === false) return said(`KolayBi refused: ${refusal(answer)}`, true);
  const { data, meta, message } = body;
  // A change can be answered with nothing but that it worked, which must not read as nothing done.
  const head = { ...(tool.method === "GET" ? {} : { status: "done" }), message, meta };
  for (const row of tool.drop ? (Array.isArray(data) ? data : [data]) : []) if (isRecord(row)) for (const field of tool.drop!) delete row[field];
  // A list too long to be read whole ends at a whole row and says so, rather than being cut in the middle of one.
  if (Array.isArray(data)) {
    const rows = data.map((row) => (isRecord(row) ? Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) : row));
    for (let n = rows.length; n > 0; n--) {
      const note = n < rows.length ? { note: `Only the first ${n} of this page's ${rows.length} rows fit. Ask again with per_page ${n} to read them all, page by page.` } : {};
      const text = JSON.stringify({ ...head, ...note, data: rows.slice(0, n) });
      if (text.length <= MAX_ANSWER) return said(text);
    }
  }
  return said(JSON.stringify({ ...head, data }));
}
