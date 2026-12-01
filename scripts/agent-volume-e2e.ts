/**
 * End-to-end check of a "Run an agent" step's volume, against the database: a daily limit lets the
 * automation start that many of the agent's runs a day and skips the rows past it (`dailyLimit`);
 * a sample runs the agent on that percent of rows, the same rows each time, and skips the others
 * (`sampledOut`). MCP's create_automation takes both, and list_automations shows them.
 * Creates its own users and workspace and deletes them afterwards.
 *
 *   pnpm tsx scripts/agent-volume-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Run it with no app
 * server on the same database: the server's workers would take the queued runs.
 */
export {};

try {
  process.loadEnvFile();
} catch {}

const { and, eq, inArray, sql } = await import("drizzle-orm");
const { db } = await import("@/db");
const { agentRun, automationRun, teamspace, user, workspace, workspaceAgent, workspaceMember } = await import("@/db/schema");
const { registerCollab } = await import("@/server/collab/bridge");
const { createCollab } = await import("@/server/collab/service");
const { createPage } = await import("@/server/pages");
const { createRows } = await import("@/server/databases");
const agents = await import("@/server/agents/manage");
const automations = await import("@/server/automations/manage");
const { flushAutomations } = await import("@/server/automations/run");
const { inSample } = await import("@/lib/automations");

const RUN = `agent-volume-e2e-${Date.now().toString(36)}`;
const { hocuspocus, service } = createCollab();
registerCollab(service);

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

async function rejects(promise: Promise<unknown>) {
  try {
    await promise;
    return false;
  } catch {
    return true;
  }
}

const ownerId = `${RUN}-owner`;
const workspaceId = `${RUN}-ws`;

try {
  await db.insert(user).values({ id: ownerId, name: "Owner Olcay", email: `${ownerId}@example.test` });
  await db.insert(workspace).values({ id: workspaceId, name: RUN });
  await db.insert(workspaceMember).values({ workspaceId, userId: ownerId, role: "owner" });
  const [general] = await db.select({ id: teamspace.id }).from(teamspace).where(eq(teamspace.workspaceId, workspaceId));
  const owner = { userId: ownerId };
  const agent = await agents.createAgent(ownerId, workspaceId, { name: "Replier", instructions: "Reply." });

  // ── A daily limit ───────────────────────────────────────────────────────────────────────────
  const limited = await createPage(owner, { workspaceId, teamspaceId: general.id, kind: "database", title: "Limited" });
  check(
    await rejects(automations.createAutomation(ownerId, limited.id, { name: "Too many", trigger: { type: "row_created" }, actions: [{ type: "run_agent", agent: agent.id, dailyLimit: 0 }] })),
    "a daily limit below 1 is refused",
  );
  const daily = await automations.createAutomation(ownerId, limited.id, {
    name: "Two a day",
    trigger: { type: "row_created" },
    actions: [{ type: "run_agent", agent: agent.id, prompt: "Reply.", dailyLimit: 2 }],
  });
  await createRows(ownerId, limited.id, [{ title: "One" }, { title: "Two" }, { title: "Three" }, { title: "Four" }]);
  await flushAutomations();
  const dailyRuns = await db.select({ id: agentRun.id }).from(agentRun).where(and(eq(agentRun.agentId, agent.id), sql`${agentRun.source}->>'automationId' = ${daily.id}`));
  const dailySteps = (await db.select({ steps: automationRun.steps }).from(automationRun).where(eq(automationRun.automationId, daily.id))).map((r) => r.steps[0]);
  check(dailyRuns.length === 2, "the automation starts only as many of the agent's runs a day as its limit", dailyRuns.length);
  check(
    dailySteps.filter((s) => s.status === "skipped" && s.code === "dailyLimit").length === 2 && dailySteps.filter((s) => s.status === "done").length === 2,
    "the rows past it are skipped as dailyLimit, not failed",
    dailySteps,
  );

  // ── A sample ────────────────────────────────────────────────────────────────────────────────
  const sampled = await createPage(owner, { workspaceId, teamspaceId: general.id, kind: "database", title: "Sampled" });
  const some = await automations.createAutomation(ownerId, sampled.id, {
    name: "A third",
    trigger: { type: "row_created" },
    actions: [{ type: "run_agent", agent: agent.id, prompt: "Reply.", sample: 30 }],
  });
  const rows = await createRows(
    ownerId,
    sampled.id,
    Array.from({ length: 20 }, (_, i) => ({ title: `Row ${i}` })),
  );
  await flushAutomations();
  const expected = rows.filter((r) => inSample(`${some.id}:${r.id}`, 30)).map((r) => r.id).sort();
  const ran = (await db.select({ source: agentRun.source }).from(agentRun).where(sql`${agentRun.source}->>'automationId' = ${some.id}`))
    .map((r) => (r.source as { rowId: string }).rowId)
    .sort();
  check(JSON.stringify(ran) === JSON.stringify(expected) && ran.length > 0 && ran.length < 20, "the agent runs on the rows in the sample, and only those", { ran, expected });
  const sampledSteps = (await db.select({ steps: automationRun.steps }).from(automationRun).where(eq(automationRun.automationId, some.id))).map((r) => r.steps[0]);
  check(sampledSteps.filter((s) => s.code === "sampledOut").length === 20 - expected.length, "the others are skipped as sampledOut", sampledSteps.length);

  // ── Shown back ──────────────────────────────────────────────────────────────────────────────
  const listed = (await automations.listAutomations(ownerId, limited.id)).find((a) => a.id === daily.id);
  const step = listed?.actions[0];
  check(step?.type === "run_agent" && step.dailyLimit === 2 && step.sample === undefined, "the automation keeps its daily limit", step);

  console.log(`\n${passed} checks passed`);
} finally {
  const botUsers = (await db.select({ userId: workspaceAgent.userId }).from(workspaceAgent).where(eq(workspaceAgent.workspaceId, workspaceId))).map((a) => a.userId);
  await db.delete(workspace).where(eq(workspace.id, workspaceId));
  await db.delete(user).where(inArray(user.id, [ownerId, ...botUsers]));
  hocuspocus.closeConnections();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
