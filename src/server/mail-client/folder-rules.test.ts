import { beforeEach, describe, expect, it, vi } from "vitest";

// Folder rules applied to mail as it comes (folder-rules.ts `fileArrived`), and which new mail
// they keep from being pushed (`filedByRule`).

const mocks = vi.hoisted(() => ({
  /** Answers of the queries awaited, in turn: the rules, the folders, then the messages. */
  queue: [] as object[][],
  fileMessages: vi.fn(async () => {}),
}));
vi.mock("@/db", () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    then: (ok: (v: object[]) => unknown) => Promise.resolve(mocks.queue.shift() ?? []).then(ok),
  };
  return { db: { select: () => chain } };
});
vi.mock("./write", () => ({ fileMessages: mocks.fileMessages }));
vi.mock("./access", () => ({ requireOwnMailbox: vi.fn() }));

const { fileArrived, filedByRule } = await import("./folder-rules");

const box = { id: "box-1" } as never;
const folders = [
  { id: "f-in", role: "inbox" },
  { id: "f-npm", role: null },
  { id: "f-arch", role: "archive" },
  { id: "f-trash", role: "trash" },
];
const rule = (id: string, over: object) => ({ id, mailboxId: "box-1", sender: null, subject: null, markRead: false, ...over });
const message = (id: string, fromAddress: string, subject = "") => ({ id, mailboxId: "box-1", folderId: "f-in", fromAddress, subject });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queue = [];
});

describe("fileArrived", () => {
  it("moves what is still in the inbox to the first rule's folder, read where the rule says", async () => {
    const npm = rule("r-npm", { sender: "npmjs.com", folderId: "f-npm", markRead: true });
    const digest = rule("r-digest", { subject: "digest", folderId: "f-arch" });
    const messages = [message("m-1", "support@npmjs.com", "Published"), message("m-2", "news@site.test", "Weekly digest"), message("m-3", "ayse@acme.test", "Hello"), message("m-4", "a@npmjs.com", "digest")];
    mocks.queue = [[npm, digest], folders, messages];
    expect(await fileArrived(box, ["m-1", "m-2", "m-3", "m-4"])).toBe(3);
    expect(mocks.fileMessages).toHaveBeenCalledTimes(2);
    expect(mocks.fileMessages).toHaveBeenCalledWith(box, [messages[0], messages[3]], folders[1], { seen: true });
    expect(mocks.fileMessages).toHaveBeenCalledWith(box, [messages[1]], folders[2], { seen: false });
  });

  it("does nothing without rules, and never files in a folder rules can't use", async () => {
    mocks.queue = [[]];
    expect(await fileArrived(box, ["m-1"])).toBe(0);
    mocks.queue = [[rule("r", { sender: "npmjs.com", folderId: "f-trash" })], folders, [message("m-1", "a@npmjs.com")]];
    expect(await fileArrived(box, ["m-1"])).toBe(0);
    expect(mocks.fileMessages).not.toHaveBeenCalled();
    expect(await fileArrived(box, [])).toBe(0);
  });
});

describe("filedByRule", () => {
  it("names the messages a rule files, which aren't pushed", async () => {
    mocks.queue = [[rule("r", { sender: "npmjs.com", folderId: "f-npm" })]];
    expect(await filedByRule("box-1", [message("m-1", "a@npmjs.com"), message("m-2", "b@acme.test")])).toEqual(new Set(["m-1"]));
    expect(await filedByRule("box-1", [])).toEqual(new Set());
  });
});
