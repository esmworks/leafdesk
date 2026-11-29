import { MAX_JSON_BYTES } from "@/lib/json-sync";
import { checkConnectionUrl, ConnectionFetchError, connectionFetch } from "@/server/connections/fetch";
import { answerJson, JiraError } from "@/server/jira-sync/client";
import { syncFetchReach } from "@/server/sync-reach";

/**
 * Reading a JSON feed (lib/json-sync): one GET of its address, through the connections' fetch like
 * every sync's (public addresses only, unless an owner's sync reaches CONNECTOR_ALLOWED_HOSTS; see
 * sync-reach.ts), with the header it was given (an API key) if any. An error is a JiraError (the
 * runs record every source's alike) with a code; it never carries the answer's body or headers.
 */

/** Sealed with the sync: the address (whose query may hold a key) and the header it sends. */
export type JsonAuth = { url: string; header: { name: string; value: string } | null };

const TIMEOUT_MS = 30_000;
/** Headers a feed's own can't be: the fetch sets them, or they would speak for someone else. */
const RESERVED = new Set(["host", "cookie", "content-length", "connection", "transfer-encoding", "accept-encoding", "origin", "referer"]);

export class JsonFeedError extends JiraError {}

/** A header as given, checked; null for none, JsonFeedError "invalidInput" for one that can't be sent. */
export function feedHeader(name: unknown, value: unknown): JsonAuth["header"] {
  const n = typeof name === "string" ? name.trim() : "";
  const v = typeof value === "string" ? value.trim() : "";
  if (!n && !v) return null;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(n) || RESERVED.has(n.toLowerCase()) || !v || v.length > 4000 || /[\r\n]/.test(v)) {
    throw new JsonFeedError("invalidInput", "Not a header that can be sent");
  }
  return { name: n, value: v };
}

/** Checks a feed's address before anything is sent there. */
export function checkFeedSite(url: string) {
  try {
    checkConnectionUrl(url, syncFetchReach());
  } catch (error) {
    if (error instanceof ConnectionFetchError) throw new JsonFeedError("invalidSite", error.message);
    throw error;
  }
}

/** The feed's answer as JSON. */
export async function fetchFeed(auth: JsonAuth): Promise<unknown> {
  checkFeedSite(auth.url);
  let response: Response;
  try {
    response = await connectionFetch(
      new URL(auth.url),
      { headers: { Accept: "application/json", ...(auth.header ? { [auth.header.name]: auth.header.value } : {}) }, signal: AbortSignal.timeout(TIMEOUT_MS) },
      syncFetchReach(),
    );
  } catch (error) {
    if (error instanceof ConnectionFetchError) throw new JsonFeedError("invalidSite", error.message);
    throw new JsonFeedError("unreachable", "The feed could not be reached");
  }
  const body = await answerJson(response, MAX_JSON_BYTES);
  if (response.ok) {
    // Something answered that isn't JSON (a sign-in page, a web page).
    if (body === undefined) throw new JsonFeedError("notFound", "The address didn't answer JSON");
    return body;
  }
  if (response.status === 401) throw new JsonFeedError("unauthorized", "The feed refused the request");
  if (response.status === 403) throw new JsonFeedError("forbidden", "The feed refused the request");
  if (response.status === 404) throw new JsonFeedError("notFound", "Nothing answered at this address");
  if (response.status === 429 || response.status >= 500) throw new JsonFeedError("unreachable", `The feed answered ${response.status}`);
  throw new JsonFeedError("failed", `The feed answered ${response.status}`);
}
