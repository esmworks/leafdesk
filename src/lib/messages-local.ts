import type { ChannelView, DraftView, MembershipView, MessageView, PersonView, SavedView, ScheduledView, SectionView, StatusView, ThreadView } from "./message-wire";

/**
 * Team messages as last seen, kept on the device (components/messages/messages-local.ts), one copy
 * per workspace: the channel list, unread counts and the newest messages of the channels the person
 * is in. The Messages page and the rail's count show it at once, and the socket then asks only for
 * what changed since its `rev` (`sync`), as it does after a lost connection; a copy too old for
 * that loads afresh. The pure part: what goes into a copy and what comes back out of it.
 */

/** Channels whose newest messages are kept: those the person is in, the latest-active first. */
export const MESSAGES_LOCAL_CHANNELS = 30;
/** Newest messages kept of each channel's main list. */
export const MESSAGES_LOCAL_PER_CHANNEL = 50;
/** Workspaces whose messages are kept on one device. */
export const MESSAGES_LOCAL_WORKSPACES = 20;

export const messagesLocalKey = (workspaceId: string) => `ws:${workspaceId}`;

type Line = { ids: string[]; hasBefore: boolean; hasAfter: boolean };

/** What the store holds that a copy is made from (components/messages/store.ts `MessagesState`). */
export type MessagesCopySource = {
  me: string;
  people: Map<string, PersonView>;
  channels: Map<string, ChannelView>;
  memberships: Map<string, MembershipView>;
  threads: Map<string, ThreadView>;
  drafts: Map<string, DraftView>;
  saved: Map<string, SavedView>;
  sections: Map<string, SectionView>;
  statuses: Map<string, StatusView>;
  scheduled: Map<string, ScheduledView>;
  messages: Map<string, MessageView>;
  timelines: Map<string, Line>;
  liveUnread: Map<string, Set<string>>;
  countedTo: Map<string, number>;
};

export type MessagesCopy = {
  /** The rev of the last bootstrap or sync the copy was made after: a sync goes on from it. */
  rev: number;
  me: string;
  people: PersonView[];
  channels: ChannelView[];
  memberships: MembershipView[];
  threads: ThreadView[];
  drafts: [string, DraftView][];
  saved: SavedView[];
  sections: SectionView[];
  statuses: StatusView[];
  scheduled: ScheduledView[];
  messages: MessageView[];
  timelines: [string, Line][];
  liveUnread: [string, string[]][];
  countedTo: [string, number][];
};

const at = (c: ChannelView | undefined) => (c?.lastMessageAt ? Date.parse(c.lastMessageAt) : 0);

/**
 * The copy of `s` to keep: everything but messages whole, and of the channels the person is in, the
 * newest part of each main list that runs to the newest message (one read further back would miss
 * what came after it). Live typing, presence and messages being sent are not kept.
 */
export function messagesCopy(s: MessagesCopySource, rev: number): MessagesCopy {
  const timelines: [string, Line][] = [...s.timelines]
    .filter(([channelId, line]) => !line.hasAfter && s.memberships.has(channelId) && s.channels.has(channelId))
    .sort(([a], [b]) => at(s.channels.get(b)) - at(s.channels.get(a)))
    .slice(0, MESSAGES_LOCAL_CHANNELS)
    .map(([channelId, line]) => {
      const known = line.ids.filter((id) => s.messages.has(id));
      const ids = known.slice(-MESSAGES_LOCAL_PER_CHANNEL);
      return [channelId, { ids, hasBefore: line.hasBefore || ids.length < line.ids.length, hasAfter: false }];
    });
  const messages = timelines.flatMap(([, line]) => line.ids.map((id) => s.messages.get(id)!));
  return {
    rev,
    me: s.me,
    people: [...s.people.values()],
    channels: [...s.channels.values()],
    memberships: [...s.memberships.values()],
    threads: [...s.threads.values()],
    drafts: [...s.drafts],
    saved: [...s.saved.values()],
    sections: [...s.sections.values()],
    statuses: [...s.statuses.values()],
    scheduled: [...s.scheduled.values()],
    messages,
    timelines,
    liveUnread: [...s.liveUnread].map(([channelId, ids]) => [channelId, [...ids]]),
    countedTo: [...s.countedTo],
  };
}

/** The store's maps again from a copy. */
export function fromMessagesCopy(copy: MessagesCopy): MessagesCopySource {
  return {
    me: copy.me,
    people: new Map(copy.people.map((p) => [p.id, p])),
    channels: new Map(copy.channels.map((c) => [c.id, c])),
    memberships: new Map(copy.memberships.map((m) => [m.channelId, m])),
    threads: new Map(copy.threads.map((t) => [t.threadId, t])),
    drafts: new Map(copy.drafts),
    saved: new Map(copy.saved.map((x) => [x.messageId, x])),
    sections: new Map(copy.sections.map((x) => [x.id, x])),
    statuses: new Map(copy.statuses.map((x) => [x.userId, x])),
    scheduled: new Map(copy.scheduled.map((x) => [x.id, x])),
    messages: new Map(copy.messages.map((m) => [m.id, m])),
    timelines: new Map(copy.timelines),
    liveUnread: new Map(copy.liveUnread.map(([channelId, ids]) => [channelId, new Set(ids)])),
    countedTo: new Map(copy.countedTo),
  };
}
