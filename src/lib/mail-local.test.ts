import { describe, expect, it } from "vitest";
import {
  bodyBytes,
  MAIL_LOCAL_MAX_AGE_MS,
  MAIL_LOCAL_MAX_BYTES,
  MAIL_LOCAL_MAX_LISTS,
  mailEntriesOfGoneMailboxes,
  mailEntriesToDrop,
  mailLocalKey,
  type MailLocalEntry,
} from "./mail-local";

const NOW = 1_800_000_000_000;
const entry = (key: string, over: Partial<MailLocalEntry> = {}): MailLocalEntry => ({
  key,
  kind: "body",
  workspaceId: "w1",
  mailboxIds: ["m1"],
  usedAt: NOW,
  bytes: 1000,
  ...over,
});

describe("mail kept on the device", () => {
  it("keeps kinds apart in its keys", () => {
    expect(mailLocalKey.body("x")).not.toBe(mailLocalKey.boxes("x"));
    expect(mailLocalKey.list("w1", "all|f|focus")).toBe("list:w1|all|f|focus");
  });

  it("counts a message's text, HTML and quote", () => {
    const body = { text: "ab", html: "<p>", quotedHtml: null } as Parameters<typeof bodyBytes>[0];
    expect(bodyBytes(body)).toBe(5 * 2 + 1024);
  });

  it("drops what wasn't opened for long, but never the mailboxes' folders", () => {
    const old = NOW - MAIL_LOCAL_MAX_AGE_MS - 1;
    const drop = mailEntriesToDrop([entry("a", { usedAt: old }), entry("b"), entry("w", { kind: "boxes", usedAt: old })], NOW);
    expect(drop).toEqual(["a"]);
  });

  it("drops the messages used longest ago once they take too much room", () => {
    const half = MAIL_LOCAL_MAX_BYTES / 2;
    const drop = mailEntriesToDrop(
      [entry("old", { bytes: half, usedAt: NOW - 3 }), entry("new", { bytes: half, usedAt: NOW - 1 }), entry("newer", { bytes: half, usedAt: NOW })],
      NOW,
    );
    expect(drop).toEqual(["old"]);
  });

  it("keeps the newest lists within their count", () => {
    const lists = Array.from({ length: MAIL_LOCAL_MAX_LISTS + 2 }, (_, i) => entry(`l${i}`, { kind: "list", usedAt: NOW - i }));
    expect(mailEntriesToDrop(lists, NOW).sort()).toEqual([`l${MAIL_LOCAL_MAX_LISTS}`, `l${MAIL_LOCAL_MAX_LISTS + 1}`].sort());
  });

  it("drops a workspace's mail from a mailbox that left it, and only that", () => {
    const entries = [
      entry("kept", { mailboxIds: ["m1"] }),
      entry("gone", { mailboxIds: ["m2"] }),
      entry("all-inboxes", { kind: "list", mailboxIds: ["m1", "m2"] }),
      entry("other-workspace", { workspaceId: "w2", mailboxIds: ["m9"] }),
      entry("folders", { kind: "boxes", mailboxIds: ["m2"] }),
    ];
    expect(mailEntriesOfGoneMailboxes(entries, "w1", ["m1"])).toEqual(["gone", "all-inboxes"]);
  });
});
