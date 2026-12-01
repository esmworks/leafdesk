import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

const { pullFacts } = await import("./ship-cards");

/** A fetch answering GitHub's API from a table of paths. */
function fakeGithub(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname + url.search;
    asked.push(path);
    return path in answers ? new Response(JSON.stringify(answers[path]), { status: 200 }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetcher, asked };
}

const open = { status: "open" } as const;
const approved = { status: "approved", by: "u1", at: "2026-12-01T00:00:00Z" } as const;

describe("pullFacts", () => {
  it("reads a merged pull request in one call", async () => {
    const { fetcher, asked } = fakeGithub({ "/repos/acme/app/pulls/7": { merged: true, state: "closed", base: { ref: "main" } } });
    expect(await pullFacts({ repo: "acme/app", number: 7, state: open }, fetcher)).toEqual({ merged: true, state: "closed", squashed: false });
    expect(asked).toEqual(["/repos/acme/app/pulls/7"]);
  });

  it("finds a squash commit on the base branch of a closed or approved pull request", async () => {
    const answers = {
      "/repos/acme/app/pulls/7": { merged: false, state: "open", base: { ref: "main" } },
      "/repos/acme/app/commits?sha=main&per_page=50": [{ commit: { message: "Other (#6)" } }, { commit: { message: "Seek bar (#7)\n\nbody" } }],
    };
    const { fetcher, asked } = fakeGithub(answers);
    expect(await pullFacts({ repo: "acme/app", number: 7, state: approved }, fetcher)).toEqual({ merged: false, state: "open", squashed: true });
    expect(asked).toHaveLength(2);
    // Open and not approved: the base branch isn't read.
    const plain = fakeGithub(answers);
    expect(await pullFacts({ repo: "acme/app", number: 7, state: open }, plain.fetcher)).toEqual({ merged: false, state: "open", squashed: false });
    expect(plain.asked).toHaveLength(1);
  });

  it("leaves a pull request it can't read alone", async () => {
    const { fetcher } = fakeGithub({});
    expect(await pullFacts({ repo: "acme/private", number: 1, state: open }, fetcher)).toBeNull();
  });

  it("sends GITHUB_TOKEN only for an agent's card", async () => {
    process.env.GITHUB_TOKEN = "secret-token";
    try {
      const sent: (string | null)[] = [];
      const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
        sent.push(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify({ merged: true, state: "closed" }), { status: 200 });
      }) as typeof fetch;
      await pullFacts({ repo: "acme/app", number: 7, state: open }, fetcher);
      await pullFacts({ repo: "acme/app", number: 7, state: open }, fetcher, true);
      expect(sent).toEqual([null, "Bearer secret-token"]);
    } finally {
      delete process.env.GITHUB_TOKEN;
    }
  });
});
