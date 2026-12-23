/**
 * Connections of a workspace (see lib/connections.ts): owners add, change, sign in to and remove
 * them, class their tools, allow agents tools, and set triggers on their events. Members and
 * guests see none of it. Credentials go in sealed and never come back: the settings show only
 * whether a connection has them.
 */
import { randomBytes } from "node:crypto";
import { RegistrationRejectedError } from "@modelcontextprotocol/client";
import { and, count, desc, eq, lte, notInArray } from "drizzle-orm";
import { db } from "@/db";
import { agentGrant, agentToolRule, connection, connectionEvent, connectionOauth, connectionTrigger, workspaceAgent } from "@/db/schema";
import {
  connectionSlug,
  isConnectionAuthType,
  isEventPreset,
  isToolRule,
  MAX_CONNECTION_CLIENT_ID,
  MAX_CONNECTION_NAME,
  MAX_CONNECTION_TOKEN,
  MAX_CONNECTION_TRIGGERS,
  MAX_CONNECTIONS,
  MAX_TRIGGER_EVENT,
  type AgentGrantSummary,
  type AgentGrantView,
  type ConnectionAuthType,
  type ConnectionErrorCode,
  type ConnectionEventView,
  type ConnectionTriggerView,
  type ConnectionView,
  type EventPreset,
  type ToolKind,
  type ToolRule,
} from "@/lib/connections";
import { MAX_AGENT_PROMPT } from "@/lib/agents";
import { catalogEntryFor } from "@/lib/connection-catalog";
import { env } from "@/lib/env";
import { redactText } from "@/lib/redact";
import { AccessError, ConnectedAppReadOnlyError, requireMembership } from "@/server/access";
import { agentWithLevel } from "@/server/agents/sharing";
import { recordAudit } from "@/server/audit";
import { open, seal, sealJson } from "../secret-box";
import {
  ConnectionClientError,
  dropClient,
  finishOAuth,
  listConnectionTools,
  oauthRedirectUrl,
  ownClientOf,
  secretsOf,
  startOAuth,
  type ConnectionRow,
  type ConnectionSecrets,
  type OwnOAuthClient,
} from "./client";
import { checkConnectionUrl, ConnectionFetchError } from "./fetch";

export class ConnectionError extends Error {
  constructor(
    readonly code: ConnectionErrorCode,
    message: string,
    readonly params: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ConnectionError";
  }
}

/** How long a sign-in begun in the browser may take. */
const OAUTH_STATE_MS = 15 * 60_000;

export type ConnectionInput = {
  name?: string;
  icon?: string | null;
  url?: string;
  authType?: ConnectionAuthType;
  /** For `token` connections: the token (a bearer token the service gave). */
  token?: string;
  /** For KolayBi's API: the channel it wants beside the token (left out or empty: the saved one stays). */
  channel?: string;
  /**
   * For `oauth` connections to a service that signs in only apps registered with it: the app an
   * owner registered there (a secret left empty keeps the saved one for the same client ID); null
   * forgets it, so Leafdesk registers itself again.
   */
  oauthClient?: { clientId?: string; clientSecret?: string } | null;
  eventPreset?: EventPreset;
};

export const eventUrlOf = (connectionId: string) => `${env.appUrl}/api/connections/${connectionId}/events`;

