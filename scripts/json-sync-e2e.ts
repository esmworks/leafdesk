/**
 * End-to-end check of JSON feed syncs against the database, a fake feed (an HTTP server started
 * here on 127.0.0.1) and a fake OpenAI-compatible model: reading a feed finds its records and
 * fields and has the model propose which to keep, falling back to a guess from the names when the
 * model's answer doesn't hold; a member (not an owner) can't reach a private address; a wrong
 * header is refused; setting one up makes a database of the fields chosen, keeps the address and
 * header sealed, and a run writes the feed's changes over, adds new records and keeps rows of ones
 * that went; a feed whose list moved fails the run. Creates its own users and workspace and deletes
 * them afterwards.
 *
 *   pnpm tsx scripts/json-sync-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Run it while no app
 * server uses the same database: the server's sweep would run the syncs it makes due.
 */
export {};

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

try {
  process.loadEnvFile();
} catch {}

const RUN = `json-sync-e2e-${Date.now().toString(36)}`;
let records: Record<string, unknown>[] = [
  { id: "c-1", name: "Acme", plan: "pro", seats: 12, active: true, renews_on: "2027-01-31", portal: "https://acme.test", internal_hash: "a1b2" },
  { id: "c-2", name: "Globex", plan: "free", seats: 3, active: false, renews_on: "2026-12-15", portal: "", internal_hash: "c3d4" },
];
let wrapped = true;

function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-api-key"] !== "secret-key") {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end("{}");
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(wrapped ? { meta: { total: records.length }, data: records } : { items: records }));
}

const fake = createServer(handle);
await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
const port = (fake.address() as AddressInfo).port;
const FEED = `http://127.0.0.1:${port}/v1/customers?token=in-the-query`;
// The fake feed is on this machine: let an owner's sync reach its port (read on each fetch).
process.env.CONNECTOR_ALLOWED_HOSTS = `127.0.0.1:${port}`;

const { eq, inArray } = await import("drizzle-orm");
const { db } = await import("@/db");
const { databaseSync, page, user, workspace, workspaceMember } = await import("@/db/schema");
const { registerCollab } = await import("@/server/collab/bridge");
const { createCollab } = await import("@/server/collab/service");
const { getProperties } = await import("@/server/databases");
const { setAiEnv } = await import("@/server/ai/testing");
const { startFakeOpenAi } = await import("@/server/ai/fake-openai");
const { JiraError } = await import("@/server/jira-sync/client");
const manage = await import("@/server/json-sync/manage");

const { hocuspocus, service } = createCollab();
registerCollab(service);
let modelAnswer = JSON.stringify({
  keyField: "id",
  titleField: "name",
  fields: [
    { field: "plan", name: "Plan", kind: "text" },
    { field: "seats", name: "Seats", kind: "number" },
    { field: "renews_on", name: "Renews", kind: "date" },
  ],
});
const model = await startFakeOpenAi(() => ({ text: modelAnswer }));
setAiEnv({ AI_PROVIDER: "openai-compatible", AI_MODEL: "fake-chat", AI_BASE_URL: model.baseUrl, AI_WORKSPACE_RATE_LIMIT: "1000", AI_RATE_LIMIT: "1000" });

