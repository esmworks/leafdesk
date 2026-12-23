import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionRow } from "./client";

/**
 * A connection to KolayBi's API, against a fake one in place of the network: the token a key and a
 * channel give, the request each call becomes, and what the model hears of a refusal.
 */
process.env.BETTER_AUTH_SECRET = "test-auth-secret-that-is-long-enough-for-tests";
vi.mock("@/db", () => ({ db: {} }));

const URL_ = "https://ofis-api.kolaybi.com/kolaybi/v1";
type Seen = { method: string; path: string; body: string; type: string | null };
let seen: Seen[] = [];
/** The tokens given so far; only the last is taken. */
let given = 0;
let lose = false;
/** What a call is answered with instead, once signed in. */
let instead: (() => Response) | null = null;
let reach: unknown;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, message: string, data: unknown = []) => json(status, { data, message, description: message, success: false });

async function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const path = String(input).slice(URL_.length + 1);
  const body = typeof init.body === "string" ? init.body : "";
  if (headers.get("channel") !== "acme") return refused(400, "Kanal zorunludur.");
  if (path === "access_token") {
    if (JSON.parse(body).api_key !== "key-1") return refused(400, "API anahtarı geçersiz.");
    return json(200, { data: `token-${++given}` });
  }
  if (headers.get("authorization") !== `Bearer token-${given}`) return refused(401, "Yetkisiz erişim.");
  seen.push({ method: init.method ?? "GET", path, body, type: headers.get("content-type") });
  if (lose) throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
  if (instead) return instead();
  if (init.method === "DELETE") return json(200, { success: true });
  if (path.startsWith("invoices?")) {
    const rows = Array.from({ length: 10 }, (_, i) => ({ document_id: i + 1, description: "x".repeat(1000), due_date: null }));
    return json(200, { data: rows, meta: { last_page: 3 }, success: true });
  }
  if (path === "companies") return json(200, { data: [{ name: "ACME", logo: "iVBOR" }], success: true });
  if (path.endsWith("/map")) return refused(400, "Geçersiz istek.", { vault_id: ["Kasa zorunludur."] });
  return json(200, { data: [], meta: { total: 0 }, success: true });
}
vi.mock("./fetch", async () => ({
  ...(await vi.importActual<typeof import("./fetch")>("./fetch")),
  connectionFetch: (input: string | URL | Request, init?: RequestInit, given?: unknown) => {
    reach = given;
    return fakeFetch(input, init);
  },
}));

const { sealJson } = await import("../secret-box");
const { callConnectionTool, listConnectionTools } = await import("./client");
const { KOLAYBI_TOOLS, kolaybiRequest } = await import("./kolaybi");

let next = 0;
function row(secrets: object = { token: "key-1", channel: "acme" }, kinds: ConnectionRow["kinds"] = {}): ConnectionRow {
  return { id: `kb-${++next}`, url: URL_, authType: "token", secrets: sealJson(secrets), kinds } as ConnectionRow;
}
const tool = (name: string) => KOLAYBI_TOOLS.find((t) => t.name === name)!;
const codeOf = (promise: Promise<unknown>) => promise.then(() => null, (error: { code?: string }) => error.code ?? "other");
const textOf = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;

beforeEach(() => {
  seen = [];
  given = 0;
  lose = false;
  instead = null;
});