export function viewConnection(row: ConnectionRow): ConnectionView {
  const app = ownClientOf(row);
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    url: row.url,
    authType: row.authType,
    hasToken: row.authType === "token" ? Boolean(row.secrets && secretsOf(row).token) : row.authType === "oauth" ? Boolean(row.secrets && secretsOf(row).oauth?.tokens) : false,
    oauthClient: app ? { clientId: app.client.client_id, hasSecret: Boolean(app.client.client_secret), fromInstance: app.fromInstance } : null,
    status: row.status,
    statusError: row.statusError,
    tools: row.tools,
    chatTools: row.chatTools,
    toolsAt: row.toolsAt?.toISOString() ?? null,
    eventPreset: row.eventPreset,
    eventUrl: eventUrlOf(row.id),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

const auditDetails = (row: ConnectionRow) => ({ name: row.name, url: row.url, authType: row.authType, eventPreset: row.eventPreset });

function checkName(value: unknown) {
  const name = typeof value === "string" ? value.trim().slice(0, MAX_CONNECTION_NAME) : "";
  if (!name) throw new ConnectionError("invalidName", "A connection needs a name");
  return name;
}

function checkIcon(value: unknown) {
  if (value === null || value === undefined) return null;
  const icon = typeof value === "string" ? value.trim() : "";
  if (!icon || [...icon].length > 8) throw new ConnectionError("invalidName", "A connection's icon is an emoji");
  return icon;
}

function checkUrl(value: unknown) {
  try {
    return checkConnectionUrl(typeof value === "string" ? value.trim() : "").href;
  } catch (error) {
    if (error instanceof ConnectionFetchError) throw new ConnectionError(error.code === "blocked" ? "blocked" : "invalidUrl", error.message);
    throw error;
  }
}

function checkToken(value: unknown) {
  const token = typeof value === "string" ? value.trim() : "";
  if (!token || token.length > MAX_CONNECTION_TOKEN || /\s/.test(token)) throw new ConnectionError("invalidToken", "Paste the service's token");
  return token;
}

/**
 * What a `token` connection to `url` seals: the token, and the channel where the service wants one.
 * `kept` is the channel saved for the same address.
 */
function tokenSecrets(url: string, token: string, channel: unknown, kept?: string): ConnectionSecrets {
  if (!catalogEntryFor(url)?.api) return { token };
  const value = (typeof channel === "string" && channel.trim()) || kept || "";
  // It goes in a request header: printable ASCII, no spaces.
  if (!/^[\x21-\x7e]{1,200}$/.test(value)) throw new ConnectionError("invalidChannel", "Enter the API channel");
  return { token, channel: value };
}

/**
 * The OAuth app an owner entered: its client ID, and its secret if it has one. A secret left empty
 * keeps `kept`'s, when that is the same app.
 */
function checkClient(value: ConnectionInput["oauthClient"], kept?: OwnOAuthClient): OwnOAuthClient {
  const clientId = typeof value?.clientId === "string" ? value.clientId.trim() : "";
  if (!clientId || clientId.length > MAX_CONNECTION_CLIENT_ID || /\s/.test(clientId)) throw new ConnectionError("invalidClient", "Paste the app's client ID");
  const secret = typeof value?.clientSecret === "string" ? value.clientSecret.trim() : "";
  if (secret.length > MAX_CONNECTION_TOKEN || /\s/.test(secret)) throw new ConnectionError("invalidClient", "Paste the app's client secret");
  const clientSecret = secret || (kept?.client_id === clientId ? kept.client_secret : undefined);
  return clientSecret ? { client_id: clientId, client_secret: clientSecret } : { client_id: clientId };
}

export const newEventSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

/** The connection with this id, for an owner of its workspace. */
export async function ownedConnection(userId: string, connectionId: string): Promise<ConnectionRow> {
  const [found] = await db.select().from(connection).where(eq(connection.id, connectionId)).limit(1);
  if (!found) throw new ConnectionError("notFound", "Connection not found");
  await requireMembership(userId, found.workspaceId, "owner").catch((error) => {
    if (error instanceof AccessError && !(error instanceof ConnectedAppReadOnlyError)) throw new ConnectionError("notFound", "Connection not found");
    throw error;
  });
  return found;
}

async function ownedAgentIn(userId: string, agentId: string) {
  const [agent] = await db.select().from(workspaceAgent).where(eq(workspaceAgent.id, agentId)).limit(1);
  if (!agent) throw new ConnectionError("notFound", "Agent not found");
  await requireMembership(userId, agent.workspaceId, "owner").catch((error) => {
    if (error instanceof AccessError && !(error instanceof ConnectedAppReadOnlyError)) throw new ConnectionError("notFound", "Agent not found");
    throw error;
  });
  return agent;
}

export async function listConnections(userId: string, workspaceId: string): Promise<ConnectionView[]> {
  await requireMembership(userId, workspaceId, "owner");
  const rows = await db.select().from(connection).where(eq(connection.workspaceId, workspaceId)).orderBy(connection.createdAt);
  return rows.map(viewConnection);
}

export async function getConnection(userId: string, connectionId: string): Promise<ConnectionView> {
  return viewConnection(await ownedConnection(userId, connectionId));
}

/**
 * Lists a connection's tools again and saves where it stands: ready, waiting for a sign-in, or
 * failing (with why). Never throws for the service's sake: the status says it.
 */
async function refresh(row: ConnectionRow): Promise<ConnectionRow> {
  if (row.authType === "oauth" && !secretsOf(row).oauth?.tokens) {
    const [saved] = await db.update(connection).set({ status: "needsAuth", statusError: null }).where(eq(connection.id, row.id)).returning();
    return saved;
  }
  try {
    const tools = await listConnectionTools(row);
    const [saved] = await db.update(connection).set({ tools, toolsAt: new Date(), status: "ready", statusError: null }).where(eq(connection.id, row.id)).returning();
    return saved;
  } catch (error) {
    const failure = error instanceof ConnectionClientError ? error : new ConnectionClientError("notMcp", String(error));
    const status = failure.code === "unauthorized" && row.authType === "oauth" ? "needsAuth" : "error";
    // Refusing to list its tools makes it no server for agents either.
    const code = failure.code === "tool" ? "notMcp" : failure.code;
    const [saved] = await db
      .update(connection)
      .set({ status, statusError: redactText(`${code}: ${failure.message}`).slice(0, 300) })
      .where(eq(connection.id, row.id))
      .returning();
    return saved;
  }
}

/** Adds a connection; a token or open one is tried at once, an OAuth one waits for a sign-in. */
export async function createConnection(userId: string, workspaceId: string, input: ConnectionInput): Promise<ConnectionView> {
  await requireMembership(userId, workspaceId, "owner");
  const name = checkName(input.name);
  const icon = checkIcon(input.icon);
  const url = checkUrl(input.url);
  const authType = isConnectionAuthType(input.authType) ? input.authType : "oauth";
  const eventPreset = isEventPreset(input.eventPreset) ? input.eventPreset : "hmac";
  const secrets: ConnectionSecrets =
    authType === "token" ? tokenSecrets(url, checkToken(input.token), input.channel) : authType === "oauth" && input.oauthClient ? { ownClient: checkClient(input.oauthClient) } : {};
  const created = await db.transaction(async (tx) => {
    const existing = await tx.select({ slug: connection.slug }).from(connection).where(eq(connection.workspaceId, workspaceId));
    if (existing.length >= MAX_CONNECTIONS) throw new ConnectionError("tooMany", `A workspace has at most ${MAX_CONNECTIONS} connections`, { max: String(MAX_CONNECTIONS) });
    const [row] = await tx
      .insert(connection)
      .values({
        workspaceId,
        name,
        icon,
        slug: connectionSlug(name, new Set(existing.map((e) => e.slug))),
        url,
        authType,
        secrets: authType === "none" ? null : sealJson(secrets),
        status: "needsAuth",
        eventPreset,
        eventSecret: seal(newEventSecret()),
        createdBy: userId,
      })
      .returning();
    return row;
  });
  await recordAudit({ workspaceId, actorId: userId, action: "connection.created", target: { type: "connection", id: created.id, label: name }, details: auditDetails(created) });
  return viewConnection(authType === "oauth" ? created : await refresh(created));
}

/** Changes a connection; a new address or way to sign in signs it out (an OAuth one waits for a new sign-in). */
export async function updateConnection(userId: string, connectionId: string, input: ConnectionInput): Promise<ConnectionView> {
  const current = await ownedConnection(userId, connectionId);
  const set: Partial<ConnectionRow> = {};
  if (input.name !== undefined) set.name = checkName(input.name);
  if (input.icon !== undefined) set.icon = checkIcon(input.icon);
  if (input.url !== undefined) set.url = checkUrl(input.url);
  if (input.authType !== undefined && isConnectionAuthType(input.authType)) set.authType = input.authType;
  if (input.eventPreset !== undefined && isEventPreset(input.eventPreset)) set.eventPreset = input.eventPreset;
  const authType = set.authType ?? current.authType;
  const moved = set.url !== undefined && set.url !== current.url;
  const reconnect = moved || authType !== current.authType || input.token !== undefined || Boolean(input.channel) || input.oauthClient !== undefined;
  if (reconnect) {
    if (authType === "token") {
      // A token goes only to the server it was given for: a new address needs it pasted again, or
      // an owner could send a token they never saw to a server of their own.
      if (moved && input.token === undefined) throw new ConnectionError("tokenForNewUrl", "Paste the token again for the new address");
      const kept = secretsOf(current);
      const token = input.token !== undefined ? checkToken(input.token) : kept.token ?? checkToken("");
      set.secrets = sealJson(tokenSecrets(set.url ?? current.url, token, input.channel, moved ? undefined : kept.channel));
    } else if (authType === "none") set.secrets = null;
    else {
      // OAuth: what the old service gave is no good for a new one. The owner's app stays, but not
      // for a new address unless entered again: its secret goes only where it was given for.
      const kept = current.authType === "oauth" ? secretsOf(current).ownClient : undefined;
      if (moved && kept && input.oauthClient === undefined) throw new ConnectionError("clientForNewUrl", "Enter the app's client ID again for the new address");
      const ownClient = input.oauthClient === null ? undefined : input.oauthClient ? checkClient(input.oauthClient, moved ? undefined : kept) : kept;
      set.secrets = sealJson(ownClient ? { ownClient } : {});
    }
    set.status = "needsAuth";
    set.statusError = null;
  }
  if (moved) {
    // Another server's tools may share names with these but do something else: classes and what
    // agents and the chat were allowed start over, and its tools are listed afresh.
    set.tools = [];
    set.kinds = {};
    set.chatTools = [];
    set.toolsAt = null;
  }
  const { updated, grantsRemoved } = await db.transaction(async (tx) => {
    const [row] = await tx.update(connection).set(set).where(eq(connection.id, connectionId)).returning();
    const removed = moved ? await tx.delete(agentGrant).where(eq(agentGrant.connectionId, connectionId)).returning({ agentId: agentGrant.agentId }) : [];
    if (moved) await tx.delete(agentToolRule).where(eq(agentToolRule.connectionId, connectionId));
    return { updated: row, grantsRemoved: removed.length };
  });
  if (reconnect) dropClient(connectionId);
  await recordAudit({
    workspaceId: current.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: connectionId, label: updated.name },
    details: {
      ...auditDetails(updated),
      previous: auditDetails(current),
      tokenChanged: input.token !== undefined || undefined,
      channelChanged: Boolean(input.channel) || undefined,
      clientChanged: input.oauthClient !== undefined || undefined,
      ...(grantsRemoved ? { grantsRemoved } : {}),
    },
  });
  return viewConnection(reconnect && authType !== "oauth" ? await refresh(updated) : updated);
}

