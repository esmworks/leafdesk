import { describe, expect, it } from "vitest";
import { answerCard, askOptions, editedCards, isSquashOf, onlyCloses, otherReply, pullOutcome, readCards, settleCards, shipReply, withoutCardMarkers, type AskCard, type PlacedCard, type ShipCard } from "./decision-cards";

const ask = (v: object) => `<!-- leafdesk:ask ${JSON.stringify(v)} -->`;
const ship = (v: object) => `<!-- leafdesk:ship ${JSON.stringify(v)} -->`;
const close = (v: object) => `<!-- leafdesk:close ${JSON.stringify(v)} -->`;
const AT = "2026-12-01T10:00:00.000Z";

describe("readCards", () => {
  it("reads ask cards with options, the primary one first", () => {
    const body = `Ready to publish?\n${ask({ id: "launch-post", title: "Publish the launch post", summary: "  It's   ready. ", options: [{ label: "Hold", reply: "hold launch-post" }, { label: "Publish", reply: "go on launch-post", primary: true }], other: true })}`;
    const { cards } = readCards(body);
    expect(cards).toEqual([
      {
        kind: "ask",
        ref: "launch-post",
        title: "Publish the launch post",
        summary: "It's ready.",
        options: [{ label: "Publish", reply: "go on launch-post", primary: true }, { label: "Hold", reply: "hold launch-post" }],
        other: true,
        state: { status: "open" },
      },
    ]);
  });

  it("gives options without a reply one, and a card without options Approve and Deny", () => {
    const [withLabels] = readCards(ask({ title: "Pick a color", options: [{ label: "Blue" }, { label: "blue" }, { label: "" }, { label: "Red" }] })).cards as AskCard[];
    expect(withLabels.ref).toBe("Pick a color");
    expect(withLabels.options).toEqual([{ label: "Blue", reply: "Blue on Pick a color" }, { label: "Red", reply: "Red on Pick a color" }]);
    const [bare] = readCards(ask({ id: "x1" })).cards as AskCard[];
    expect(askOptions(bare).map((o) => o.reply)).toEqual(["go on x1", "no on x1"]);
  });

  it("reads ship cards from a number, a #ref or a link", () => {
    const expected = { kind: "ship", ref: "acme/app#244", repo: "acme/app", number: 244, title: "acme/app#244", state: { status: "open" } };
    expect(readCards(ship({ repo: "acme/app", number: 244 })).cards).toEqual([expected]);
    expect(readCards(ship({ pr: "acme/app#244" })).cards).toEqual([expected]);
    expect(readCards(ship({ repo: "https://github.com/acme/app", pr: "#244" })).cards).toEqual([expected]);
    expect(readCards(ship({ url: "https://github.com/acme/app/pull/244", sha: "ABC1234", title: "Seek bar" })).cards).toEqual([{ ...expected, title: "Seek bar", sha: "abc1234" }]);
    // Two different pull requests, no repository, or a bad sha.
    expect(readCards(ship({ repo: "acme/app", number: 244, pr: "#245" })).cards).toEqual([]);
    // A name of dots alone would step out of GitHub's /repos/ path.
    for (const bad of [{ repo: "../orgs", number: 7 }, { pr: "acme/../#7" }, { pr: "../x#7" }, { url: "https://github.com/../x/pull/7" }]) {
      expect(readCards(ship(bad)).cards).toEqual([]);
    }
    expect(readCards(ship({ number: 244 })).cards).toEqual([]);
    expect(readCards(ship({ repo: "acme/app", number: 1, sha: "zz" })).cards[0]).not.toHaveProperty("sha");
  });

  it("skips broken markers, repeats and examples in code, and reads close markers", () => {
    const body = [
      "<!-- leafdesk:ask {not json} -->",
      ask({ options: [] }),
      ask({ id: "a" }),
      ask({ id: "A", title: "again" }),
      "```",
      ask({ id: "example" }),
      "```",
      close({ id: "old" }),
      close({ repo: "acme/app", number: 9 }),
      "<!-- a plain comment -->",
    ].join("\n");
    const { cards, closes } = readCards(body);
    expect(cards.map((c) => c.ref)).toEqual(["a"]);
    expect(closes).toEqual([{ ref: "old" }, { ref: "acme/app#9" }]);
  });

  it("takes the markers out of plain text", () => {
    expect(withoutCardMarkers(`Ship it?\n\n${ship({ pr: "a/b#1" })}\n\nThanks`)).toBe("Ship it?\n\nThanks");
    expect(withoutCardMarkers("<!-- a comment --> stays")).toBe("<!-- a comment --> stays");
    expect(onlyCloses(`${close({ id: "x" })}\n`)).toBe(true);
    expect(onlyCloses(`Done. ${close({ id: "x" })}`)).toBe(false);
  });
});

