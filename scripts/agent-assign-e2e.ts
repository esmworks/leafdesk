/**
 * End-to-end check of assigning rows to agents, against the database and a fake OpenAI-compatible
 * server (src/server/ai/fake-openai.ts): a person property offers the workspace's agents a member
 * may use beside people (not paused ones, not to guests); naming one in a row starts one run of it on
 * that row, held to the member, which may change the row and reads that it was assigned; naming it
 * again while that run waits, keeping or removing the name, an automation's write and AI turned off
 * start none; assigned runs keep a limit of their own, apart from the runs owners ask for. The rows'
 * cards show the agents at work on them (row-work.ts) while their runs wait or work, and the rail's
 * Agents item tells the member who assigned the row (sidebarAgents `working`); the row's activity
 * tells what the agents' runs on it used (rowAgentSpend).
 * Creates its own users and workspace and deletes them afterwards.
 *
 *   pnpm tsx scripts/agent-assign-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Run it with no app
 * server on the same database: the server's workers would take the runs.
 */
export {};

try {
  process.loadEnvFile();
} catch {}

// Imported after .env is loaded: the database client reads DATABASE_URL when it is created.
const { and, eq, inArray, sql } = await import("drizzle-orm");
const { db } = await import("@/db");
const { agentRun, page, teamspace, user, workspace, workspaceAgent, workspaceMember } = await import("@/db/schema");
const { registerCollab } = await import("@/server/collab/bridge");
const { createCollab } = await import("@/server/collab/service");
const { createPage } = await import("@/server/pages");
const { addProperty, createRows, getPeople, getProperties, updateRowProperties } = await import("@/server/databases");
const { asAutomation } = await import("@/server/automations/queue");
const { setAiEnv } = await import("@/server/ai/testing");
const { startFakeOpenAi, textOf } = await import("@/server/ai/fake-openai");
type FakeChatRequest = import("@/server/ai/fake-openai").FakeChatRequest;
const agents = await import("@/server/agents/manage");
const { flushAgentRuns } = await import("@/server/agents/run");
const { setAgentShare } = await import("@/server/agents/sharing");
const { requestAgentRun } = await import("@/server/agents/requests");
const { agentsOnRows, rowAgentSpend } = await import("@/server/agents/row-work");
const { MAX_REQUESTED_RUNS } = await import("@/lib/agents");

const RUN = `agent-assign-e2e-${Date.now().toString(36)}`;

const { hocuspocus, service } = createCollab();
registerCollab(service);
const fake = await startFakeOpenAi();
const AI_ON = { AI_PROVIDER: "openai-compatible", AI_MODEL: "fake-chat", AI_BASE_URL: fake.baseUrl, AI_WORKSPACE_RATE_LIMIT: "1000", AI_RATE_LIMIT: "1000" };
setAiEnv(AI_ON);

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

async function rejects(fn: () => Promise<unknown>): Promise<(Error & { code?: string }) | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    return error as Error & { code?: string };
  }
}

const everything = (request: FakeChatRequest) => request.messages.map((m) => textOf(m.content)).join("\n");

const ids = { owner: `${RUN}-owner`, member: `${RUN}-member`, guest: `${RUN}-guest` };
const userIds = Object.values(ids);
const workspaceId = `${RUN}-ws`;

/** The agent's runs an assignment started on the row. */
const assignedOn = (agentId: string, rowId: string) =>
  db
    .select()
    .from(agentRun)
    .where(and(eq(agentRun.agentId, agentId), sql`${agentRun.source}->>'via' = 'assigned'`, sql`${agentRun.source}->>'rowId' = ${rowId}`));