/** Lists a connection's tools again (they may have changed at the service). */
export async function refreshConnection(userId: string, connectionId: string): Promise<ConnectionView> {
  const row = await ownedConnection(userId, connectionId);
  dropClient(row.id);
  return viewConnection(await refresh(row));
}

/** Classes a tool as reading or writing (null: as the server marked it). */
export async function setToolKind(userId: string, connectionId: string, tool: string, kind: ToolKind | null): Promise<ConnectionView> {
  const row = await ownedConnection(userId, connectionId);
  const found = row.tools.find((t) => t.name === tool);
  if (!found) throw new ConnectionError("unknownTool", "No such tool");
  const kinds = { ...row.kinds };
  if (kind === null || kind === found.hinted) delete kinds[tool];
  else kinds[tool] = kind;
  const tools = row.tools.map((t) => (t.name === tool ? { ...t, kind: kinds[tool] ?? t.hinted } : t));
  const [updated] = await db.update(connection).set({ kinds, tools }).where(eq(connection.id, connectionId)).returning();
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: connectionId, label: row.name },
    details: { ...auditDetails(updated), tool, kind: kinds[tool] ?? found.hinted },
  });
  return viewConnection(updated);
}

/**
 * Sets the tools of a connection the workspace's AI chat may call (none: the chat doesn't use it).
 * The chat calls them with the connection's credentials, for any member who asks.
 */