describe("answers", () => {
  const [launch] = readCards(ask({ id: "launch-post", title: "Publish", options: [{ label: "Publish", reply: "go on launch-post" }, { label: "Hold", reply: "no on launch-post" }] })).cards as AskCard[];
  const [pr] = readCards(ship({ repo: "acme/app", number: 244, title: "Seek bar" })).cards as ShipCard[];

  it("picks an option by its reply, typed in any case", () => {
    expect(answerCard(launch, "Go on  launch-post.", "u1", AT)).toEqual({ status: "chosen", choice: "Publish", declined: false, by: "u1", at: AT });
    expect(answerCard(launch, "no on launch-post", "u1", AT)).toMatchObject({ status: "chosen", choice: "Hold", declined: true });
    expect(answerCard(launch, otherReply(launch, "after lunch"), "u1", AT)).toEqual({ status: "answered", note: "after lunch", by: "u1", at: AT });
    expect(answerCard(launch, "what about launch-post later?", "u1", AT)).toMatchObject({ status: "answered" });
    // A ref of one plain word is answered only by its replies or under its name, never by talk.
    const deploy = readCards('<!-- leafdesk:ask {"id":"deploy","title":"Deploy now?"} -->').cards[0];
    expect(answerCard(deploy, "I'll deploy the docs later", "u1", AT)).toBeNull();
    expect(answerCard(deploy, "deploy: after lunch", "u1", AT)).toMatchObject({ status: "answered", note: "after lunch" });
    expect(answerCard(launch, "looks good", "u1", AT)).toBeNull();
    // A word that only contains the id names nothing.
    expect(answerCard(launch, "relaunch-posts", "u1", AT)).toBeNull();
  });

  it("approves, denies or answers a ship card", () => {
    expect(answerCard(pr, shipReply(pr, true), "u1", AT)).toEqual({ status: "approved", by: "u1", at: AT });
    expect(answerCard(pr, shipReply(pr, false), "u1", AT)).toEqual({ status: "declined", by: "u1", at: AT });
    expect(answerCard(pr, "the seek bar in #244 jumps", "u1", AT)).toMatchObject({ status: "answered" });
    expect(answerCard(pr, "see https://github.com/acme/app/pull/244", "u1", AT)).toMatchObject({ status: "answered" });
    expect(answerCard(pr, "#2440 is unrelated", "u1", AT)).toBeNull();
    // A bare approval only when it's the one open ship card.
    expect(answerCard(pr, "LGTM", "u1", AT, true)).toMatchObject({ status: "approved" });
    expect(answerCard(pr, "LGTM", "u1", AT, false)).toBeNull();
  });

  it("settles a new message against the open cards before it", () => {
    const earlier: PlacedCard[] = [
      { messageId: "m1", index: 0, authorId: "agent", card: launch },
      { messageId: "m1", index: 1, authorId: "agent", card: pr },
    ];
    // Someone else's reply answers what it answers.
    expect(settleCards(earlier, { authorId: "u1", body: "go on launch-post", at: AT, cards: [], closes: [] })).toEqual([
      { messageId: "m1", index: 0, state: { status: "chosen", choice: "Publish", declined: false, by: "u1", at: AT } },
    ]);
    // "ship it" alone approves the one open ship card.
    expect(settleCards(earlier, { authorId: "u1", body: "ship it", at: AT, cards: [], closes: [] })).toEqual([{ messageId: "m1", index: 1, state: { status: "approved", by: "u1", at: AT } }]);
    // The author's own words answer nothing; its close and re-ask close and replace.
    expect(settleCards(earlier, { authorId: "agent", body: "go on launch-post", at: AT, cards: [], closes: [] })).toEqual([]);
    const again = `${ship({ repo: "acme/app", number: 244, sha: "def5678" })}${close({ id: "launch-post" })}`;
    const read = readCards(again);
    expect(settleCards(earlier, { authorId: "agent", body: again, at: AT, ...read })).toEqual([
      { messageId: "m1", index: 0, state: { status: "closed", by: "agent", at: AT } },
      { messageId: "m1", index: 1, state: { status: "replaced", at: AT, sha: "def5678" } },
    ]);
    // Done cards stay as they are.
    const done: PlacedCard[] = [{ ...earlier[0], card: { ...launch, state: { status: "closed", by: "agent", at: AT } } }];
    expect(settleCards(done, { authorId: "u1", body: "go on launch-post", at: AT, cards: [], closes: [] })).toEqual([]);
  });

  it("keeps states through an edit", () => {
    const before = [{ ...launch, state: { status: "chosen" as const, choice: "Publish", declined: false, by: "u1", at: AT } }];
    const after = editedCards(before, `${ask({ id: "launch-post", title: "Publish now" })}${ask({ id: "new-one" })}`);
    expect(after.map((c) => [c.ref, c.title, c.state.status])).toEqual([
      ["launch-post", "Publish now", "chosen"],
      ["new-one", "new-one", "open"],
    ]);
  });
});

describe("ship cards and their pull requests", () => {
  const [pr] = readCards(ship({ repo: "acme/app", number: 7 })).cards as ShipCard[];
  it("ships once merged or squashed, and closes only one still waiting or approved", () => {
    expect(pullOutcome(pr, { merged: true, state: "closed", squashed: false }, AT)).toEqual({ status: "shipped", at: AT });
    expect(pullOutcome(pr, { merged: false, state: "open", squashed: true }, AT)).toEqual({ status: "shipped", at: AT });
    expect(pullOutcome(pr, { merged: false, state: "closed", squashed: false }, AT)).toEqual({ status: "prClosed", at: AT });
    expect(pullOutcome(pr, { merged: false, state: "open", squashed: false }, AT)).toBeNull();
    const declined: ShipCard = { ...pr, state: { status: "declined", by: "u1", at: AT } };
    expect(pullOutcome(declined, { merged: false, state: "closed", squashed: false }, AT)).toBeNull();
    expect(pullOutcome(declined, { merged: true, state: "closed", squashed: false }, AT)).toMatchObject({ status: "shipped" });
    const replaced: ShipCard = { ...pr, state: { status: "replaced", at: AT } };
    expect(pullOutcome(replaced, { merged: true, state: "closed", squashed: false }, AT)).toBeNull();
  });
  it("tells GitHub's squash commits by their first line", () => {
    expect(isSquashOf("Add a seek bar (#7)\n\n* wip", 7)).toBe(true);
    expect(isSquashOf("Add a seek bar (#77)", 7)).toBe(false);
    expect(isSquashOf("Mentions (#7) in the body\nsecond", 7)).toBe(false);
  });
});
