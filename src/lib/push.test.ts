import { describe, expect, it } from "vitest";
import { formatIsoDate } from "./mentions";
import { encodePushPayload, isAllowedPushHost, MAX_GONE, MAX_PUSH_PAYLOAD, parsePushSubscription, pushLink, pushPayload, vapidFrom, type PushItem } from "./push";

const b64 = (bytes: number) => Buffer.alloc(bytes, 7).toString("base64url");

describe("vapidFrom", () => {
  const keys = { VAPID_PUBLIC_KEY: b64(65), VAPID_PRIVATE_KEY: b64(32), VAPID_SUBJECT: "mailto:ops@example.com" };

  it("needs all three, with keys of the right size and a mailto: or https: subject", () => {
    expect(vapidFrom(keys)).toEqual({ publicKey: keys.VAPID_PUBLIC_KEY, privateKey: keys.VAPID_PRIVATE_KEY, subject: "mailto:ops@example.com" });
    expect(vapidFrom({ ...keys, VAPID_SUBJECT: "https://leafdesk.example.com" })?.subject).toBe("https://leafdesk.example.com");
    expect(vapidFrom({})).toBeNull();
    expect(vapidFrom({ ...keys, VAPID_PRIVATE_KEY: "" })).toBeNull();
    expect(vapidFrom({ ...keys, VAPID_SUBJECT: "ops@example.com" })).toBeNull();
    expect(vapidFrom({ ...keys, VAPID_SUBJECT: "http://example.com" })).toBeNull();
    expect(vapidFrom({ ...keys, VAPID_PUBLIC_KEY: b64(64) })).toBeNull();
    expect(vapidFrom({ ...keys, VAPID_PRIVATE_KEY: "not base64url!" })).toBeNull();
  });

  it("takes keys with padding or spaces around them", () => {
    expect(vapidFrom({ ...keys, VAPID_PUBLIC_KEY: ` ${keys.VAPID_PUBLIC_KEY}= ` })?.publicKey).toBe(keys.VAPID_PUBLIC_KEY);
  });
});

describe("isAllowedPushHost", () => {
  it("allows a host:port on that port and a bare host on the web's ports only", () => {
    const allowed = ["push", "relay:9000"];
    expect(isAllowedPushHost(new URL("http://push/x"), allowed)).toBe(true);
    expect(isAllowedPushHost(new URL("http://push:8080/x"), allowed)).toBe(true);
    expect(isAllowedPushHost(new URL("http://push:6379/x"), allowed)).toBe(false);
    expect(isAllowedPushHost(new URL("http://relay:9000/x"), allowed)).toBe(true);
    expect(isAllowedPushHost(new URL("http://relay/x"), allowed)).toBe(false);
  });
});

describe("parsePushSubscription", () => {
  const valid = { endpoint: "https://push.example.com/send/abc", p256dh: b64(65), auth: b64(16) };

  it("takes an https endpoint with a P-256 key and a 16-byte secret", () => {
    expect(parsePushSubscription(valid)).toEqual(valid);
  });

  it("refuses anything else", () => {
    expect(parsePushSubscription(null)).toBeNull();
    expect(parsePushSubscription({ ...valid, endpoint: "http://push.example.com/send/abc" })).toBeNull();
    expect(parsePushSubscription({ ...valid, endpoint: "https://user:pw@push.example.com/x" })).toBeNull();
    expect(parsePushSubscription({ ...valid, endpoint: "javascript:alert(1)" })).toBeNull();
    expect(parsePushSubscription({ ...valid, endpoint: `https://push.example.com/${"a".repeat(2100)}` })).toBeNull();
    expect(parsePushSubscription({ ...valid, p256dh: b64(33) })).toBeNull();
    expect(parsePushSubscription({ ...valid, auth: b64(8) })).toBeNull();
    expect(parsePushSubscription({ ...valid, auth: 16 })).toBeNull();
  });

  it("takes plain http only for allowed hosts", () => {
    const local = { ...valid, endpoint: "http://127.0.0.1:8080/push" };
    expect(parsePushSubscription(local)).toBeNull();
    expect(parsePushSubscription(local, ["127.0.0.1:8080"])?.endpoint).toBe("http://127.0.0.1:8080/push");
    expect(parsePushSubscription(local, ["127.0.0.1:9090"])).toBeNull();
  });
});

