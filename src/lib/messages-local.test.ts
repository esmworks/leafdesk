import { describe, expect, it } from "vitest";
import type { ChannelView, MembershipView, MessageView } from "./message-wire";
import { fromMessagesCopy, MESSAGES_LOCAL_CHANNELS, MESSAGES_LOCAL_PER_CHANNEL, messagesCopy, type MessagesCopySource } from "./messages-local";

const channel = (id: string, lastMessageAt: string) => ({ id, lastMessageAt, lastSeq: 0 }) as unknown as ChannelView;
const member = (channelId: string) => ({ channelId, lastReadSeq: 0, unread: 0, mentions: 0 }) as unknown as MembershipView;
const message = (id: string, channelId: string, seq: number) => ({ id, channelId, seq, threadId: null }) as unknown as MessageView;

function source(over: Partial<MessagesCopySource> = {}): MessagesCopySource {
  return {
    me: "u1",
    people: new Map(),
    channels: new Map(),
    memberships: new Map(),
    threads: new Map(),
    drafts: new Map(),
    saved: new Map(),
    sections: new Map(),
    statuses: new Map(),
    scheduled: new Map(),
    messages: new Map(),
    timelines: new Map(),
    liveUnread: new Map(),
    countedTo: new Map(),
    ...over,
  };
}

describe("team messages kept on the device", () => {
  it("keeps the newest messages of the channels the person is in, reaching the newest", () => {
    const ids = Array.from({ length: MESSAGES_LOCAL_PER_CHANNEL + 5 }, (_, i) => `m${i}`);
    const s = source({
      channels: new Map([
        ["in", channel("in", "2026-01-02T00:00:00Z")],
        ["out", channel("out", "2026-01-03T00:00:00Z")],
        ["older", channel("older", "2026-01-01T00:00:00Z")],
      ]),
      memberships: new Map([
        ["in", member("in")],
        ["older", member("older")],
      ]),
      messages: new Map([...ids.map((id, i) => [id, message(id, "in", i)] as const), ["o1", message("o1", "out", 1)], ["x1", message("x1", "older", 1)]]),
      timelines: new Map([
        ["in", { ids, hasBefore: false, hasAfter: false }],
        // Not a member: what changes there wouldn't come with a sync.
        ["out", { ids: ["o1"], hasBefore: false, hasAfter: false }],
        // Read further back: what came after it is missing.
        ["older", { ids: ["x1"], hasBefore: false, hasAfter: true }],
      ]),
      liveUnread: new Map([["in", new Set(["m1"])]]),
    });
    const copy = messagesCopy(s, 7);
    expect(copy.rev).toBe(7);
    expect(copy.timelines.map(([id]) => id)).toEqual(["in"]);
    const [, line] = copy.timelines[0];
    expect(line.ids).toEqual(ids.slice(-MESSAGES_LOCAL_PER_CHANNEL));
    expect(line.hasBefore).toBe(true);
    expect(copy.messages.map((m) => m.id)).toEqual(line.ids);
    expect(copy.channels).toHaveLength(3);

    const back = fromMessagesCopy(JSON.parse(JSON.stringify(copy)));
    expect(back.timelines.get("in")?.ids).toEqual(line.ids);
    expect(back.messages.get(ids.at(-1)!)?.seq).toBe(ids.length - 1);
    expect(back.liveUnread.get("in")).toEqual(new Set(["m1"]));
    expect(back.memberships.has("older")).toBe(true);
  });

  it("keeps the latest-active channels first", () => {
    const n = MESSAGES_LOCAL_CHANNELS + 3;
    const names = Array.from({ length: n }, (_, i) => `c${i}`);
    const s = source({
      channels: new Map(names.map((id, i) => [id, channel(id, new Date(Date.UTC(2026, 0, 1, i)).toISOString())])),
      memberships: new Map(names.map((id) => [id, member(id)])),
      messages: new Map(names.map((id) => [`m-${id}`, message(`m-${id}`, id, 1)])),
      timelines: new Map(names.map((id) => [id, { ids: [`m-${id}`], hasBefore: false, hasAfter: false }])),
    });
    const kept = messagesCopy(s, 1).timelines.map(([id]) => id);
    expect(kept).toHaveLength(MESSAGES_LOCAL_CHANNELS);
    expect(kept[0]).toBe(`c${n - 1}`);
    expect(kept).not.toContain("c0");
  });
});