export async function setChatTools(userId: string, connectionId: string, tools: string[]): Promise<ConnectionView> {
  const row = await ownedConnection(userId, connectionId);
  const known = new Set(row.tools.map((t) => t.name));
  const unknown = tools.find((t) => !known.has(t));
  if (unknown) throw new ConnectionError("unknownTool", `No tool "${unknown}"`, { tool: unknown });
  const chosen = [...new Set(tools)];
  const [updated] = await db.update(connection).set({ chatTools: chosen }).where(eq(connection.id, connectionId)).returning();
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: connectionId, label: row.name },
    details: { ...auditDetails(row), chatTools: chosen, previousChatTools: row.chatTools },
  });
  return viewConnection(updated);
}

/** Removes a connection: its credentials, the tools agents had on it and its triggers go with it. */
export async function deleteConnection(userId: string, connectionId: string): Promise<void> {
  const row = await ownedConnection(userId, connectionId);
  await db.delete(connection).where(eq(connection.id, connectionId));
  dropClient(connectionId);
  await recordAudit({ workspaceId: row.workspaceId, actorId: userId, action: "connection.deleted", target: { type: "connection", id: connectionId, label: row.name }, details: auditDetails(row) });
}

// ---------------------------------------------------------------------------------- OAuth

/** Begins signing in to a connection's service: the address to send the browser to (null: already signed in). */
export async function beginConnectionOAuth(userId: string, connectionId: string): Promise<{ url: string } | null> {
  const row = await ownedConnection(userId, connectionId);
  if (row.authType !== "oauth") throw new ConnectionError("oauthFailed", "This connection doesn't sign in with OAuth");
  await db.delete(connectionOauth).where(lte(connectionOauth.createdAt, new Date(Date.now() - OAUTH_STATE_MS)));
  let started: Awaited<ReturnType<typeof startOAuth>>;
  try {
    started = await startOAuth(row);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.update(connection).set({ status: "error", statusError: redactText(`oauth: ${message}`).slice(0, 300) }).where(eq(connection.id, row.id));
    // The service takes registrations but turned Leafdesk's down: say why, in its words.
    if (error instanceof RegistrationRejectedError && !ownClientOf(row)) throw registrationRejected(error);
    // The service signs in only apps registered with it, and none is set.
    if (/dynamic client registration/i.test(message) && !ownClientOf(row)) throw new ConnectionError("needsClient", message);
    throw new ConnectionError("oauthFailed", message);
  }
  if (!started) {
    await refresh(await ownedConnection(userId, connectionId));
    return null;
  }
  await db.insert(connectionOauth).values({ state: started.state, connectionId, userId, data: sealJson({ verifier: started.verifier }) });
  return { url: started.url.href };
}