const texts: Record<string, string> = {
  assignment: "{actor} assigned you to “{property}”",
  pageShared: "{actor} shared this page with you",
  comment: "{actor} commented in a thread you're in",
  mention: "{actor} mentioned you",
  reminder: "Reminder: {date}",
  accessRequest: "{actor} asked for access to this page",
  // The real text picks its words by level (an ICU select), which this stand-in doesn't do.
  accessRequestMore: "{actor} asked for {level} access",
  automation: "Automation “{name}”: {actor} added or changed this row",
  someone: "Someone",
  joinRequestTitle: "Join request",
  joinRequest: "{actor} asked to join",
  inviteRequest: "{actor} asked to invite {email}",
  approvalTitle: "{agent} asks to go ahead",
  approval: "Wants to call “{tool}” on {connection}",
  memoryTitle: "{agent} wants to remember",
  memory: "Proposes {count} notes for its memory",
  reportTitle: "{agent} reports",
  reportDone: "Finished its scheduled run",
  reportFailed: "Its scheduled run didn't finish",
  rowUpdate: "{actor} changed {fields}",
  rowUpdateSome: "{actor} changed this row",
  rowUpdateTitle: "the title",
  rowUpdateBody: "the text",
  untitled: "Untitled",
  snooze: "Snooze 1 hour",
  read: "Mark as read",
  reaction: "{actor} reacted {emoji} to your comment",
  people: "{name} (+{others})",
  aiLimitTitle: "AI spending",
  "aiLimit.near": "Used 80% of its {limit} tokens this month",
  "aiLimit.paused": "Paused: it spent fast on its first day",
  "aiLimit.workspaceReached": "The workspace reached its AI cost limit",
  limitRequestTitle: "Higher limit for {agent}",
  limitRequest: "{actor} asks for {tokens} tokens a month",
  schedulePausedTitle: "{agent}: schedule turned off",
  schedulePausedOwnTitle: "Your scheduled request was turned off",
  // The real text says "time" or "times" (an ICU plural), which this stand-in doesn't do.
  schedulePaused: "It failed {count} times in a row",
  chatWaitingTitle: "Your AI chat is waiting for you",
  chatWaiting: "It needs your answer to go on",
  quizAssigned: "{actor} asked you to take the quiz",
  quizAssignedDue: "{actor} asked you to take the quiz by {date}",
  quizPassed: "{actor} passed the quiz with {score}%",
  quizFailed: "{actor} ran out of attempts at the quiz ({score}%)",
  bookingMade: "{name} booked a time on {date}",
};
const t = (key: string, values: Record<string, string | number> = {}) => texts[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
const date = (iso: string) => `on ${iso}`;

const item = (over: Partial<PushItem>): PushItem => ({
  id: "n1",
  kind: "mention",
  workspaceId: "ws1",
  actorName: "Ayşe",
  pageId: "p1",
  pageTitle: "Roadmap",
  databaseTitle: null,
  propertyName: null,
  reminderDate: null,
  reminderTimeZone: null,
  automationName: null,
  accessRequest: null,
  requestKind: null,
  requestEmail: null,
  approval: null,
  memory: null,
  report: null,
  rowUpdate: null,
  ...over,
});

describe("pushPayload", () => {
  it("says what the inbox says: the page, then who did what", () => {
    expect(pushPayload(item({}), t, date)).toEqual({
      title: "Roadmap",
      body: "Ayşe mentioned you",
      url: "/w/ws1/p/p1",
      tag: "n1",
      read: "Mark as read",
      snooze: "Snooze 1 hour",
    });
    expect(pushPayload(item({ kind: "comment", pageTitle: "  " }), t, date)).toMatchObject({ title: "Untitled", body: "Ayşe commented in a thread you're in" });
    expect(pushPayload(item({ kind: "page_shared", actorName: null }), t, date)?.body).toBe("Someone shared this page with you");
    expect(pushPayload(item({ kind: "reminder", actorName: null, reminderDate: "2026-10-09" }), t, date)?.body).toBe("Reminder: on 2026-10-09");
  });

  it("tells of quizzes asked and finished, opening the page", () => {
    expect(pushPayload(item({ kind: "quiz_assigned" }), t, date)).toMatchObject({ title: "Roadmap", body: "Ayşe asked you to take the quiz", url: "/w/ws1/p/p1" });
    expect(pushPayload(item({ kind: "quiz_assigned", reminderDate: "2026-11-20" }), t, date)?.body).toBe("Ayşe asked you to take the quiz by on 2026-11-20");
    expect(pushPayload(item({ kind: "quiz_finished", automationMessage: "passed:90" }), t, date)?.body).toBe("Ayşe passed the quiz with 90%");
    expect(pushPayload(item({ kind: "quiz_finished", automationMessage: "failed:40" }), t, date)?.body).toBe("Ayşe ran out of attempts at the quiz (40%)");
    expect(pushPayload(item({ kind: "booking_made", automationMessage: "Can", reminderDate: "2026-12-01" }), t, date)?.body).toBe("Can booked a time on on 2026-12-01");
  });

  it("says who reacted with what, not the comment, and opens its thread", () => {
    const reacted = item({ kind: "reaction", threadId: "t1", reaction: { emojis: ["🎉", "👍"], people: [{ name: "Leo" }, { name: "Maya" }] } });
    expect(pushPayload(reacted, t, date)).toMatchObject({ title: "Roadmap", body: "Leo (+1) reacted 🎉 👍 to your comment", url: "/w/ws1/p/p1#comment-t1" });
  });

  it("reads a reminder's time on the clock of the reminder's zone", () => {
    const zoned = (iso: string, timeZone: string) => `on ${formatIsoDate(iso, "en-GB", "medium", timeZone)}`;
    const reminder = (reminderTimeZone: string | null) =>
      pushPayload(item({ kind: "reminder", actorName: null, reminderDate: "2026-10-12T11:30:00.000Z", reminderTimeZone }), t, zoned)?.body;
    expect(reminder("Europe/Istanbul")).toContain("14:30");
    expect(reminder(null)).toContain("11:30");
    expect(reminder("Mars/Olympus")).toContain("11:30");
  });

  it("names the database of a row, and the property of an assignment", () => {
    const row = item({ kind: "assignment", pageTitle: "Fix login", databaseTitle: "Tasks", propertyName: "Owner" });
    expect(pushPayload(row, t, date)).toMatchObject({ title: "Fix login", body: "Ayşe assigned you to “Owner” · Tasks" });
    const automated = item({ kind: "automation", pageTitle: "Fix login", databaseTitle: "", automationName: "Done" });
    expect(pushPayload(automated, t, date)?.body).toBe("Automation “Done”: Ayşe added or changed this row · Untitled");
  });

  it("names a requester without a name by their email", () => {
    const request = item({ kind: "access_request", actorName: null, accessRequest: { requesterEmail: "vera@example.com", level: "view" } });
    expect(pushPayload(request, t, date)?.body).toBe("vera@example.com asked for access to this page");
  });

  it("says what someone who can open the page asks for on top", () => {
    const edit = item({ kind: "access_request", accessRequest: { requesterEmail: "vera@example.com", level: "edit" } });
    expect(pushPayload(edit, t, date)?.body).toBe("Ayşe asked for edit access");
    const comment = item({ kind: "access_request", accessRequest: { requesterEmail: "vera@example.com", level: "comment" } });
    expect(pushPayload(comment, t, date)?.body).toBe("Ayşe asked for comment access");
  });

  it("leads join requests to the members' requests, and agents' calls to the run", () => {
    const join = item({ kind: "join_request", pageId: null, pageTitle: null, requestKind: "invite", requestEmail: "new@example.com" });
    expect(pushPayload(join, t, date)).toEqual({
      title: "Join request",
      body: "Ayşe asked to invite new@example.com",
      url: "/w/ws1/settings?tab=members&view=requests",
      tag: "n1",
      read: "Mark as read",
      snooze: "Snooze 1 hour",
    });
    const approval = { agentId: "a1", runId: "r1", agentName: "Helper", tool: "send_mail", connectionName: "Mail" };
    const call = item({ kind: "agent_approval", pageId: null, pageTitle: null, approval });
    expect(pushPayload(call, t, date)).toEqual({
      title: "Helper asks to go ahead",
      body: "Wants to call “send_mail” on Mail",
      url: "/w/ws1/agents/a1/settings?section=runs&run=r1",
      tag: "n1",
      // It waits only so long: no snoozing, though it can be marked read.
      read: "Mark as read",
      snooze: "",
    });
    // Answered (or ran out of time) before the push went out: nothing to say.
    expect(pushPayload(item({ kind: "agent_approval", pageId: null, approval: null }), t, date)).toBeNull();
  });

  it("leads an agent's proposed notes to its memory, without what they say", () => {
    const notes = item({ kind: "agent_memory", pageId: null, pageTitle: null, memory: { agentId: "a1", agentName: "Helper", count: 2 } });
    expect(pushPayload(notes, t, date)).toEqual({
      title: "Helper wants to remember",
      body: "Proposes 2 notes for its memory",
      url: "/w/ws1/agents/a1/settings?section=memory",
      tag: "n1",
      read: "Mark as read",
      snooze: "Snooze 1 hour",
    });
    // Kept or dismissed before the push went out.
    expect(pushPayload(item({ kind: "agent_memory", pageId: null, memory: null }), t, date)).toBeNull();
  });

  it("leads a scheduled run's report to the run in the agent's chat, without what it says", () => {
    const report = { agentId: "a1", runId: "r1", agentName: "Board keeper", status: "done" };
    expect(pushPayload(item({ kind: "agent_report", pageId: null, pageTitle: null, report }), t, date)).toEqual({
      title: "Board keeper reports",
      body: "Finished its scheduled run",
      url: "/w/ws1/agents/a1?run=r1",
      tag: "n1",
      read: "Mark as read",
      snooze: "Snooze 1 hour",
    });
    expect(pushPayload(item({ kind: "agent_report", pageId: null, report: { ...report, status: "failed" } }), t, date)?.body).toBe("Its scheduled run didn't finish");
    expect(pushPayload(item({ kind: "agent_report", pageId: null, report: null }), t, date)).toBeNull();
  });

  it("tells about AI limits: an agent's by its name, the workspace's on its own", () => {
    const agent = { id: "a1", name: "Board keeper", limit: 1000 };
    expect(pushPayload(item({ kind: "ai_limit", pageId: null, pageTitle: null, aiLimit: { notice: "near", agent } }), t, date)).toMatchObject({
      title: "Board keeper",
      body: "Used 80% of its 1000 tokens this month",
      url: "/w/ws1/agents/a1/settings?section=advanced",
    });
    expect(pushPayload(item({ kind: "ai_limit", pageId: null, aiLimit: { notice: "reached", agent: null } }), t, date)).toMatchObject({
      title: "AI spending",
      body: "The workspace reached its AI cost limit",
      url: "/w/ws1/settings?tab=aiUsage",
    });
    expect(pushPayload(item({ kind: "ai_limit", pageId: null, aiLimit: null }), t, date)).toBeNull();
  });

  it("tells whoever set a schedule that it turned itself off, without its task", () => {
    const agentOne = { task: "Sum up the board", agentId: "a1", agentName: "Board keeper", own: false, failures: 10 };
    expect(pushPayload(item({ kind: "schedule_paused", pageId: null, schedulePaused: agentOne }), t, date)).toMatchObject({
      title: "Board keeper: schedule turned off",
      body: "It failed 10 times in a row",
      url: "/w/ws1/agents/a1",
    });
    const own = { task: "What changed today?", agentId: null, agentName: null, own: true, failures: 10 };
    expect(pushPayload(item({ kind: "schedule_paused", pageId: null, schedulePaused: own }), t, date)).toMatchObject({
      title: "Your scheduled request was turned off",
      url: "/w/ws1/ai",
    });
    expect(JSON.stringify(pushPayload(item({ kind: "schedule_paused", pageId: null, schedulePaused: own }), t, date))).not.toContain("What changed");
  });

  it("tells the person their AI chat waits, opening the conversation, without what it asks or what they asked", () => {
    const chatWaiting = { conversationId: "c 1", title: "Move the launch to Friday" };
    const payload = pushPayload(item({ kind: "ai_chat_waiting", pageId: null, pageTitle: null, actorName: null, chatWaiting }), t, date);
    expect(payload).toMatchObject({ title: "Your AI chat is waiting for you", body: "It needs your answer to go on", url: "/w/ws1/ai?c=c%201" });
    expect(JSON.stringify(payload)).not.toContain("launch");
    // It no longer waits: nothing is sent.
    expect(pushPayload(item({ kind: "ai_chat_waiting", pageId: null, chatWaiting: null }), t, date)).toBeNull();
  });

  it("asks owners about a higher limit while the request waits", () => {
    const limitRequest = { agentId: "a1", agentName: "Board keeper", tokens: 5000 };
    expect(pushPayload(item({ kind: "agent_limit_request", pageId: null, limitRequest }), t, date)).toMatchObject({
      title: "Higher limit for Board keeper",
      body: "Ayşe asks for 5000 tokens a month",
      url: "/w/ws1/agents/a1/settings?section=advanced",
    });
    expect(pushPayload(item({ kind: "agent_limit_request", pageId: null, limitRequest: null }), t, date)).toBeNull();
  });

  it("names what changed in a followed row, never what to", () => {
    const rowUpdate = { changes: [{ property: { name: "Status" } }, { property: null }], body: true };
    expect(pushPayload(item({ kind: "row_update", databaseTitle: "Tasks", rowUpdate }), t, date)).toEqual({
      title: "Roadmap",
      body: "Ayşe changed Status, the title, the text · Tasks",
      url: "/w/ws1/p/p1",
      tag: "n1",
      read: "Mark as read",
      snooze: "Snooze 1 hour",
    });
    expect(pushPayload(item({ kind: "row_update", rowUpdate: null }), t, date)?.body).toBe("Ayşe changed this row");
  });

  it("links like the inbox does", () => {
    expect(pushLink(item({ kind: "agent_approval", pageId: null }))).toBe("/w/ws1/settings?tab=agents");
    expect(pushLink(item({ kind: "agent_memory", pageId: null }))).toBe("/w/ws1/settings?tab=agents");
    expect(pushLink(item({ kind: "agent_report", pageId: null }))).toBe("/w/ws1/settings?tab=agents");
  });

  it("opens a comment's thread on its page", () => {
    expect(pushLink(item({ kind: "comment", pageId: "p1", threadId: "t1" }))).toBe("/w/ws1/p/p1#comment-t1");
    expect(pushLink(item({ kind: "comment", pageId: "p1", threadId: null }))).toBe("/w/ws1/p/p1");
    expect(pushLink(item({ kind: "mention", pageId: "p1", threadId: "t1" }))).toBe("/w/ws1/p/p1");
  });
});

describe("encodePushPayload", () => {
  const payload = { title: "Roadmap", body: "Ayşe mentioned you", url: "https://leafdesk.example.com/w/ws1/p/p1", tag: "n1", read: "Mark as read", snooze: "Snooze 1 hour" };

  it("is the payload as JSON", () => {
    expect(JSON.parse(encodePushPayload(payload))).toEqual(payload);
  });

  it("carries the workspace's unread count for the app's icon", () => {
    expect(JSON.parse(encodePushPayload({ ...payload, unread: 3 })).unread).toBe(3);
  });

  it("cuts long texts to fit the limit, keeping the link and tag", () => {
    const long = { ...payload, title: "ğ".repeat(5_000), body: "ş".repeat(5_000) };
    const json = encodePushPayload(long);
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD);
    const decoded = JSON.parse(json);
    expect(decoded.url).toBe(payload.url);
    expect(decoded.tag).toBe("n1");
    expect(decoded.title.endsWith("…")).toBe(true);
    expect(decoded.body.endsWith("…")).toBe(true);
  });

  it("names the most read items to take down and still fits, with long texts", () => {
    const gone = Array.from({ length: MAX_GONE }, () => crypto.randomUUID());
    const json = encodePushPayload({ ...payload, title: "ğ".repeat(5_000), body: "ş".repeat(5_000), gone, unread: 120 });
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD);
    const decoded = JSON.parse(json);
    expect(decoded.gone).toEqual(gone);
    expect(decoded.title.length).toBeGreaterThan(50);
  });
});
