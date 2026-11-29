/**
 * End-to-end check of required properties and AI checks, against the database, with a fake
 * OpenAI-compatible server (src/server/ai/fake-openai.ts): a required value once given can't be
 * emptied; rows made with their values at once (the shared operations MCP, the REST API, the AI chat
 * and agents use, automations) must give it, while rows people add in the app start empty; only
 * value types may be required. An AI check is a select that AI fills in from the row against rules.
 * Creates its own users and workspace and deletes them afterwards.
 *
 *   pnpm tsx scripts/required-values-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Run it with no app
 * server on the same database: the server's workers would take the queued work.
 */
export {};

try {
  process.loadEnvFile();
} catch {}

const { eq, inArray } = await import("drizzle-orm");
const { db } = await import("@/db");
const { automationRun, page, teamspace, user, workspace, workspaceMember } = await import("@/db/schema");
const { registerCollab } = await import("@/server/collab/bridge");
const { createCollab } = await import("@/server/collab/service");
const { createPage } = await import("@/server/pages");
const databases = await import("@/server/databases");
const ops = await import("@/server/operations");
const automations = await import("@/server/automations/manage");
const { flushAutomations } = await import("@/server/automations/run");
const { setAiEnv } = await import("@/server/ai/testing");
const { startFakeOpenAi } = await import("@/server/ai/fake-openai");
const { requestAutofill, setAutofill } = await import("@/server/ai-properties");
const { aiCheckSetup } = await import("@/lib/ai-checks");

const RUN = `required-values-e2e-${Date.now().toString(36)}`;
const { hocuspocus, service } = createCollab();
registerCollab(service);
const fake = await startFakeOpenAi(() => ({ text: "Needs work" }));
setAiEnv({ AI_PROVIDER: "openai-compatible", AI_MODEL: "fake-chat", AI_BASE_URL: fake.baseUrl, AI_WORKSPACE_RATE_LIMIT: "1000", AI_RATE_LIMIT: "1000" });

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

/** The error code a promise fails with ("" when it doesn't fail). */
async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "";
  } catch (error) {
    return String((error as { code?: unknown }).code ?? (error instanceof Error ? error.message : error));
  }
}

const ownerId = `${RUN}-owner`;
const workspaceId = `${RUN}-ws`;

try {
  await db.insert(user).values({ id: ownerId, name: "Owner Olcay", email: `${ownerId}@example.test` });
  await db.insert(workspace).values({ id: workspaceId, name: RUN });
  await db.insert(workspaceMember).values({ workspaceId, userId: ownerId, role: "owner" });
  const [general] = await db.select({ id: teamspace.id }).from(teamspace).where(eq(teamspace.workspaceId, workspaceId));
  const ctx = { userId: ownerId, actor: { userId: ownerId } };

  const memos = await createPage(ctx.actor, { workspaceId, teamspaceId: general.id, kind: "database", title: "Memos" });
  const customer = await databases.addProperty(ownerId, memos.id, { name: "Customer", type: "text" });
  const done = await databases.addProperty(ownerId, memos.id, { name: "Done", type: "checkbox" });
  check((await codeOf(databases.updateProperty(ownerId, done.id, { required: true }))) === "unsupportedType", "a checkbox can't be required: unticked is a value");
  await databases.updateProperty(ownerId, customer.id, { required: true });
  const [stored] = await databases.getProperties(memos.id).then((all) => all.filter((p) => p.id === customer.id));
  check(stored.options.required === true, "a text property is made required");

  // ── Rows made at once must give it ──────────────────────────────────────────────────────────
  check((await codeOf(ops.createDatabaseRow(ctx, { database_id: memos.id, title: "No customer", properties: { Done: true } }))) === "requiredMissing", "a row a tool makes without the required value is refused");
  check((await codeOf(ops.createDatabaseRows(ctx, { database_id: memos.id, rows: [{ title: "A", properties: { Customer: "Acme" } }, { title: "B", properties: { Customer: "  " } }] }))) === "requiredMissing", "a batch with one row missing it is refused whole");
  const made = await ops.createDatabaseRow(ctx, { database_id: memos.id, title: "With customer", properties: { Customer: "Acme" } });
  check(made && typeof made === "object", "a row giving it is made");

  // ── People's rows start empty; a value once given stays ─────────────────────────────────────
  const [blank] = await databases.createRows(ownerId, memos.id, [{ title: "Blank" }]);
  check(Boolean(blank.id), "a row a person adds in the app may start empty");
  await databases.updateRowProperties(ownerId, blank.id, { [customer.id]: "Globex" });
  check((await codeOf(databases.updateRowProperties(ownerId, blank.id, { [customer.id]: "" }))) === "requiredValue", "a required value once given can't be emptied");
  await databases.updateRowProperties(ownerId, blank.id, { [customer.id]: "Initech" });
  const [after] = await db.select({ properties: page.properties }).from(page).where(eq(page.id, blank.id));
  check((after.properties as Record<string, unknown>)[customer.id] === "Initech", "…but can be changed");

  // ── Automations' rows too ───────────────────────────────────────────────────────────────────
  const inbox = await createPage(ctx.actor, { workspaceId, teamspaceId: general.id, kind: "database", title: "Inbox" });
  const auto = await automations.createAutomation(ownerId, inbox.id, {
    name: "File a memo",
    trigger: { type: "row_created" },
    actions: [{ type: "create_row", database: memos.id, title: "{{trigger.title}}", values: {} }],
  });
  await databases.createRows(ownerId, inbox.id, [{ title: "From the inbox" }]);
  await flushAutomations();
  const [stepRun] = await db.select({ steps: automationRun.steps }).from(automationRun).where(eq(automationRun.automationId, auto.id));
  check(stepRun?.steps[0]?.status === "failed" && stepRun.steps[0].code === "requiredMissing", "an automation's new row without it fails its step", stepRun?.steps);

  // ── An AI check ─────────────────────────────────────────────────────────────────────────────
  const setup = aiCheckSetup("Memo check", "Names the problem. Says who it is for.", { pass: "Passes", fail: "Needs work" });
  check(setup.ok, "an AI check is set up from rules");
  const checkProp = await databases.addProperty(ownerId, memos.id, { name: setup.name, type: "select", options: [setup.pass, setup.fail] });
  await setAutofill(ownerId, checkProp.id, setup.config);
  await requestAutofill(ownerId, checkProp.id, [blank.id]);
  let value: unknown;
  for (let i = 0; i < 100 && !value; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [row] = await db.select({ properties: page.properties }).from(page).where(eq(page.id, blank.id));
    value = (row.properties as Record<string, unknown>)[checkProp.id];
  }
  const options = (await databases.getProperties(memos.id)).find((p) => p.id === checkProp.id)?.options.options ?? [];
  check(value === options.find((o) => o.name === "Needs work")?.id, "AI picks the failing option for a row that misses the rules", { value, options });
  const sent = fake.chats.at(-1);
  check(JSON.stringify(sent).includes("Says who it is for."), "the rules go to the model with the row");

  console.log(`\n${passed} checks passed`);
} finally {
  await db.delete(workspace).where(eq(workspace.id, workspaceId));
  await db.delete(user).where(inArray(user.id, [ownerId]));
  await fake.close();
  hocuspocus.closeConnections();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