describe("KolayBi's API as a connection", () => {
  it("lists its own tools once the key and the channel are taken, reads apart from writes", async () => {
    const tools = await listConnectionTools(row(undefined, { list_products: "write" }));
    expect(tools).toHaveLength(KOLAYBI_TOOLS.length);
    const kind = (name: string) => tools.find((t) => t.name === name)?.kind;
    expect([kind("list_invoices"), kind("send_e_document"), kind("delete_invoice"), kind("list_products")]).toEqual(["read", "write", "write", "write"]);
    expect(await codeOf(listConnectionTools(row({ token: "wrong", channel: "acme" })))).toBe("unauthorized");
    expect(await codeOf(listConnectionTools(row({ token: "key-1", channel: "other" })))).toBe("unauthorized");
    expect(await codeOf(listConnectionTools(row({ token: "key-1" })))).toBe("unauthorized");
  });

  it("asks for a token once, and again when KolayBi no longer takes it", async () => {
    const conn = row();
    await callConnectionTool(conn, "list_online_banks", {});
    await callConnectionTool(conn, "list_online_banks", {});
    expect(given).toBe(1);
    given = 7; // renewed at KolayBi
    expect((await callConnectionTool(conn, "list_online_banks", {})).isError).toBeUndefined();
    expect(given).toBe(8);
  });

  it("gives the answer without what is of no use, and a refusal as the tool's own error", async () => {
    const conn = row();
    expect(JSON.parse(textOf(await callConnectionTool(conn, "get_company", {})))).toEqual({ data: [{ name: "ACME" }] });
    const answer = await callConnectionTool(conn, "map_online_bank_transaction", { transaction_id: "66d0", vault_id: 1 });
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toBe("KolayBi refused: Geçersiz istek. vault_id: Kasa zorunludur.");
    expect(textOf(await callConnectionTool(conn, "list_invoices", { customer: 1 }))).toContain("has no field customer");
    expect(seen.map((s) => s.path)).toEqual(["companies", "online_bank/transactions/66d0/map"]);
  });

  it("ends a long list at a whole row, saying so, with the pages told first", async () => {
    const text = textOf(await callConnectionTool(row(), "list_invoices", {}));
    expect(text.length).toBeLessThan(8_000);
    const { meta, note, data } = JSON.parse(text);
    expect(meta).toEqual({ last_page: 3 });
    expect(data).toHaveLength(7);
    expect(data[0]).not.toHaveProperty("due_date");
    expect(note).toContain("per_page 7");
  });

  it("says a change answered with nothing was done", async () => {
    expect(JSON.parse(textOf(await callConnectionTool(row(), "delete_invoice", { document_id: 18 })))).toEqual({ status: "done" });
  });

  it("doesn't take a page, a gateway's trouble or a redirect for a change that was made", async () => {
    const conn = row();
    const answer = async (name: string, args: object, response: () => Response) => {
      instead = response;
      const result = await callConnectionTool(conn, name, args as Record<string, unknown>);
      expect(result.isError).toBe(true);
      return textOf(result);
    };
    const page = () => new Response("<html>", { status: 200 });
    expect(await answer("send_e_document", { document_id: 18 }, page)).toContain("may have been done");
    expect(await answer("list_invoices", {}, page)).toBe("KolayBi gave an answer that can't be read.");
    const late = await answer("delete_invoice", { document_id: 18 }, () => new Response("<html>", { status: 504 }));
    expect(late).toContain("may have been done");
    expect(late).not.toContain("refused");
    expect(await answer("delete_invoice", { document_id: 18 }, () => new Response(null, { status: 301, headers: { location: "/v2" } }))).toBe("KolayBi refused: KolayBi answered 301");
    expect(reach).toEqual({ stay: true });
    instead = page;
    expect(await codeOf(listConnectionTools(conn))).not.toBeNull();
  });

  it("says a change whose answer was lost may have been made, and never repeats it", async () => {
    const conn = row();
    await callConnectionTool(conn, "list_online_banks", {});
    lose = true;
    seen = [];
    expect(await codeOf(callConnectionTool(conn, "send_e_document", { document_id: 18 }))).toBe("timeout");
    expect(seen).toHaveLength(1);
    expect(await codeOf(callConnectionTool(conn, "list_online_banks", {}))).toBe("unreachable");
  });
});

describe("the request a call becomes", () => {
  it("fills the address, pages a list and sends fields as KolayBi's examples do", () => {
    expect(kolaybiRequest(tool("list_online_bank_transactions"), { bank_id: "64e7", is_mapped: false, page: 2 })).toEqual({
      method: "GET",
      path: "online_bank/banks/64e7/transactions?page=2&per_page=10&is_mapped=0",
    });
    const form = kolaybiRequest(tool("prepare_e_document"), { document_id: 18, vehicle: { trailers: [{ plate_number: "34 A 1" }] } });
    expect(Object.fromEntries(new URLSearchParams(form.body))).toEqual({ document_id: "18", "vehicle[trailers][0][plate_number]": "34 A 1" });
    const map = kolaybiRequest(tool("map_online_bank_transaction"), { transaction_id: "66d0", vault_id: 12, invoices: [{ id: 1, amount: 2.5 }] });
    expect(map).toMatchObject({ method: "POST", path: "online_bank/transactions/66d0/map", contentType: "application/json" });
    expect(JSON.parse(map.body!)).toEqual({ vault_id: 12, invoices: [{ id: 1, amount: 2.5 }] });
    expect(kolaybiRequest(tool("delete_invoice"), { document_id: 18 })).toEqual({ method: "DELETE", path: "invoices/18" });
  });

  it("refuses a missing field and an id that would lead elsewhere", () => {
    for (const id of ["18/../../companies", "18?x=1", "..", "", [18], {}]) {
      expect(() => kolaybiRequest(tool("get_invoice"), { document_id: id }), JSON.stringify(id)).toThrow("document_id");
    }
    expect(() => kolaybiRequest(tool("get_invoice"), {})).toThrow("document_id is needed");
  });

  it("has every address's field among the tool's needed ones", () => {
    expect(new Set(KOLAYBI_TOOLS.map((t) => t.name)).size).toBe(KOLAYBI_TOOLS.length);
    for (const t of KOLAYBI_TOOLS) {
      for (const [, key] of t.path.matchAll(/\{(\w+)\}/g)) expect(t.input.required, t.name).toContain(key);
      for (const key of t.input.required ?? []) expect(t.input.properties, t.name).toHaveProperty(key);
    }
  });
});
