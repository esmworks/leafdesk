/**
 * End-to-end check of keeping an agent's work good, against the database, with a fake
 * OpenAI-compatible server (src/server/ai/fake-openai.ts): people rate the runs they see, and
 * those who edit the agent read how its runs were rated; editors write tests, try a draft of its
 * instructions, run the tests on the instructions now, the draft and a saved version (a model
 * judging each answer against its criteria), and publish the draft as a new version.
 * Creates its own users and workspace and deletes them afterwards.
 *
 *   pnpm tsx scripts/agent-quality-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Needs no app server.
 */
export {};

try {
  process.loadEnvFile();
} catch {}

// Imported after .env is loaded: the database client reads DATABASE_URL when it is created.
const { eq, inArray } = await import("drizzle-orm");
const { db } = await import("@/db");
const { agentDraft, agentRun, user, workspace, workspaceAgent, workspaceMember } = await import("@/db/schema");
const { setAiEnv } = await import("@/server/ai/testing");
const { startFakeOpenAi, textOf } = await import("@/server/ai/fake-openai");
const agents = await import("@/server/agents/manage");
const { setAgentShare } = await import("@/server/agents/sharing");
const { agentFeedbackSummary, feedbackOfRuns, rateAgentRun } = await import("@/server/agents/feedback");
const evals = await import("@/server/agents/evals");
const { listAgentVersions } = await import("@/server/agents/versions");
type AgentEvalRunView = import("@/lib/agent-quality").AgentEvalRunView;

const RUN = `agent-quality-e2e-${Date.now().toString(36)}`;

// The answer follows the instructions: a draft that says DRAFT-MARK makes it answer well. The
// judge passes an answer that says GOOD.
const fake = await startFakeOpenAi((request) => {
  const system = textOf(request.messages.find((m) => m.role === "system")?.content ?? "");
  const user = textOf(request.messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
  if (system.startsWith("You check the answer")) {
    const good = /GOOD/.test(user.slice(user.indexOf("The agent's answer:")));
    return { text: JSON.stringify({ pass: good, reason: good ? "Says it." : "Misses it." }) };
  }
  return { text: system.includes("DRAFT-MARK") ? "A GOOD answer." : "A plain answer." };
});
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

/** The AgentError code (and its reason) a promise fails with ("" when it doesn't fail). */
async function codeOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "";
  } catch (error) {
    if (!(error instanceof agents.AgentError)) return `other: ${String(error)}`;
    return error.params.reason ? `${error.code}:${error.params.reason}` : error.code;
  }
}