/**
 * A service's refusal of Leafdesk's registration (RFC 7591): one that won't send sign-ins back to
 * Leafdesk's address names that address, for the service's admin to allow; any other gives the
 * service's reason.
 */
function registrationRejected(error: RegistrationRejectedError): ConnectionError {
  let body: { error?: unknown; error_description?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(error.body);
    if (parsed && typeof parsed === "object") body = parsed;
  } catch {
    // Not the JSON error the RFC asks for: only the status is known.
  }
  if (body.error === "invalid_redirect_uri") return new ConnectionError("redirectRejected", error.message, { address: oauthRedirectUrl() });
  const reason = [body.error_description, body.error].find((value): value is string => typeof value === "string" && value.trim() !== "");
  return new ConnectionError("registrationRejected", error.message, { reason: (reason ?? `HTTP ${error.status}`).trim().slice(0, 200) });
}

/** Where a sign-in begun with `state` should send the browser back to, whatever became of it. */
export async function oauthReturnOf(state: string): Promise<{ workspaceId: string; connectionId: string } | null> {
  const [found] = await db
    .select({ workspaceId: connection.workspaceId, connectionId: connection.id })
    .from(connectionOauth)
    .innerJoin(connection, eq(connection.id, connectionOauth.connectionId))
    .where(eq(connectionOauth.state, state))
    .limit(1);
  return found ?? null;
}

/**
 * The browser came back from the service: finishes the sign-in begun with `state`, by the same
 * person, still an owner. Returns the connection, signed in and its tools listed.
 */
export async function completeConnectionOAuth(userId: string, input: { state: string; code: string; iss?: string }): Promise<{ connection: ConnectionView; workspaceId: string }> {
  // Only the person who began it takes the sign-in: someone else's request leaves it waiting.
  const [pending] = await db
    .delete(connectionOauth)
    .where(and(eq(connectionOauth.state, input.state), eq(connectionOauth.userId, userId)))
    .returning();
  if (!pending || pending.createdAt.getTime() < Date.now() - OAUTH_STATE_MS) {
    throw new ConnectionError("oauthFailed", "This sign-in expired or was begun by someone else; begin it again");
  }
  const row = await ownedConnection(userId, pending.connectionId);
  const { verifier } = JSON.parse(open(pending.data)) as { verifier: string };
  try {
    await finishOAuth(row, verifier, input.code, input.iss);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.update(connection).set({ status: "needsAuth", statusError: redactText(`oauth: ${message}`).slice(0, 300) }).where(eq(connection.id, row.id));
    throw new ConnectionError("oauthFailed", message);
  }
  const signedIn = await refresh(await ownedConnection(userId, row.id));
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: row.id, label: row.name },
    details: { ...auditDetails(row), signedIn: true },
  });
  return { connection: viewConnection(signedIn), workspaceId: row.workspaceId };
}

