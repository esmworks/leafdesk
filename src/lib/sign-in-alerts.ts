/**
 * When a sign-in is worth an email to the account's owner (server/sign-in-alerts.ts): it comes
 * from a browser and system none of their other sessions use, while they have some. The first
 * session of an account, or one after signing out everywhere, says nothing: there is nothing to
 * tell it apart from. A session that replaces its own (two-step, a refreshed sign-in) has the same
 * browser and so says nothing either. Pure.
 */
import { parseUserAgent } from "./user-agent";

/** What a person recognizes of a device: its browser, system and kind. */
export function deviceKey(userAgent: string | null | undefined): string {
  const { browser, os, device } = parseUserAgent(userAgent);
  return `${browser ?? "?"}|${os ?? "?"}|${device}`;
}

/** Whether a sign-in from `userAgent` comes from a device none of `others` (the person's other sessions' agents) is on. */
export function isNewDevice(userAgent: string | null | undefined, others: (string | null)[]): boolean {
  if (!others.length) return false;
  const key = deviceKey(userAgent);
  return !others.some((other) => deviceKey(other) === key);
}
