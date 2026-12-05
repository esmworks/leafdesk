import { describe, expect, it } from "vitest";
import { fileableTo, folderRuleFor, folderRuleHolds, folderRuleSender, folderRuleSubject } from "./mail-folder-rules";

describe("folder rules", () => {
  it("keeps a sender as an address in lower case or a domain, never a public mail service's", () => {
    expect(folderRuleSender(" Support@NPMjs.com ")).toBe("support@npmjs.com");
    expect(folderRuleSender("@acme.test")).toBe("acme.test");
    expect(folderRuleSender("someone@gmail.com")).toBe("someone@gmail.com");
    expect(folderRuleSender("gmail.com")).toBeUndefined();
    expect(folderRuleSender("not an address")).toBeUndefined();
    expect(folderRuleSender(42)).toBeUndefined();
    expect(folderRuleSender("")).toBeNull();
    expect(folderRuleSender(undefined)).toBeNull();
  });

  it("keeps subject words on one line, trimmed, and refuses long ones", () => {
    expect(folderRuleSubject("  Weekly \n digest ")).toBe("Weekly digest");
    expect(folderRuleSubject("   ")).toBeNull();
    expect(folderRuleSubject(null)).toBeNull();
    expect(folderRuleSubject("x".repeat(200))).toHaveLength(200);
    expect(folderRuleSubject("x".repeat(201))).toBeUndefined();
    expect(folderRuleSubject(7)).toBeUndefined();
  });

  it("holds for the sender's address or domain and the subject's words, case left aside, both where it names both", () => {
    const npm = { sender: "support@npmjs.com", subject: null };
    expect(folderRuleHolds(npm, { fromAddress: "Support@npmjs.com", subject: "Published" })).toBe(true);
    expect(folderRuleHolds(npm, { fromAddress: "other@npmjs.com", subject: "Published" })).toBe(false);
    const domain = { sender: "acme.test", subject: null };
    expect(folderRuleHolds(domain, { fromAddress: "ayse@acme.test", subject: "" })).toBe(true);
    expect(folderRuleHolds(domain, { fromAddress: "ayse@notacme.test", subject: "" })).toBe(false);
    const words = { sender: null, subject: "weekly digest" };
    expect(folderRuleHolds(words, { fromAddress: "x@y.test", subject: "Your WEEKLY Digest is here" })).toBe(true);
    expect(folderRuleHolds(words, { fromAddress: "x@y.test", subject: "Weekly news" })).toBe(false);
    const both = { sender: "acme.test", subject: "invoice" };
    expect(folderRuleHolds(both, { fromAddress: "billing@acme.test", subject: "Invoice 12" })).toBe(true);
    expect(folderRuleHolds(both, { fromAddress: "billing@acme.test", subject: "Hello" })).toBe(false);
    expect(folderRuleHolds(both, { fromAddress: "billing@other.test", subject: "Invoice 12" })).toBe(false);
    expect(folderRuleHolds({ sender: null, subject: null }, { fromAddress: "x@y.test", subject: "x" })).toBe(false);
  });

  it("picks the first rule made that holds", () => {
    const rules = [
      { id: "a", sender: "acme.test", subject: "invoice" },
      { id: "b", sender: "acme.test", subject: null },
    ];
    expect(folderRuleFor(rules, { fromAddress: "x@acme.test", subject: "Invoice" })?.id).toBe("a");
    expect(folderRuleFor(rules, { fromAddress: "x@acme.test", subject: "Hi" })?.id).toBe("b");
    expect(folderRuleFor(rules, { fromAddress: "x@else.test", subject: "Invoice" })).toBeNull();
  });

  it("files only in the owner's own folders and the archive", () => {
    expect(fileableTo({ role: null })).toBe(true);
    expect(fileableTo({ role: "archive" })).toBe(true);
    for (const role of ["inbox", "sent", "drafts", "trash", "junk", "snoozed"]) expect(fileableTo({ role })).toBe(false);
  });
});