try {
  await db.insert(user).values([
    { id: ids.owner, name: "Owner Olcay", email: `${ids.owner}@example.test` },
    { id: ids.member, name: "Member Mert", email: `${ids.member}@example.test` },
    { id: ids.guest, name: "Guest Gül", email: `${ids.guest}@example.test` },
  ]);
  await db.insert(workspace).values({ id: workspaceId, name: RUN });
  await db.insert(workspaceMember).values([
    { workspaceId, userId: ids.owner, role: "owner" },
    { workspaceId, userId: ids.member, role: "member" },
    { workspaceId, userId: ids.guest, role: "guest" },
  ]);
  const [general] = await db.select({ id: teamspace.id }).from(teamspace).where(eq(teamspace.workspaceId, workspaceId));
  const tasks = await createPage({ userId: ids.owner }, { workspaceId, teamspaceId: general.id, kind: "database", title: "Tasks" });
  const assignee = await addProperty(ids.owner, tasks.id, { name: "Assignee", type: "person" });
  await addProperty(ids.owner, tasks.id, { name: "Stage", type: "select", options: ["Todo", "Doing", "Done"] });

  const builder = await agents.createAgent(ids.owner, workspaceId, { name: "Builder", icon: "🛠️", instructions: "Do the tasks you are given." });
  const paused = await agents.createAgent(ids.owner, workspaceId, { name: "Sleeper", instructions: "" });
  await agents.setAgentAccess(ids.owner, builder.id, tasks.id, "edit");
  await agents.updateAgent(ids.owner, paused.id, { enabled: false });

  // ── Offered beside people ─────────────────────────────────────────────────────────────────────
  // Every member may talk to a new agent, but only those who may edit it ask it for runs.
  check(!(await getPeople(ids.member, await getProperties(tasks.id))).some((p) => p.id === builder.userId), "an agent the member may only talk to isn't offered to them");
  const unasked = await rejects(async () => {
    const [row] = await createRows(ids.member, tasks.id, [{ title: "Not theirs to give" }]);
    await updateRowProperties(ids.member, row.id, { [assignee.id]: [builder.userId] });
  });
  check(unasked?.code === "invalidPerson", "…nor can they name it", unasked?.message);
  await setAgentShare(ids.owner, builder.id, { kind: "person", userId: ids.member }, "edit");
  const people = await getPeople(ids.member, await getProperties(tasks.id));
  const offered = people.find((p) => p.id === builder.userId);
  check(offered?.isAgent === true && offered.agentIcon === "🛠️" && offered.active, "a person property offers the workspace's agent beside people, marked as an agent", people);
  check(!people.some((p) => p.id === paused.userId), "…not a paused one");
  const pausedNamed = await rejects(async () => {
    const [row] = await createRows(ids.member, tasks.id, [{ title: "For the sleeper" }]);
    await updateRowProperties(ids.member, row.id, { [assignee.id]: [paused.userId] });
  });
  check(pausedNamed?.code === "invalidPerson", "…and a paused one can't be named", pausedNamed?.message);

  // ── Naming it starts its run on the row ───────────────────────────────────────────────────────
  const [row] = await createRows(ids.member, tasks.id, [{ title: "Write the release notes" }]);
  await updateRowProperties(ids.member, row.id, { [assignee.id]: [builder.userId] });
  const [run] = await assignedOn(builder.id, row.id);
  check(
    run?.status === "pending" &&
      run.source.kind === "request" &&
      run.source.via === "assigned" &&
      run.source.requestedBy === ids.member &&
      run.source.databaseId === tasks.id &&
      run.prompt.includes('its "Assignee" property names you'),
    "naming the agent in a row queues its run on that row, as the member's request",
    run,
  );
  await updateRowProperties(ids.member, row.id, { [assignee.id]: [builder.userId, ids.owner] });
  await updateRowProperties(ids.member, row.id, { [assignee.id]: [ids.owner] });
  await updateRowProperties(ids.member, row.id, { [assignee.id]: [ids.owner, builder.userId] });
  check((await assignedOn(builder.id, row.id)).length === 1, "keeping, removing and naming it again while its run waits starts no second run");
  const [other] = await createRows(ids.member, tasks.id, [{ title: "Nobody's" }]);
  const queued = await agentsOnRows(tasks.id, [row.id, other.id]);
  check(
    queued[row.id]?.length === 1 && queued[row.id][0].userId === builder.userId && queued[row.id][0].name === "Builder" && queued[row.id][0].state === "queued" && !queued[other.id],
    "the row's card shows the agent as queued, and no other row shows it",
    queued,
  );
  check(Object.keys(await agentsOnRows(tasks.id, [other.id])).length === 0, "…and only for the rows asked about (those the viewer was given)");
  const sidebarOf = async (userId: string) => (await agents.sidebarAgents(userId, workspaceId)).find((a) => a.id === builder.id);
  const forMember = await sidebarOf(ids.member);
  check(forMember?.working === 1 && forMember.active === 0, "the member's rail shows the agent working for them (their own chats' counts stay apart)", forMember);
  check((await sidebarOf(ids.owner))?.working === 0, "…and not the owner's, who didn't start the run");

  fake.chats.length = 0;
  fake.setChat((request) => {
    const made = request.messages.filter((m) => m.role === "assistant" && m.tool_calls?.length).length;
    if (made === 0) return { toolCalls: [{ name: "update_row", arguments: { row_id: row.id, properties: { Stage: "Doing" } } }] };
    return { text: "Started on the notes." };
  });
  await flushAgentRuns();
  const [after] = await assignedOn(builder.id, row.id);
  check(after?.status === "done", "the run does its work", { status: after?.status, code: after?.code, error: after?.error });
  check(!(await agentsOnRows(tasks.id, [row.id]))[row.id], "once it is done the card no longer shows the agent");
  check((await sidebarOf(ids.member))?.working === 0, "…nor the member's rail");
  const spend = await rowAgentSpend(ids.member, row.id);
  check(spend.days === 30 && spend.agents.length === 1 && spend.agents[0].name === "Builder" && spend.agents[0].runs === 1, "the row's activity tells what the agent's runs on it used", spend);
  check((await rowAgentSpend(ids.member, other.id)).agents.length === 0, "…and nothing for a row it never worked on");
  check((await rowAgentSpend(ids.guest, row.id)).agents.length === 0, "…and nothing to a guest, who can't open the row or use the agent");
  check(everything(fake.chats[0]).includes("Member Mert assigned you the row below") && everything(fake.chats[0]).includes("Write the release notes"), "…reading that the member assigned it the row, and the row", everything(fake.chats[0]).slice(0, 2_000));
  const [moved] = await db.select({ properties: page.properties, updatedBy: page.updatedBy }).from(page).where(eq(page.id, row.id));
  const stage = (await getProperties(tasks.id)).find((p) => p.name === "Stage");
  check(moved.updatedBy === builder.userId && typeof moved.properties[stage!.id] === "string", "…and changes the row as the agent", moved);
  check((await assignedOn(builder.id, row.id)).length === 1, "the agent's own write to the row, still naming it, starts nothing");

  // ── What starts nothing ───────────────────────────────────────────────────────────────────────
  const [byAutomation] = await createRows(ids.member, tasks.id, [{ title: "Named by an automation" }]);
  await asAutomation(() => updateRowProperties(ids.member, byAutomation.id, { [assignee.id]: [builder.userId] }));
  check((await assignedOn(builder.id, byAutomation.id)).length === 0, "an automation's write naming it starts nothing");
  setAiEnv({});
  const [aiOff] = await createRows(ids.member, tasks.id, [{ title: "AI is off" }]);
  await updateRowProperties(ids.member, aiOff.id, { [assignee.id]: [builder.userId] });
  check((await assignedOn(builder.id, aiOff.id)).length === 0, "with AI off, naming it starts nothing and the row keeps the name");
  setAiEnv(AI_ON);
  const guestNamed = await rejects(() => updateRowProperties(ids.guest, aiOff.id, { [assignee.id]: [builder.userId] }));
  check(guestNamed !== null, "a guest can't name an agent", guestNamed?.message);

  // ── A limit of their own ──────────────────────────────────────────────────────────────────────
  const many = await createRows(
    ids.member,
    tasks.id,
    Array.from({ length: MAX_REQUESTED_RUNS + 1 }, (_, i) => ({ title: `Batch ${i}` })),
  );
  for (const r of many) await updateRowProperties(ids.member, r.id, { [assignee.id]: [builder.userId] });
  const waiting = await db
    .select({ id: agentRun.id })
    .from(agentRun)
    .where(and(eq(agentRun.agentId, builder.id), eq(agentRun.status, "pending"), inArray(sql`${agentRun.source}->>'rowId'`, many.map((r) => r.id))));
  check(waiting.length === many.length, "more assigned rows than owners' requests may wait all start their runs", waiting.length);
  const asked = await rejects(() => requestAgentRun(ids.owner, builder.id, { task: "Summarize the tasks", via: "api" }));
  check(asked === null, "…and an owner may still ask the agent for a run while they wait", asked?.message);

  console.log(`\n${passed} checks passed`);
} finally {
  const botUsers = (await db.select({ userId: workspaceAgent.userId }).from(workspaceAgent).where(eq(workspaceAgent.workspaceId, workspaceId))).map((a) => a.userId);
  await db.delete(workspace).where(eq(workspace.id, workspaceId));
  await db.delete(user).where(inArray(user.id, [...userIds, ...botUsers]));
  await fake.close();
  hocuspocus.closeConnections();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