/** Forgets what the service gave at sign-in: the connection waits for a new sign-in. */
export async function signOutConnection(userId: string, connectionId: string): Promise<ConnectionView> {
  const row = await ownedConnection(userId, connectionId);
  const ownClient = row.authType === "oauth" ? secretsOf(row).ownClient : undefined;
  const [updated] = await db
    .update(connection)
    .set({ secrets: row.authType === "token" ? row.secrets : row.authType === "none" ? null : sealJson(ownClient ? { ownClient } : {}), status: "needsAuth", statusError: null })
    .where(eq(connection.id, connectionId))
    .returning();
  dropClient(connectionId);
  await recordAudit({ workspaceId: row.workspaceId, actorId: userId, action: "connection.updated", target: { type: "connection", id: connectionId, label: row.name }, details: { ...auditDetails(row), signedOut: true } });
  return viewConnection(updated);
}

// --------------------------------------------------------------------------------- events

/** The secret a connection's events are signed with, for an owner to give the sender. */
export async function revealEventSecret(userId: string, connectionId: string): Promise<string> {
  const row = await ownedConnection(userId, connectionId);
  return open(row.eventSecret);
}

/** A new secret for a connection's events (or, for Slack, the signing secret Slack shows). */
export async function setEventSecret(userId: string, connectionId: string, secret?: string): Promise<string> {
  const row = await ownedConnection(userId, connectionId);
  const value = secret === undefined ? newEventSecret() : secret.trim();
  if (!value || value.length > 500 || /\s/.test(value)) throw new ConnectionError("invalidToken", "Paste the signing secret");
  await db.update(connection).set({ eventSecret: seal(value) }).where(eq(connection.id, connectionId));
  await recordAudit({ workspaceId: row.workspaceId, actorId: userId, action: "connection.updated", target: { type: "connection", id: connectionId, label: row.name }, details: { ...auditDetails(row), eventSecretChanged: true } });
  return value;
}

export async function listConnectionEvents(userId: string, connectionId: string): Promise<ConnectionEventView[]> {
  await ownedConnection(userId, connectionId);
  const rows = await db.select().from(connectionEvent).where(eq(connectionEvent.connectionId, connectionId)).orderBy(desc(connectionEvent.receivedAt)).limit(50);
  return rows.map((e) => ({ id: e.id, eventType: e.eventType, status: e.status, note: e.note, receivedAt: e.receivedAt.toISOString() }));
}

// ------------------------------------------------------------------------------- triggers

const viewTrigger = (t: typeof connectionTrigger.$inferSelect): ConnectionTriggerView => ({
  id: t.id,
  connectionId: t.connectionId,
  agentId: t.agentId,
  eventType: t.eventType,
  prompt: t.prompt,
  enabled: t.enabled,
  trusted: t.trusted,
  createdAt: t.createdAt.toISOString(),
});

export type TriggerInput = { agentId?: string; eventType?: string | null; prompt?: string; enabled?: boolean; trusted?: boolean };

async function checkTriggerAgent(userId: string, row: ConnectionRow, agentId: unknown) {
  if (typeof agentId !== "string") throw new ConnectionError("invalidTrigger", "Pick an agent");
  const agent = await ownedAgentIn(userId, agentId);
  if (agent.workspaceId !== row.workspaceId || agent.archivedAt) throw new ConnectionError("invalidTrigger", "Pick an agent of this workspace");
  return agent;
}

const checkEventType = (value: unknown) => {
  if (value === null || value === undefined) return null;
  const type = typeof value === "string" ? value.trim().slice(0, MAX_TRIGGER_EVENT) : "";
  return type || null;
};

export async function listTriggers(userId: string, connectionId: string): Promise<ConnectionTriggerView[]> {
  await ownedConnection(userId, connectionId);
  const rows = await db.select().from(connectionTrigger).where(eq(connectionTrigger.connectionId, connectionId)).orderBy(connectionTrigger.createdAt);
  return rows.map(viewTrigger);
}

/** Throws unless the connection has room for one more trigger. */
export async function assertTriggerRoom(connectionId: string) {
  const [{ n }] = await db.select({ n: count() }).from(connectionTrigger).where(eq(connectionTrigger.connectionId, connectionId));
  if (n >= MAX_CONNECTION_TRIGGERS) throw new ConnectionError("tooMany", `A connection has at most ${MAX_CONNECTION_TRIGGERS} triggers`, { max: String(MAX_CONNECTION_TRIGGERS) });
}