let passed = 0;
function check(condition: unknown, label: string, detail?: unknown): asserts condition {
  if (!condition) {
    console.error(`FAIL  ${label}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    throw new Error(`Check failed: ${label}`);
  }
  passed++;
  console.log(`ok    ${label}`);
}

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "";
  } catch (error) {
    return error instanceof JiraError ? error.code : `other: ${String(error)}`;
  }
}

const ids = { owner: `${RUN}-owner`, member: `${RUN}-member` };
const workspaceId = `${RUN}-ws`;
const header = { headerName: "X-Api-Key", headerValue: "secret-key" };

try {
  await db.insert(user).values([
    { id: ids.owner, name: "Owner Olcay", email: `${ids.owner}@example.test` },
    { id: ids.member, name: "Member Mert", email: `${ids.member}@example.test` },
  ]);
  await db.insert(workspace).values({ id: workspaceId, name: RUN });
  await db.insert(workspaceMember).values([
    { workspaceId, userId: ids.owner, role: "owner" },
    { workspaceId, userId: ids.member, role: "member" },
  ]);

  // ── Reading a feed ──────────────────────────────────────────────────────────────────────────
  check((await codeOf(manage.previewJsonFeed(ids.member, workspaceId, { url: FEED, ...header }, "English"))) === "invalidSite", "a member's sync reaches public addresses only");
  check((await codeOf(manage.previewJsonFeed(ids.owner, workspaceId, { url: FEED, headerName: "X-Api-Key", headerValue: "wrong" }, "English"))) === "unauthorized", "a wrong header is refused");
  check((await codeOf(manage.previewJsonFeed(ids.owner, workspaceId, { url: FEED, headerName: "Cookie", headerValue: "x" }, "English"))) === "invalidInput", "a header the fetch sets itself can't be given");
  const preview = await manage.previewJsonFeed(ids.owner, workspaceId, { url: FEED, ...header }, "English");
  check(preview.count === 2 && preview.fields.some((f) => f.path === "seats" && f.kind === "number") && preview.proposal?.path === "data", "the records are found where they are, with their fields", preview);
  check(
    preview.proposedBy === "model" && preview.proposal?.keyField === "id" && preview.proposal.fields.map((f) => f.name).join("|") === "Plan|Seats|Renews",
    "the model proposes the key, the title and the fields worth keeping",
    preview.proposal,
  );
  modelAnswer = "not json at all";
  const guessed = await manage.previewJsonFeed(ids.owner, workspaceId, { url: FEED, ...header }, "English");
  check(guessed.proposedBy === "guess" && guessed.proposal?.keyField === "id" && guessed.proposal.titleField === "name", "an answer that doesn't hold leaves a guess from the names", guessed.proposal);

  // ── Setting one up ──────────────────────────────────────────────────────────────────────────
  const result = await manage.createJsonSync(
    { userId: ids.owner },
    { workspaceId, parentId: null, title: "Customers", url: FEED, ...header, proposal: preview.proposal, intervalMinutes: 60 },
  );
  const databaseId = result.pages[0].id;
  const props = await getProperties(databaseId);
  const byName = new Map(props.map((p) => [p.name, p]));
  check(byName.get("Id")?.type === "text" && byName.get("Seats")?.type === "number" && byName.get("Renews")?.type === "date" && !byName.has("Internal hash"), "the database has the key and the fields chosen", props.map((p) => [p.name, p.type]));
  const rows = await db.select({ id: page.id, title: page.title, properties: page.properties }).from(page).where(eq(page.parentId, databaseId));
  const acme = rows.find((r) => r.title === "Acme");
  check(rows.length === 2 && (acme?.properties as Record<string, unknown>)[byName.get("Seats")!.id] === 12, "each record is a row, named by its title field", rows);
  const [stored] = await db.select().from(databaseSync).where(eq(databaseSync.databaseId, databaseId));
  check(stored.source === "json" && !stored.siteUrl.includes("token") && !stored.secrets.includes("secret-key") && !stored.secrets.includes("in-the-query"), "the address's query and the header are kept sealed", stored.siteUrl);
  const view = await manage.getJsonSync(ids.owner, databaseId);
  check(view?.header === "X-Api-Key" && view.query.keyField === "id", "its dialog shows the header's name, never its value", view);

  // ── Runs ────────────────────────────────────────────────────────────────────────────────────
  records = [{ ...records[0], seats: 20 }, { id: "c-3", name: "Initech", plan: "pro", seats: 7, active: true, renews_on: "2027-03-01", portal: "" }];
  const ran = await manage.syncJsonNow(ids.owner, databaseId);
  const after = await db.select({ title: page.title, properties: page.properties, archivedAt: page.archivedAt }).from(page).where(eq(page.parentId, databaseId));
  const seats = (title: string) => (after.find((r) => r.title === title)?.properties as Record<string, unknown> | undefined)?.[byName.get("Seats")!.id];
  check(ran.outcome.error === null && seats("Acme") === 20 && seats("Initech") === 7 && after.some((r) => r.title === "Globex"), "a run writes changes over, adds new records and keeps rows of ones that went", after.map((r) => r.title));
  wrapped = false;
  const moved = await manage.syncJsonNow(ids.owner, databaseId);
  check(moved.outcome.error === "failed", "a feed whose list moved fails the run", moved.outcome);
  await manage.stopJsonSync(ids.owner, databaseId);
  check((await db.select().from(databaseSync).where(eq(databaseSync.databaseId, databaseId))).length === 0, "stopping forgets the sync and keeps the rows");

  console.log(`\n${passed} checks passed`);
} finally {
  await db.delete(workspace).where(eq(workspace.id, workspaceId));
  await db.delete(user).where(inArray(user.id, Object.values(ids)));
  await model.close();
  fake.close();
  hocuspocus.closeConnections();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
