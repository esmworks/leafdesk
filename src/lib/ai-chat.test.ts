import { describe, expect, it } from "vitest";
import { mailRulesOf } from "./ai-chat";

describe("mailRulesOf", () => {
  it("lists an ask's rules, and reads one parked before a call took several", () => {
    const rule = { sender: "npmjs.com", subject: null, folder: "npm", markRead: false, makesFolder: false };
    expect(mailRulesOf({ title: null, mailRule: { mailbox: "me@x.test", rules: [rule, rule] } })).toHaveLength(2);
    const parked = { mailbox: "me@x.test", sender: "npmjs.com", subject: null, markRead: true, makesFolder: true } as never;
    expect(mailRulesOf({ title: "npm", mailRule: parked })).toEqual([{ ...rule, markRead: true, makesFolder: true }]);
    expect(mailRulesOf({ title: null })).toEqual([]);
  });
});
