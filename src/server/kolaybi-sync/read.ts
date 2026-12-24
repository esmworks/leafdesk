import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connection } from "@/db/schema";
import { answerJson, answerText, type ToolAnswer } from "@/lib/import/google-docs";
import {
  KOLAYBI_DOCUMENT_TYPES,
  KOLAYBI_PAGE_SIZES,
  kolaybiAccess,
  kolaybiId,
  kolaybiPage,
  MAX_KOLAYBI_RECORDS,
  type KolaybiTable,
  type KolaybiTool,
} from "@/lib/kolaybi-sync";
import { redactError, redactText } from "@/lib/redact";
import { AccessError, requireMembership } from "@/server/access";
import { recordAudit } from "@/server/audit";
import { callConnectionTool, classify, type ConnectionRow } from "@/server/connections/client";
import { inputSummary } from "@/server/connections/tools";
import { JiraError } from "@/server/jira-sync/client";

/**
 * Reading a company's books (lib/kolaybi-sync) through a workspace's KolayBi connection. Each run
 * checks again that the person it runs as may read through it. A list is read page by page and is
 * one line of the audit log, as the person the sync runs as, however many pages it had. An error is
 * a JiraError (the runs record every source alike).
 */

/** Calls KolayBi answers in a minute are 120: past the first few of a reader, they are spaced to stay below. */
const FREE_CALLS = 10;
const CALL_EVERY_MS = 600;

