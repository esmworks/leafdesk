/**
 * End-to-end check of a shared pipeline set up in one step (server/agents/pipeline.ts), against the
 * database: the request database in the team's space with its status, result, requester and board,
 * the agent with the job in its instructions, a new request marked Doing and handed to the agent,
 * and whoever asked told when the agent marks it Done (they follow the row they added); a name or job missing is refused before anything is made.
 * Creates its own users and workspace and deletes them afterwards.
 *
 *   pnpm tsx scripts/agent-pipeline-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Run it with no app
 * server on the same database: the server's workers would take the queued work.
 */
export {};

try {
  process.loadEnvFile();
} catch {}

const { and, eq, inArray, sql } = await import("drizzle-orm");
const { db } = await import("@/db");
const { agentRun, databaseAutomation, databaseView, page, teamspace, user, workspace, workspaceAgent, workspaceMember } = await import("@/db/schema");
const { registerCollab } = await import("@/server/collab/bridge");
const { createCollab } = await import("@/server/collab/service");
const databases = await import("@/server/databases");
const { createPipeline } = await import("@/server/agents/pipeline");
const { getAgent, AgentError } = await import("@/server/agents/manage");
const { flushAutomations } = await import("@/server/automations/run");
const { pendingRowUpdates, rowFollowers } = await import("@/server/row-follow");

const RUN = `agent-pipeline-e2e-${Date.now().toString(36)}`;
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

async function reasonOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "";
  } catch (error) {
    return error instanceof AgentError ? String(error.params.reason ?? error.code) : String(error);
  }
}

const ids = { owner: `${RUN}-owner`, member: `${RUN}-member` };
const workspaceId = `${RUN}-ws`;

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
  const [general] = await db.select({ id: teamspace.id, access: teamspace.access }).from(teamspace).where(eq(teamspace.workspaceId, workspaceId));

  check((await reasonOf(createPipeline(ids.owner, workspaceId, { name: " ", job: "Make decks." }))) === "pipelineName", "a pipeline needs a name");
  check((await reasonOf(createPipeline(ids.owner, workspaceId, { name: "Decks", job: "" }))) === "pipelineJob", "…and a job");
  const before = await db.select({ id: page.id }).from(page).where(eq(page.workspaceId, workspaceId));

  const { agent, databaseId } = await createPipeline(ids.owner, workspaceId, { name: "Slide decks", job: "Make a slide deck in our style. JOB-MARK" }, { locale: "tr" });
  const [database] = await db.select({ teamspaceId: page.teamspaceId, kind: page.kind }).from(page).where(eq(page.id, databaseId));
  check(before.length === 0 && database.kind === "database" && database.teamspaceId === general.id && general.access === "default", "the request database goes in the team's default space", { database, general });
  const props = await databases.getProperties(databaseId);
  const status = props.find((p) => p.type === "status");
  check(
    status?.name === "Durum" && (status.options.options ?? []).map((o) => o.name).join("|") === "Yapılacak|Yapılıyor|İnceleme gerekiyor|Tamamlandı" &&
      props.some((p) => p.type === "text" && p.name === "Sonuç") &&
      props.some((p) => p.type === "created_by" && p.name === "İsteyen"),
    "it has a status, a result and a requester, named in the setter's language",
    props.map((p) => [p.name, p.type]),
  );
  const views = await db.select({ type: databaseView.type, config: databaseView.config }).from(databaseView).where(eq(databaseView.databaseId, databaseId));
  check(views.some((v) => v.type === "board" && (v.config as { groupBy?: string }).groupBy === status.id), "a board shows the requests by status");
  const made = await getAgent(ids.owner, agent.id);
  check(made.instructions.includes("JOB-MARK") && made.instructions.includes("Sonuç") && made.instructions.includes("İnceleme gerekiyor"), "the agent's instructions hold the job and the database's own names", made.instructions);
  const autos = await db.select({ name: databaseAutomation.name }).from(databaseAutomation).where(eq(databaseAutomation.databaseId, databaseId));
  check(autos.length === 1, "one automation hands new requests to the agent", autos);

  // ── A request goes through ──────────────────────────────────────────────────────────────────
  const [request] = await databases.createRows(ids.member, databaseId, [{ title: "Q3 review deck" }]);
  await flushAutomations();
  const doing = status.options.options!.find((o) => o.name === "Yapılıyor")!;
  const [row] = await db.select({ properties: page.properties }).from(page).where(eq(page.id, request.id));
  check((row.properties as Record<string, unknown>)[status.id] === doing.id, "a new request is marked Doing", row.properties);
  const runs = await db.select({ id: agentRun.id }).from(agentRun).where(and(eq(agentRun.agentId, agent.id), sql`${agentRun.source}->>'rowId' = ${request.id}`));
  check(runs.length === 1, "and handed to the agent");

  const done = status.options.options!.find((o) => o.name === "Tamamlandı")!;
  // The agent marks it Done, as its instructions say: an automation on that change wouldn't run.
  const [agentUser] = await db.select({ userId: workspaceAgent.userId }).from(workspaceAgent).where(eq(workspaceAgent.id, agent.id));
  await databases.updateRowProperties(agentUser.userId, request.id, { [status.id]: done.id });
  const told = await pendingRowUpdates([request.id]);
  check(
    told.some((u) => u.actorId === agentUser.userId) && (await rowFollowers(request.id))?.includes(ids.member),
    "whoever asked follows their request and hears when the agent marks it Done",
    told,
  );

  console.log(`\n${passed} checks passed`);
} finally {
  const botUsers = (await db.select({ userId: workspaceAgent.userId }).from(workspaceAgent).where(eq(workspaceAgent.workspaceId, workspaceId))).map((a) => a.userId);
  await db.delete(workspace).where(eq(workspace.id, workspaceId));
  await db.delete(user).where(inArray(user.id, [...Object.values(ids), ...botUsers]));
  hocuspocus.closeConnections();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
