import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { QuickTask } from "@/components/workspace/quick-task";
import { avatarSrc } from "@/lib/avatar";
import { dayString, localDay } from "@/lib/time-zone";
import { isGuest } from "@/server/access";
import { listWorkspaces } from "@/server/pages";
import { requireUser, requireWorkspaceSession } from "@/server/session";
import { workspacePeople } from "@/server/workspaces";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("home.quickTask");
  return { title: t("documentTitle"), robots: { index: false } };
}

/**
 * Where the desktop app's quick add shortcut lands (desktop/src/global-shortcut.ts), in a small
 * window of its own: the New task form of My tasks for the workspace its window shows
 * (`?workspace=`, else the person's first), adding to the person's own list (server/own-tasks.ts).
 * Guests have no list of their own, so they get a line saying so.
 */
export default async function QuickTaskPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [user, query] = await Promise.all([requireUser(), searchParams]);
  const workspaces = await listWorkspaces(user.id);
  if (!workspaces.length) redirect("/");
  const wanted = Array.isArray(query.workspace) ? query.workspace[0] : query.workspace;
  const chosen = workspaces.find((w) => w.id === wanted) ?? workspaces[0];
  await requireWorkspaceSession(chosen.id);
  const [timeZone, locale] = await Promise.all([getTimeZone(), getLocale()]);
  const adds = !isGuest(chosen.role);
  const people = adds
    ? (await workspacePeople(chosen.id))
        .filter((p) => p.id !== user.id)
        .map((p) => ({ id: p.id, name: p.name, image: avatarSrc(p.image) }))
        .sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: "base" }))
    : [];
  return (
    <QuickTask
      workspaceId={chosen.id}
      workspaceName={chosen.name}
      today={dayString(localDay(Date.now(), timeZone))}
      people={people}
      adds={adds}
    />
  );
}