/** The connection a sync reads through, if `userId` may read the books through it now. */
export async function kolaybiConnection(userId: string, connectionId: string): Promise<ConnectionRow> {
  const [row] = connectionId ? await db.select().from(connection).where(eq(connection.id, connectionId)).limit(1) : [];
  if (!row) throw new JiraError("notFound", "The KolayBi connection is gone");
  let role;
  try {
    ({ role } = await requireMembership(userId, row.workspaceId));
  } catch (error) {
    if (error instanceof AccessError) throw new JiraError("accessLost", error.message);
    throw error;
  }
  if (row.status === "needsAuth") throw new JiraError("unauthorized", "The connection needs a new key");
  // A connection that failed its last check may answer again: the run tries again next time.
  if (row.status !== "ready") throw new JiraError("unreachable", "The connection is failing");
  if (!kolaybiAccess(row, role)) throw new JiraError("forbidden", "The connection may not be used for this");
  return row;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What KolayBi, or the network before it, said against a call. */
function refusal(said: string): JiraError {
  const detail = redactText(said).slice(0, 300) || null;
  // A spent limit, or the service closed for a while: the run tries again next time.
  if (/^\W*(http\W*)?(error\W*)?(429|50[0-4])\b|too many|rate.?limit|çok fazla|daha sonra/i.test(said)) return new JiraError("unreachable", "KolayBi couldn't answer now", detail);
  if (/\b403\b|forbidden|insufficient_scope|yetki|izni/i.test(said)) return new JiraError("forbidden", "KolayBi doesn't allow this", detail);
  return new JiraError("badQuery", "KolayBi refused", detail);
}

export type ReadList = {
  items: unknown[];
  /** Every record of the list came: as many different ones as KolayBi counts, none cut off. */
  whole: boolean;
};

/** One run's calls to KolayBi, as `userId` through `row`. */
export class KolaybiReader {
  private calls = 0;
  private last = 0;

  constructor(
    private readonly userId: string,
    private readonly row: ConnectionRow,
    private readonly every = CALL_EVERY_MS,
  ) {}

  private audit(tool: string, args: Record<string, unknown>, error?: string) {
    return recordAudit({
      workspaceId: this.row.workspaceId,
      actorId: this.userId,
      action: "connection.tool_called",
      target: { type: "connection", id: this.row.id, label: this.row.name },
      details: {
        tool,
        kind: "read",
        input: inputSummary(args),
        approvedBy: null,
        outcome: error ? "failed" : "done",
        via: "sync",
        ...(error ? { error: redactText(error).slice(0, 200) } : {}),
      },
    }).catch((e) => console.error("[kolaybi sync] could not record a call", redactError(e)));
  }

  private async ask(tool: KolaybiTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.calls++ >= FREE_CALLS) await pause(Math.max(0, this.last + this.every - Date.now()));
    this.last = Date.now();
    let answer: ToolAnswer;
    try {
      answer = (await callConnectionTool(this.row, tool, args)) as ToolAnswer;
    } catch (error) {
      const failure = classify(error);
      if (failure.code === "unauthorized") throw new JiraError("unauthorized", "KolayBi refused the key");
      if (/\b403\b/.test(failure.message)) throw refusal(failure.message);
      throw new JiraError("unreachable", "KolayBi could not be reached");
    }
    if (answer.isError) throw refusal(answerText(answer).slice(0, 500));
    const json = answerJson(answer);
    if (!json) throw new JiraError("badQuery", "KolayBi's answer couldn't be read");
    return json;
  }

  /** One call, recorded. */
  async call(tool: KolaybiTool, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.recorded(tool, args, () => this.ask(tool, args));
  }

  private async recorded<T>(tool: KolaybiTool, args: Record<string, unknown>, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      await this.audit(tool, args);
      return result;
    } catch (error) {
      if (error instanceof JiraError) await this.audit(tool, args, `${error.code}: ${error.detail ?? error.message}`);
      throw error;
    }
  }

  /** The company the connection's key opens. */
  async company(): Promise<{ id: number; name: string }> {
    const info = await this.call("get_account_info");
    if (typeof info.company_id !== "number") throw new JiraError("badQuery", "KolayBi didn't say whose books these are");
    return { id: info.company_id, name: typeof info.company_name === "string" ? info.company_name.trim() : "" };
  }

  /**
   * A list, page by page. A page KolayBi cut short is asked for again in smaller ones. The newest
   * come first, so a record made meanwhile moves the others on: they come twice, and count once.
   */
  async list(tool: KolaybiTool, args: Record<string, unknown> = {}): Promise<ReadList> {
    return this.recorded(tool, args, async () => {
      const byId = new Map<unknown, unknown>();
      let size = 0;
      let offset = 0;
      let cut = false;
      for (;;) {
        const perPage = KOLAYBI_PAGE_SIZES[size];
        const page = kolaybiPage(await this.ask(tool, { ...args, page: offset / perPage + 1, per_page: perPage }));
        if (!page) throw new JiraError("badQuery", "KolayBi's answer isn't a list");
        if (page.total > MAX_KOLAYBI_RECORDS) throw new JiraError("tooManyIssues", "Too many records");
        if (page.truncated && size < KOLAYBI_PAGE_SIZES.length - 1) {
          size++;
          continue;
        }
        cut ||= page.truncated;
        for (const item of page.items) byId.set(kolaybiId(item) ?? item, item);
        offset += perPage;
        if (!page.items.length || offset >= page.total) return { items: [...byId.values()], whole: !cut && byId.size >= page.total };
      }
    });
  }

  /** Several lists as one: whole when each is. */
  private async lists(tool: KolaybiTool, each: Record<string, unknown>[]): Promise<ReadList> {
    const all: ReadList = { items: [], whole: true };
    for (const args of each) {
      const { items, whole } = await this.list(tool, args);
      for (const item of items) all.items.push(item);
      all.whole &&= whole;
      if (all.items.length > MAX_KOLAYBI_RECORDS) throw new JiraError("tooManyIssues", "Too many records");
    }
    return all;
  }

  associates = () => this.list("list_associates");
  products = () => this.list("list_products");
  vaults = () => this.list("list_vaults");
  /** The invoices and returns `filter` takes, as list_commercial_docs has it. */
  documents = (filter: Record<string, unknown> = {}) =>
    this.lists("list_commercial_docs", KOLAYBI_DOCUMENT_TYPES.map((commercial_doc_type) => ({ commercial_doc_type, ...filter })));
}

/** The lists that are always read whole. */
export const WHOLE_LISTS = { associates: "associates", products: "products", vaults: "vaults" } as const satisfies Partial<Record<KolaybiTable, keyof KolaybiReader>>;