/** Waits for the newest test run to end. */
async function finished(userId: string, agentId: string): Promise<AgentEvalRunView> {
  for (let i = 0; i < 100; i++) {
    const [latest] = await evals.listAgentEvalRuns(userId, agentId);
    if (latest && latest.status !== "running") return latest;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The test run didn't end");
}

const ids = { owner: `${RUN}-owner`, member: `${RUN}-member`, other: `${RUN}-other` };
const workspaceId = `${RUN}-ws`;

try {
  await db.insert(user).values([
    { id: ids.owner, name: "Owner Olcay", email: `${ids.owner}@example.test` },
    { id: ids.member, name: "Member Mert", email: `${ids.member}@example.test` },
    { id: ids.other, name: "Member Oya", email: `${ids.other}@example.test` },
  ]);
  await db.insert(workspace).values({ id: workspaceId, name: RUN });
  await db.insert(workspaceMember).values([
    { workspaceId, userId: ids.owner, role: "owner" },
    { workspaceId, userId: ids.member, role: "member" },
    { workspaceId, userId: ids.other, role: "member" },
  ]);
  const agent = await agents.createAgent(ids.owner, workspaceId, { name: "Writer", instructions: "Write updates. AGENT-OWN" });
  await setAgentShare(ids.owner, agent.id, { kind: "person", userId: ids.member }, "interact");
  await setAgentShare(ids.owner, agent.id, { kind: "person", userId: ids.other }, "interact");

  // ── Feedback ────────────────────────────────────────────────────────────────────────────────
  const runRow = (requestedBy: string, status: "done" | "running") => ({
    agentId: agent.id,
    workspaceId,
    source: { kind: "request", requestedBy, via: "app" } as never,
    context: {} as never,
    prompt: "Write this week's update",
    status,
  });
  const [mine, others, unfinished] = await db
    .insert(agentRun)
    .values([runRow(ids.member, "done"), runRow(ids.other, "done"), runRow(ids.member, "running")])
    .returning({ id: agentRun.id });

  const rated = await rateAgentRun(ids.member, agent.id, mine.id, "bad", "  It left out the numbers.  ");
  check(rated.mine === "bad" && rated.bad === 1 && rated.note === "It left out the numbers.", "a person rates a run they see, with a note", rated);
  check((await codeOf(rateAgentRun(ids.member, agent.id, others.id, "good", ""))) === "notFound", "someone who only interacts with the agent can't rate another person's run");
  check((await codeOf(rateAgentRun(ids.member, agent.id, unfinished.id, "good", ""))) === "invalid:runUnfinished", "a run still going isn't rated");
  check((await codeOf(rateAgentRun(ids.member, agent.id, mine.id, "meh" as never, ""))) === "invalid:rating", "an unknown rating is refused");
  await rateAgentRun(ids.owner, agent.id, mine.id, "good", "");
  const both = (await feedbackOfRuns(ids.member, [mine.id])).get(mine.id);
  check(both?.good === 1 && both.bad === 1 && both.mine === "bad", "each person has their own rating, and the counts add up", both);
  check((await codeOf(agentFeedbackSummary(ids.member, agent.id))) === "notAllowed", "only those who edit the agent read the summary");
  const summary = await agentFeedbackSummary(ids.owner, agent.id);
  check(summary.good === 1 && summary.bad === 1 && summary.notes.length === 1 && summary.notes[0].note === "It left out the numbers." && summary.notes[0].byName === "Member Mert", "the summary counts ratings and lists notes on bad runs", summary);
  await rateAgentRun(ids.member, agent.id, mine.id, null, "");
  check((await feedbackOfRuns(ids.member, [mine.id])).get(mine.id)?.mine === null, "a rating can be taken back");

  // ── Tests ───────────────────────────────────────────────────────────────────────────────────
  check((await codeOf(evals.listAgentEvalCases(ids.member, agent.id))) === "notAllowed", "tests are for those who edit the agent");
  check((await codeOf(evals.startAgentEvalRun(ids.owner, agent.id, { kind: "current" }))) === "invalid:noEvals", "with no tests there is nothing to run");
  check((await codeOf(evals.saveAgentEvalCase(ids.owner, agent.id, null, { input: "  " }))) === "invalid:evalInput", "a test needs a task");
  const cases = await evals.saveAgentEvalCase(ids.owner, agent.id, null, { name: "Weekly", input: "Write this week's update", criteria: "Says GOOD" });
  await evals.saveAgentEvalCase(ids.owner, agent.id, null, { input: "Summarize the launch" });
  check(cases.length === 1 && cases[0].name === "Weekly", "an editor adds tests", cases);

  const started = await evals.startAgentEvalRun(ids.owner, agent.id, { kind: "current" });
  check(started.status === "running" && started.total === 2, "a test run starts on the instructions now", started);
  check((await codeOf(evals.startAgentEvalRun(ids.owner, agent.id, { kind: "current" }))) === "invalid:evalRunning", "one test run at a time");
  const now = await finished(ids.owner, agent.id);
  const weekly = now.results.find((r) => r.caseId === cases[0].id);
  const launch = now.results.find((r) => r.caseId !== cases[0].id);
  check(
    now.status === "done" && now.passed === 0 && weekly?.verdict === "fail" && weekly.reason === "Misses it." && weekly.output === "A plain answer." && launch?.verdict === "unjudged",
    "the judge fails an answer that misses its criteria; a test without criteria waits for a person",
    now,
  );
  const answered = fake.chats.find((r) => !textOf(r.messages[0]?.content ?? "").startsWith("You check"));
  check(answered && textOf(answered.messages[0].content).includes("AGENT-OWN") && !answered.tools?.length, "a test answers with the agent's instructions and no tools", answered);

  check((await codeOf(evals.startAgentEvalRun(ids.owner, agent.id, { kind: "draft" }))) === "invalid:noDraft", "no draft, no draft run");
  check((await codeOf(evals.saveAgentDraft(ids.member, agent.id, "x"))) === "notAllowed", "only editors keep drafts");
  const draft = await evals.saveAgentDraft(ids.owner, agent.id, "Write updates. DRAFT-MARK");
  check(draft?.instructions === "Write updates. DRAFT-MARK" && draft.byName === "Owner Olcay", "an editor keeps a draft", draft);
  check((await agents.getAgent(ids.owner, agent.id)).instructions === "Write updates. AGENT-OWN", "a draft changes nothing for the agent's runs");
  await evals.startAgentEvalRun(ids.owner, agent.id, { kind: "draft" });
  const onDraft = await finished(ids.owner, agent.id);
  check(onDraft.target.kind === "draft" && onDraft.passed === 1 && onDraft.results.find((r) => r.caseId === cases[0].id)?.verdict === "pass", "the draft passes the test the instructions failed", onDraft);

  const versionsBefore = await listAgentVersions(ids.owner, agent.id);
  await evals.publishAgentDraft(ids.owner, agent.id);
  const published = await agents.getAgent(ids.owner, agent.id);
  const versionsAfter = await listAgentVersions(ids.owner, agent.id);
  const drafts = await db.select().from(agentDraft).where(eq(agentDraft.agentId, agent.id));
  check(
    published.instructions === "Write updates. DRAFT-MARK" && drafts.length === 0 && versionsAfter[0].number > versionsBefore[0].number,
    "publishing makes the draft the instructions, as a new version, and drops it",
    { published: published.instructions, drafts, versionsAfter },
  );
  await evals.startAgentEvalRun(ids.owner, agent.id, { kind: "version", number: versionsBefore[0].number });
  const onOld = await finished(ids.owner, agent.id);
  check(onOld.target.kind === "version" && onOld.passed === 0, "tests run on a saved version answer with its instructions", onOld);
  check((await codeOf(evals.startAgentEvalRun(ids.owner, agent.id, { kind: "version", number: 999 }))) === "versionNotFound", "a version that isn't there can't be tested");

  const left = await evals.deleteAgentEvalCase(ids.owner, agent.id, cases[0].id);
  check(left.length === 1, "an editor deletes a test", left);

  console.log(`\n${passed} checks passed`);
} finally {
  const botUsers = (await db.select({ userId: workspaceAgent.userId }).from(workspaceAgent).where(eq(workspaceAgent.workspaceId, workspaceId))).map((a) => a.userId);
  await db.delete(workspace).where(eq(workspace.id, workspaceId));
  await db.delete(user).where(inArray(user.id, [...Object.values(ids), ...botUsers]));
  await fake.close();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
