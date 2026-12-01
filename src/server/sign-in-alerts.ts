/**
 * An email to the account's owner when it is signed in on a new device (rule pure in
 * lib/sign-in-alerts.ts): sent after Better Auth makes the session (`session.create.after` in
 * lib/auth.ts), naming the browser, system and address, with a link to Account > Security, where
 * the session can be signed out. Never on Leafdesk on this computer (one person) or without a mail
 * server; a failure only logs.
 */
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { db } from "@/db";
import { session as sessionTable, user } from "@/db/schema";
import { env } from "@/lib/env";
import { isNewDevice } from "@/lib/sign-in-alerts";
import { parseUserAgent } from "@/lib/user-agent";
import { mailStatus, sendMail } from "@/server/mail";
import { recipientLocale } from "@/server/mail/locale";
import { emailTranslator, newSignInEmail } from "@/server/mail/templates";

/** Other sessions this old or newer count as the person's devices. */
const DEVICE_DAYS = 90;
/** The most other sessions compared. */
const COMPARED = 50;

export async function alertNewSignIn(signIn: { id: string; userId: string; userAgent?: string | null; ipAddress?: string | null }): Promise<boolean> {
  if (env.localMode || mailStatus() === "disabled") return false;
  const since = new Date(Date.now() - DEVICE_DAYS * 86_400_000);
  const others = await db
    .select({ userAgent: sessionTable.userAgent })
    .from(sessionTable)
    .where(and(eq(sessionTable.userId, signIn.userId), ne(sessionTable.id, signIn.id), gt(sessionTable.createdAt, since)))
    .orderBy(desc(sessionTable.createdAt))
    .limit(COMPARED);
  if (!isNewDevice(signIn.userAgent, others.map((o) => o.userAgent))) return false;
  const [owner] = await db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, signIn.userId));
  if (!owner) return false;
  const locale = await recipientLocale(signIn.userId, undefined);
  const t = emailTranslator(locale);
  const { browser, os } = parseUserAgent(signIn.userAgent);
  const device = browser && os ? t("newSignIn.device", { browser, os }) : (browser ?? os ?? t("newSignIn.unknownDevice"));
  const mail = newSignInEmail(locale, { name: owner.name, device, ip: signIn.ipAddress || null, url: `${env.appUrl}/account?tab=security` });
  await sendMail({ to: owner.email, ...mail });
  return true;
}