export async function createTrigger(userId: string, connectionId: string, input: TriggerInput): Promise<ConnectionTriggerView> {
  const row = await ownedConnection(userId, connectionId);
  const agent = await checkTriggerAgent(userId, row, input.agentId);
  await assertTriggerRoom(connectionId);
  const [created] = await db
    .insert(connectionTrigger)
    .values({
      connectionId,
      agentId: agent.id,
      eventType: checkEventType(input.eventType),
      prompt: (input.prompt ?? "").trim().slice(0, MAX_AGENT_PROMPT),
      enabled: input.enabled ?? true,
      trusted: input.trusted === true,
      createdBy: userId,
    })
    .returning();
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: connectionId, label: row.name },
    details: { ...auditDetails(row), triggerAdded: { agent: agent.name, eventType: created.eventType, trusted: created.trusted } },
  });
  return viewTrigger(created);
}

export async function updateTrigger(userId: string, triggerId: string, input: TriggerInput): Promise<ConnectionTriggerView> {
  const [trigger] = await db.select().from(connectionTrigger).where(eq(connectionTrigger.id, triggerId));
  if (!trigger) throw new ConnectionError("notFound", "Trigger not found");
  const row = await ownedConnection(userId, trigger.connectionId);
  const set: Partial<typeof connectionTrigger.$inferInsert> = {};
  if (input.agentId !== undefined) set.agentId = (await checkTriggerAgent(userId, row, input.agentId)).id;
  if (input.eventType !== undefined) set.eventType = checkEventType(input.eventType);
  if (input.prompt !== undefined) set.prompt = input.prompt.trim().slice(0, MAX_AGENT_PROMPT);
  if (input.enabled !== undefined) set.enabled = Boolean(input.enabled);
  if (input.trusted !== undefined) set.trusted = input.trusted === true;
  const [updated] = await db.update(connectionTrigger).set(set).where(eq(connectionTrigger.id, triggerId)).returning();
  const agentName = async (id: string) => (await db.select({ name: workspaceAgent.name }).from(workspaceAgent).where(eq(workspaceAgent.id, id)))[0]?.name ?? null;
  const summary = async (t: typeof trigger) => ({ agent: await agentName(t.agentId), eventType: t.eventType, prompt: t.prompt.slice(0, 200), enabled: t.enabled, trusted: t.trusted });
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: row.id, label: row.name },
    details: { ...auditDetails(row), triggerChanged: await summary(updated), previousTrigger: await summary(trigger) },
  });
  return viewTrigger(updated);
}

export async function deleteTrigger(userId: string, triggerId: string): Promise<void> {
  const [trigger] = await db.select().from(connectionTrigger).where(eq(connectionTrigger.id, triggerId));
  if (!trigger) throw new ConnectionError("notFound", "Trigger not found");
  const row = await ownedConnection(userId, trigger.connectionId);
  await db.delete(connectionTrigger).where(eq(connectionTrigger.id, triggerId));
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: row.id, label: row.name },
    details: { ...auditDetails(row), triggerRemoved: { eventType: trigger.eventType } },
  });
}

// --------------------------------------------------------------------------------- grants

/** The rules owners set on an agent's tools, by connection and tool. */
async function rulesOf(agentId: string): Promise<Map<string, Record<string, ToolRule>>> {
  const rows = await db.select().from(agentToolRule).where(eq(agentToolRule.agentId, agentId));
  const byConnection = new Map<string, Record<string, ToolRule>>();
  for (const row of rows) byConnection.set(row.connectionId, { ...byConnection.get(row.connectionId), [row.tool]: row.rule });
  return byConnection;
}

/** The tools of each connection an agent may use, with the rules set on them. */
export async function listAgentGrants(userId: string, agentId: string): Promise<AgentGrantView[]> {
  await ownedAgentIn(userId, agentId);
  const [rows, rules] = await Promise.all([db.select().from(agentGrant).where(eq(agentGrant.agentId, agentId)), rulesOf(agentId)]);
  return rows.map((g) => ({ connectionId: g.connectionId, tools: g.tools, rules: keptRules(rules.get(g.connectionId), g.tools) }));
}

/** The rules of the tools still chosen: a rule of a tool taken away is gone with it. */
const keptRules = (rules: Record<string, ToolRule> | undefined, tools: string[]) => Object.fromEntries(Object.entries(rules ?? {}).filter(([tool]) => tools.includes(tool)));

