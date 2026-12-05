import { describe, expect, it, vi } from "vitest";
import type { ChatStepRecord } from "@/db/schema";

/**
 * What the AI chat asks about a change, and what "yes, don't ask again" covers: the rest of the
 * answer (`auto`) while nothing from outside the conversation was read; with files attached, or
 * after a connection's, the web's or mail's words, only changes like the one it was said to (the
 * same kind in the same database or page), and the ask says why (eachTimeReason).
 */
const applied = vi.hoisted(() => [] as string[]);
vi.mock("@/server/ai", () => ({
  AiError: class AiError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/server/connected-app", () => ({ withinWorkspace: (_u: string, _w: string, work: () => unknown) => work() }));
vi.mock("@/server/ai-chat-mail", () => ({
  isChatMailTool: (name: string) => name === "sort_mail" || name === "add_mail_rule",
  isChatMailSort: (name: string) => name === "sort_mail",
  isChatMailRule: (name: string) => name === "add_mail_rule",
  // A rule is asked about each time, in every mode.
  prepareMailRule: async (_u: string, _w: string, args: { folder: string }) => ({
    folder: args.folder,
    action: { action: "mailRule", eachTime: true, target: null, title: args.folder, changes: [], content: null },
  }),
  applyMailRule: async (_u: string, rule: { folder: string }) => {
    applied.push(`rule:${rule.folder}`);
    return { content: "Set." };
  },
  MAIL_TOOL_NAMES: { draft: "draft_mail" },
  prepareMailDraft: vi.fn(),
  runChatMailTool: vi.fn(),
  saveMailDraft: vi.fn(),
  // Threads of the person's mail to sort: the folder of the call, and what was applied.
  prepareMailSort: async (_u: string, _w: string, args: { action: string; folder?: string }) => ({
    did: args.action,
    folder: args.folder ?? null,
    action: { action: "sortMail", target: null, title: args.folder ?? null, changes: [], content: null },
  }),
  applyMailSort: async (_u: string, sort: { did: string; folder: string | null }) => {
    applied.push(`sort:${sort.folder ?? sort.did}`);
    return { content: "Sorted." };
  },
}));
vi.mock("@/server/ai-chat-web", () => ({ isChatWebTool: () => false, PLAN_TOOL: { name: "plan" }, runChatWebTool: vi.fn(), runPlan: vi.fn() }));
vi.mock("@/server/ai-memory", () => ({ applyMemory: vi.fn(), MEMORY_TOOL_NAMES: new Set(["remember"]), prepareMemory: vi.fn(), READ_MEMORY_TOOL: { name: "read_memory" }, readChatMemory: vi.fn() }));
vi.mock("@/server/ai-reminders", () => ({
  REMIND_TOOL_NAME: "remind_person",
  LIST_REMINDERS_TOOL_NAME: "list_reminders",
  CHANGE_REMINDER_TOOL_NAME: "change_reminder",
  reminderWhen: vi.fn(),
  setReminder: vi.fn(),
  listReminders: vi.fn(),
  prepareReminderChange: vi.fn(),
  applyReminderChange: vi.fn(),
}));
vi.mock("@/server/ai-more-tools", () => ({
  callMoreTool: vi.fn(),
  FIND_TOOLS: { name: "find_tools" },
  findTools: vi.fn(),
  isDocsAddress: () => false,
  lazyMoreTools: vi.fn(),
  MORE_TOOL_NAMES: new Set(["use_tool"]),
  moreToolStep: vi.fn(),
  pickMoreTool: vi.fn(),
  readDocsTopic: vi.fn(),
}));
vi.mock("@/server/connections/tools", () => ({ chatToolNow: vi.fn(), inputSummary: vi.fn(), runConnectionTool: vi.fn() }));
vi.mock("@/server/ai-tools", () => ({
  WRITE_TOOL_NAMES: new Set(["update_row", "create_page"]),
  ATTACHMENT_WRITE_TOOL_NAMES: new Set(),
  runTool: vi.fn(),
  prepareWrite: async (_ctx: unknown, _w: string, _s: unknown, call: { name: string; arguments: { row_id: string; database_id: string } }) =>
    call.name === "create_page"
      ? {
          // A page at the top of the workspace: no place to hold "changes like this one" to.
          action: { action: "createPage", target: null, title: "New page", changes: [], content: null },
          record: { kind: "write", action: "createPage", targetId: null, title: "New page", changes: [] },
          execute: async () => ({ id: "p1", title: "New page", text: "" }),
        }
      : {
          action: { action: "updateRow", target: { pageId: call.arguments.row_id, workspaceId: "w", title: "Row", icon: null, kind: "row" }, title: null, changes: [], content: null },
          record: { kind: "write", action: "updateRow", targetId: call.arguments.row_id, title: null, changes: [] },
          execute: async () => ({ id: call.arguments.row_id, title: "Row", text: "" }),
          row: { kind: "update_row", databaseId: call.arguments.database_id, rowId: call.arguments.row_id, payload: {}, before: null },
        },
  applyWrite: async (change: { record: { targetId: string } }) => {
    applied.push(change.record.targetId);
    return { content: "Changed." };
  },
}));

const { createChatDispatch } = await import("./chat-dispatch");

function dispatchWith(over: Partial<Parameters<typeof createChatDispatch>[0]> = {}) {
  applied.length = 0;
  return createChatDispatch({
    userId: "u",
    workspaceId: "w",
    conversationId: "c",
    ctx: { userId: "u", actor: { userId: "u", model: true }, timeZone: "UTC" },
    scope: null,
    registry: { sources: [], byKey: new Map() } as never,
    initialMode: "ask",
    mode: "ask",
    autoChanges: true,
    research: false,
    external: null,
    moreTools: { open: vi.fn(), close: vi.fn() } as never,
    web: false,
    mailTools: new Set(),
    remembers: false,
    typed: [],
    timeZone: "UTC",
    extra: {},
    steps: [],
    filesAttached: false,
    ...over,
  });
}

const update = (row: string, database = "db1") => ({ id: `call-${row}`, name: "update_row", arguments: { row_id: row, database_id: database } });
/** A connection's tool answered earlier in the answer: words no one in the conversation wrote. */
const connectionStep: ChatStepRecord = { kind: "connection", connectionId: "cn", connection: "CRM", tool: "search", writes: false, input: "", outcome: "done" };

describe("don't ask again in the AI chat", () => {
  it("turns the rest of the answer auto when nothing from outside was read", async () => {
    const dispatch = dispatchWith();
    const asked = await dispatch.answer(update("r1"), null, 10_000);
    expect("ask" in asked && asked.ask.eachTime).toBeUndefined();
    await dispatch.answer(update("r1"), "always", 10_000);
    expect(dispatch.mode).toBe("auto");
    const next = await dispatch.answer(update("r2"), null, 10_000);
    expect("ask" in next).toBe(false);
    expect(applied).toEqual(["r1", "r2"]);
  });

  it("covers only changes like this one while files are attached to the conversation, and says why", async () => {
    const dispatch = dispatchWith({ filesAttached: true });
    const asked = await dispatch.answer(update("r1"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ eachTimeReason: "files" });
    expect("ask" in asked && asked.ask.eachTime).toBeUndefined();
    await dispatch.answer(update("r1"), "always", 10_000);
    expect(dispatch.mode).toBe("ask");
    expect(dispatch.alike).toEqual(["updateRow:db1"]);
    // Another row of the same database goes through; one in another database is asked about.
    const next = await dispatch.answer(update("r2"), null, 10_000);
    expect("ask" in next).toBe(false);
    const elsewhere = await dispatch.answer(update("r3", "db2"), null, 10_000);
    expect("ask" in elsewhere && elsewhere.ask.eachTimeReason).toBe("files");
    expect(applied).toEqual(["r1", "r2"]);
  });

  it("asks again, saying why, once the answer read a connection's words, in auto mode too", async () => {
    const steps: ChatStepRecord[] = [];
    const dispatch = dispatchWith({ mode: "auto", steps });
    const first = await dispatch.answer(update("r1"), null, 10_000);
    expect("ask" in first).toBe(false);
    steps.push(connectionStep);
    const asked = await dispatch.answer(update("r2"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ eachTimeReason: "outside" });
    expect(dispatch.mode).toBe("ask");
    await dispatch.answer(update("r2"), "always", 10_000);
    expect(dispatch.mode).toBe("ask");
    expect(applied).toEqual(["r1", "r2"]);
  });

  it("offers no 'changes like this one' for a change with no place to hold to", async () => {
    const dispatch = dispatchWith({ filesAttached: true });
    const asked = await dispatch.answer({ id: "c", name: "create_page", arguments: { row_id: "", database_id: "" } }, null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ eachTime: true, eachTimeReason: "files" });
    await dispatch.answer({ id: "c", name: "create_page", arguments: { row_id: "", database_id: "" } }, "always", 10_000);
    expect(dispatch.alike).toEqual([]);
  });

  it("takes the changes covered up again with the run, unless changes without asking were turned off since", async () => {
    const off = dispatchWith({ filesAttached: true, alike: ["updateRow:db1"], autoChanges: false });
    expect("ask" in (await off.answer(update("r8"), null, 10_000))).toBe(true);
    const dispatch = dispatchWith({ filesAttached: true, alike: ["updateRow:db1"] });
    const next = await dispatch.answer(update("r9"), null, 10_000);
    expect("ask" in next).toBe(false);
    expect(applied).toEqual(["r9"]);
  });

  it("leaves the choice out where the workspace turned changes without asking off", async () => {
    const dispatch = dispatchWith({ autoChanges: false });
    const asked = await dispatch.answer(update("r1"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ eachTime: true });
    expect("ask" in asked && asked.ask.eachTimeReason).toBeUndefined();
    await dispatch.answer(update("r1"), "always", 10_000);
    expect(dispatch.mode).toBe("ask");
  });

  it("asks about a further tool's change as about its own, saying why, and never covers one that reaches people", async () => {
    const { callMoreTool, pickMoreTool } = await import("@/server/ai-more-tools");
    const tool = (eachTime: boolean) => ({ name: "archive_page", title: "Archive page", description: "", inputSchema: {}, writes: true, eachTime });
    vi.mocked(pickMoreTool).mockReturnValue({ tool: tool(false), args: {} });
    vi.mocked(callMoreTool).mockResolvedValue({ content: "Done.", isError: false, step: { kind: "tool", tool: "archive_page", title: "Archive page", input: "", outcome: "done" } as never });
    const use = (id: string) => ({ id, name: "use_tool", arguments: { name: "archive_page" } });
    const dispatch = dispatchWith({ steps: [connectionStep] });
    const asked = await dispatch.answer(use("t1"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ action: "tool", eachTime: true, eachTimeReason: "outside" });
    await dispatch.answer(use("t1"), "always", 10_000);
    expect(dispatch.mode).toBe("ask");
    expect("ask" in (await dispatch.answer(use("t2"), null, 10_000))).toBe(true);
    // One that reaches people or runs on its own: asked about each time, with no reason to give.
    vi.mocked(pickMoreTool).mockReturnValue({ tool: tool(true), args: {} });
    const each = await dispatch.answer(use("t3"), null, 10_000);
    expect("ask" in each && each.ask).toMatchObject({ eachTime: true });
    expect("ask" in each && each.ask.eachTimeReason).toBeUndefined();
  });

  it("says why a note about the person is asked about instead of kept at once", async () => {
    const { applyMemory, prepareMemory } = await import("@/server/ai-memory");
    const note = { action: { action: "remember", target: null, title: "Likes tea", changes: [], content: null }, where: null, change: { kind: "remember", text: "Likes tea", category: null, details: null, replaces: null, previous: null } };
    vi.mocked(prepareMemory).mockResolvedValue(note as never);
    vi.mocked(applyMemory).mockResolvedValue({ content: "Kept." });
    const remember = { id: "n1", name: "remember", arguments: { text: "Likes tea" } };
    const own = await dispatchWith({ remembers: true }).answer(remember, null, 10_000);
    expect("ask" in own).toBe(false);
    const asked = await dispatchWith({ remembers: true, filesAttached: true }).answer(remember, null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ action: "remember", eachTime: true, eachTimeReason: "files" });
  });
});

describe("the person's reminders in the AI chat", () => {
  const reminder = { id: "n1", at: new Date("2026-11-10T06:00:00Z"), text: "Call Ayşe", pageId: null, pageTitle: null, by: { own: false, agentName: "Desk helper" } } as const;
  const move = { id: "m1", name: "change_reminder", arguments: { action: "move", reminder_id: "n1", at: "2026-11-11T09:00" } };

  it("lists them as a step, which counts as others' words when an agent set one", async () => {
    const { listReminders } = await import("@/server/ai-reminders");
    vi.mocked(listReminders).mockResolvedValue({ content: "1 reminder", count: 1, others: true });
    const listed = await dispatchWith().answer({ id: "l1", name: "list_reminders", arguments: {} }, null, 10_000);
    expect(listed).toMatchObject({ content: "1 reminder", step: { kind: "reminder", action: "list", results: 1, others: true } });
    // Changes after such a list are asked about again, on Auto too.
    const after = dispatchWith({ mode: "auto", steps: ["step" in listed ? listed.step! : connectionStep] });
    expect("ask" in (await after.answer(update("r1"), null, 10_000))).toBe(true);
  });

  it("asks before moving or cancelling one, each time, with its text and times, and changes nothing when declined", async () => {
    const { applyReminderChange, prepareReminderChange } = await import("@/server/ai-reminders");
    vi.mocked(prepareReminderChange).mockResolvedValue({ action: "move", reminder, at: new Date("2026-11-11T06:00:00Z"), when: "2026-11-11 09:00", was: "2026-11-10 09:00" });
    vi.mocked(applyReminderChange).mockResolvedValue({ content: "Moved." });
    const dispatch = dispatchWith();
    const asked = await dispatch.answer(move, null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ action: "moveReminder", title: "Call Ayşe", content: "2026-11-11 09:00", reminderWas: "2026-11-10 09:00", eachTime: true });
    const declined = await dispatch.answer(move, "decline", 10_000);
    expect(declined).toMatchObject({ step: { kind: "reminder", action: "move", outcome: "declined" } });
    expect(applyReminderChange).not.toHaveBeenCalled();
    const done = await dispatchWith().answer({ ...move, id: "m2" }, "approve", 10_000);
    expect(done).toMatchObject({ content: "Moved.", step: { kind: "reminder", action: "move", text: "Call Ayşe", when: "2026-11-11 09:00", outcome: "done" } });
  });

  it("changes one without asking on Auto, and refuses what doesn't do before anyone is asked", async () => {
    const { applyReminderChange, prepareReminderChange } = await import("@/server/ai-reminders");
    vi.mocked(prepareReminderChange).mockResolvedValue({ action: "cancel", reminder, at: null, when: "2026-11-10 09:00", was: "2026-11-10 09:00" });
    vi.mocked(applyReminderChange).mockResolvedValue({ content: "Cancelled." });
    const cancel = { id: "c1", name: "change_reminder", arguments: { action: "cancel", reminder_id: "n1" } };
    expect(await dispatchWith({ mode: "auto" }).answer(cancel, null, 10_000)).toMatchObject({ content: "Cancelled.", step: { action: "cancel", outcome: "done" } });
    vi.mocked(prepareReminderChange).mockResolvedValue({ content: "There is no reminder still to come with that id.", isError: true });
    expect(await dispatchWith().answer({ ...cancel, id: "c2" }, null, 10_000)).toEqual({ content: "There is no reminder still to come with that id.", isError: true });
  });
});

