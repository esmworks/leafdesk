import { describe, expect, it } from "vitest";
import { checkProposal, describeRecords, feedUrl, fieldName, findRecordsPath, guessProposal, jsonValues, keyOf, recordsAt, valueAt } from "./json-sync";

const feed = {
  meta: { total: 2 },
  data: [
    { id: 7, name: "Acme", active: true, created_at: "2026-01-02", site: "https://acme.test", owner: { email: "a@acme.test" }, tags: ["vip", "eu"] },
    { id: 8, name: "Globex", active: false, created_at: "2026-02-03T10:00:00Z", site: "", owner: { email: "g@globex.test" }, tags: [] },
  ],
};

describe("JSON feeds", () => {
  it("finds the records and reads paths", () => {
    expect(findRecordsPath(feed)).toBe("data");
    expect(findRecordsPath([{ a: 1 }])).toBe("");
    expect(findRecordsPath({ result: { items: [{ a: 1 }] } })).toBe("result.items");
    expect(findRecordsPath({ a: 1 })).toBeNull();
    expect(recordsAt(feed, "data")).toHaveLength(2);
    expect(recordsAt(feed, "meta")).toBeNull();
    expect(valueAt(feed, "data.1.owner.email")).toBe("g@globex.test");
  });

  it("describes the fields with their kinds", () => {
    const fields = describeRecords(feed.data);
    const kinds = Object.fromEntries(fields.map((f) => [f.path, f.kind]));
    expect(kinds).toEqual({ id: "number", name: "text", active: "checkbox", created_at: "date", site: "url", "owner.email": "text", tags: "text" });
    expect(fields.find((f) => f.path === "name")?.samples).toEqual(["Acme", "Globex"]);
  });

  it("guesses a key, a title and the fields", () => {
    const proposal = guessProposal("data", feed.data, describeRecords(feed.data));
    expect(proposal?.keyField).toBe("id");
    expect(proposal?.titleField).toBe("name");
    expect(proposal?.fields.map((f) => f.name)).toEqual(["Active", "Created at", "Site", "Email", "Tags"]);
    expect(guessProposal("", [{ a: "x" }, { a: "x" }], describeRecords([{ a: "x" }, { a: "x" }]))).toBeNull();
  });

  it("checks a proposal against the fields found", () => {
    const fields = describeRecords(feed.data);
    const checked = checkProposal(
      { keyField: "id", titleField: "name", fields: [{ field: "site", name: "Web", kind: "url" }, { field: "nope", name: "X" }, { field: "tags", name: "web", kind: "bogus" }, { field: "id" }] },
      fields,
      "data",
    );
    expect(checked).toEqual({ path: "data", keyField: "id", titleField: "name", fields: [{ field: "site", name: "Web", kind: "url" }, { field: "tags", name: "web (2)", kind: "text" }] });
    expect(checkProposal({ keyField: "missing", titleField: "name" }, fields, "data")).toBeNull();
    // The key's property is named after its field: a kept field can't take that name.
    expect(checkProposal({ keyField: "id", titleField: "name", fields: [{ field: "plan", name: "ID" }] }, describeRecords([{ id: 1, name: "a", plan: "b" }]), "")?.fields[0].name).toBe("ID (2)");
  });

  it("writes values by kind", () => {
    const mapping = {
      key: "k",
      fields: [
        { field: "active", property: "p1", kind: "checkbox" as const },
        { field: "created_at", property: "p2", kind: "date" as const },
        { field: "site", property: "p3", kind: "url" as const },
        { field: "tags", property: "p4", kind: "text" as const },
        { field: "id", property: "p5", kind: "number" as const },
      ],
    };
    expect(jsonValues(feed.data[0], mapping)).toEqual({ p1: true, p2: "2026-01-02", p3: "https://acme.test", p4: "vip, eu", p5: 7 });
    expect(jsonValues(feed.data[1], mapping)).toMatchObject({ p1: false, p3: null, p4: null });
    expect(keyOf(feed.data[0], "id")).toBe("7");
  });

  it("names fields and checks addresses", () => {
    expect(fieldName("owner.createdAt")).toBe("Created at");
    expect(fieldName("full_name")).toBe("Full name");
    expect(feedUrl(" https://api.test/x?a=1 ")).toBe("https://api.test/x?a=1");
    expect(feedUrl("ftp://x")).toBeNull();
    expect(feedUrl("https://user:pw@api.test")).toBeNull();
  });
});