/**
 * The tools of each connection an agent may use, with the connections' names, for anyone the agent
 * is shared with (agents/sharing.ts): only the workspace's owners change them (setAgentGrant).
 */
export async function agentGrantSummary(userId: string, agentId: string): Promise<AgentGrantSummary[]> {
  const { agent } = await agentWithLevel(userId, agentId, "interact");
  const [rows, rules] = await Promise.all([
    db
      .select({ connectionId: agentGrant.connectionId, tools: agentGrant.tools, name: connection.name, icon: connection.icon })
      .from(agentGrant)
      .innerJoin(connection, eq(connection.id, agentGrant.connectionId))
      .where(and(eq(agentGrant.agentId, agent.id), eq(connection.workspaceId, agent.workspaceId)))
      .orderBy(connection.name),
    rulesOf(agent.id),
  ]);
  return rows.map((r) => ({ ...r, rules: keptRules(rules.get(r.connectionId), r.tools) }));
}

/**
 * Sets the tools of a connection an agent may use (none: takes the connection from it). Owners
 * only. `rules`, when given, replaces the rules on those tools (a tool it leaves out has none);
 * left out, the rules of the tools still chosen stay. A rule goes with its tool either way.
 */
export async function setAgentGrant(userId: string, agentId: string, connectionId: string, tools: string[], rules?: Record<string, ToolRule>): Promise<AgentGrantView[]> {
  const agent = await ownedAgentIn(userId, agentId);
  const row = await ownedConnection(userId, connectionId);
  if (row.workspaceId !== agent.workspaceId) throw new ConnectionError("notFound", "Connection not found");
  const known = new Set(row.tools.map((t) => t.name));
  const unknown = tools.find((t) => !known.has(t));
  if (unknown) throw new ConnectionError("unknownTool", `No tool "${unknown}"`, { tool: unknown });
  const chosen = [...new Set(tools)];
  const ruled = rules === undefined ? null : Object.entries(rules);
  // A rule is for a tool the agent may use.
  const stray = ruled?.find(([tool, rule]) => !chosen.includes(tool) || !isToolRule(rule));
  if (stray) throw new ConnectionError("unknownTool", `No tool "${stray[0]}" chosen to set a rule on`, { tool: stray[0] });
  const rulesBefore = (await rulesOf(agentId)).get(connectionId) ?? {};
  const [before] = await db.select().from(agentGrant).where(and(eq(agentGrant.agentId, agentId), eq(agentGrant.connectionId, connectionId)));
  const ruleOf = and(eq(agentToolRule.agentId, agentId), eq(agentToolRule.connectionId, connectionId));
  await db.transaction(async (tx) => {
    if (!chosen.length) await tx.delete(agentGrant).where(and(eq(agentGrant.agentId, agentId), eq(agentGrant.connectionId, connectionId)));
    else {
      await tx
        .insert(agentGrant)
        .values({ agentId, connectionId, tools: chosen })
        .onConflictDoUpdate({ target: [agentGrant.agentId, agentGrant.connectionId], set: { tools: chosen } });
    }
    if (ruled) {
      // Rules left as they were keep who set them, which an "allow" stands for.
      const kept = ruled.filter(([tool, rule]) => rulesBefore[tool] === rule).map(([tool]) => tool);
      await tx.delete(agentToolRule).where(kept.length ? and(ruleOf, notInArray(agentToolRule.tool, kept)) : ruleOf);
      const added = ruled.filter(([tool, rule]) => rulesBefore[tool] !== rule);
      if (added.length) await tx.insert(agentToolRule).values(added.map(([tool, rule]) => ({ agentId, connectionId, tool, rule, setBy: userId })));
    } else if (chosen.length) await tx.delete(agentToolRule).where(and(ruleOf, notInArray(agentToolRule.tool, chosen)));
    else await tx.delete(agentToolRule).where(ruleOf);
  });
  const rulesNow = ruled ? Object.fromEntries(ruled) : keptRules(rulesBefore, chosen);
  await recordAudit({
    workspaceId: row.workspaceId,
    actorId: userId,
    action: "connection.updated",
    target: { type: "connection", id: connectionId, label: row.name },
    details: {
      ...auditDetails(row),
      agent: agent.name,
      tools: chosen,
      previousTools: before?.tools ?? [],
      ...(JSON.stringify(rulesNow) !== JSON.stringify(rulesBefore) ? { rules: rulesNow, previousRules: rulesBefore } : {}),
    },
  });
  return listAgentGrants(userId, agentId);
}