describe("a planning turn (plan first)", () => {
  const planning = () => dispatchWith({ initialMode: "read", mode: "read", planning: true });

  it("refuses a change the model calls anyway", async () => {
    const out = await planning().answer(update("r1"), null, 10_000);
    expect("ask" in out).toBe(false);
    expect(out).toMatchObject({ isError: true });
    expect(applied).toEqual([]);
  });

  it("refuses reminders, which change things too", async () => {
    const out = await planning().answer({ id: "c1", name: "remind_person", arguments: { text: "x", at: "2030-01-01 09:00" } }, null, 10_000);
    expect(out).toMatchObject({ isError: true });
  });
});

describe("sorting the person's mail in the AI chat", () => {
  const sort = (folder: string) => ({ id: `call-${folder}`, name: "sort_mail", arguments: { query: "from:npm", action: "move", folder } });
  /** The answer searched the person's mail: words no one in the conversation wrote. */
  const searched: ChatStepRecord = { kind: "mail", action: "search", query: "from:npm", results: 15 };

  it("asks about it as a change, and don't ask again then covers the same sort only", async () => {
    const dispatch = dispatchWith({ mailTools: new Set(["sort_mail"]), steps: [searched] });
    const asked = await dispatch.answer(sort("npm"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ action: "sortMail", eachTimeReason: "outside" });
    expect("ask" in asked && asked.ask.eachTime).toBeUndefined();
    await dispatch.answer(sort("npm"), "always", 10_000);
    expect(dispatch.mode).toBe("ask");
    expect("ask" in (await dispatch.answer({ ...sort("npm"), id: "again" }, null, 10_000))).toBe(false);
    expect("ask" in (await dispatch.answer(sort("Clients"), null, 10_000))).toBe(true);
    expect(applied).toEqual(["sort:npm", "sort:npm"]);
  });

  it("asks about archiving or marking each time once outside words were read: they hold to no place", async () => {
    const dispatch = dispatchWith({ mailTools: new Set(["sort_mail"]), steps: [searched] });
    const archive = (id: string) => ({ id, name: "sort_mail", arguments: { query: "from:npm", action: "archive" } });
    const asked = await dispatch.answer(archive("a1"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ eachTime: true, eachTimeReason: "outside" });
    await dispatch.answer(archive("a1"), "always", 10_000);
    expect("ask" in (await dispatch.answer(archive("a2"), null, 10_000))).toBe(true);
  });

  it("sorts nothing where changes are off", async () => {
    const dispatch = dispatchWith({ mailTools: new Set(["sort_mail"]), mode: "read", initialMode: "read" });
    expect(await dispatch.answer(sort("npm"), null, 10_000)).toMatchObject({ isError: true });
    expect(applied).toEqual([]);
  });
});

describe("a folder rule in the AI chat", () => {
  const rule = (id: string) => ({ id, name: "add_mail_rule", arguments: { sender: "support@npmjs.com", folder: "npm" } });

  it("is asked about each time, even after don't ask again and where nothing outside was read", async () => {
    const dispatch = dispatchWith({ mailTools: new Set(["add_mail_rule"]), mode: "auto" });
    const asked = await dispatch.answer(rule("r1"), null, 10_000);
    expect("ask" in asked && asked.ask).toMatchObject({ action: "mailRule", eachTime: true });
    await dispatch.answer(rule("r1"), "always", 10_000);
    expect("ask" in (await dispatch.answer(rule("r2"), null, 10_000))).toBe(true);
    expect(applied).toEqual(["rule:npm"]);
  });

  it("sets nothing where changes are off", async () => {
    const dispatch = dispatchWith({ mailTools: new Set(["add_mail_rule"]), mode: "read", initialMode: "read" });
    expect(await dispatch.answer(rule("r1"), null, 10_000)).toMatchObject({ isError: true });
    expect(applied).toEqual([]);
  });
});
