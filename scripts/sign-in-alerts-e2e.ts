/**
 * End-to-end check of the new sign-in email (server/sign-in-alerts.ts) through Better Auth itself:
 * signing up says nothing, signing in again from the same browser says nothing, signing in from
 * another browser and system emails the owner naming them and the address, and that device is
 * known from then on. Mail goes to the console (no SMTP_URL), where the script reads it. Creates
 * its own account and deletes it afterwards.
 *
 *   pnpm tsx scripts/sign-in-alerts-e2e.ts
 *
 * Env: DATABASE_URL (read from .env when present). Migrations must be applied. Needs no server;
 * SMTP_URL must be unset and NODE_ENV not production, so mail is printed.
 */
export {};

try {
  process.loadEnvFile();
} catch {}
delete process.env.SMTP_URL;
delete process.env.SMTP_HOST;
delete process.env.DISABLE_SIGNUP;

// Imported after .env is loaded: the database client reads DATABASE_URL when it is created.
const { eq, inArray } = await import("drizzle-orm");
const { db } = await import("@/db");
const { user, workspace, workspaceMember } = await import("@/db/schema");
const { auth } = await import("@/lib/auth");
const { registerCollab } = await import("@/server/collab/bridge");

// Sign-up makes a personal workspace and its first page; nothing here needs live documents.
registerCollab({
  async pagesTrashed() {},
  broadcast() {},
  async setTitle() {},
  async disconnectUser() {},
  async readPage() {
    return { title: "", markdown: "", text: "" };
  },
  async disconnectLostAccess() {},
} as unknown as Parameters<typeof registerCollab>[0]);

let passed = 0;
function check(condition: unknown, label: string, detail?: unknown): asserts condition {
  if (!condition) {
    console.error(`FAIL  ${label}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    throw new Error(`Check failed: ${label}`);
  }
  passed++;
  console.log(`ok    ${label}`);
}

// Printed mail, read off the console.
const printed: string[] = [];
const info = console.info;
console.info = (...args: unknown[]) => {
  const text = args.map(String).join(" ");
  if (text.startsWith("[mail]")) printed.push(text);
  else info(...args);
};
const alertsTo = (email: string) => printed.filter((m) => m.includes(`To: ${email}`) && m.includes("Subject: New sign-in to your Leafdesk account"));
// The email is sent after the session is made, not awaited: give it a moment.
const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WINDOWS_FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";
const RUN = Date.now().toString(36);
const email = `sign-in-alerts-${RUN}@example.com`;
const password = "sign-in-alerts-e2e-123";
const from = (agent: string, ip: string) => new Headers({ "user-agent": agent, "x-forwarded-for": ip });
let userId: string | null = null;

try {
  const signedUp = await auth.api.signUpEmail({ body: { email, name: "Ada Alert", password }, headers: from(MAC_CHROME, "198.51.100.1") });
  userId = signedUp.user.id;
  await settle();
  check(alertsTo(email).length === 0, "signing up says nothing");

  await auth.api.signInEmail({ body: { email, password }, headers: from(MAC_CHROME, "198.51.100.2") });
  await settle();
  check(alertsTo(email).length === 0, "signing in again from the same browser says nothing");

  await auth.api.signInEmail({ body: { email, password }, headers: from(WINDOWS_FIREFOX, "203.0.113.9") });
  await settle();
  const [alert] = alertsTo(email);
  check(alertsTo(email).length === 1, "signing in from another browser and system emails the owner", printed);
  check(alert.includes("Firefox") && alert.includes("Windows"), "…naming the browser and system", alert);
  check(alert.includes("/account?tab=security"), "…with a link to the sessions");

  await auth.api.signInEmail({ body: { email, password }, headers: from(WINDOWS_FIREFOX, "203.0.113.10") });
  await settle();
  check(alertsTo(email).length === 1, "that device is known from then on");

  console.log(`\n${passed} checks passed`);
} finally {
  console.info = info;
  if (userId) {
    const owned = await db.select({ id: workspaceMember.workspaceId }).from(workspaceMember).where(eq(workspaceMember.userId, userId));
    if (owned.length) await db.delete(workspace).where(inArray(workspace.id, owned.map((w) => w.id)));
    await db.delete(user).where(eq(user.id, userId));
  }
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
