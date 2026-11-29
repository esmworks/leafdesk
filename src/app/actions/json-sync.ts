"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { databaseSeedNames } from "@/app/actions/seed-names";
import type { ActionResult } from "@/app/actions/workspaces";
import type { ImportResult } from "@/lib/import/result";
import type { JsonPreview, JsonSyncView } from "@/lib/json-sync";
import { AccessError } from "@/server/access";
import { isAiError } from "@/server/ai";
import { JiraError } from "@/server/jira-sync/client";
import { createJsonSync, getJsonSync, previewJsonFeed, stopJsonSync, syncJsonNow, updateJsonSync } from "@/server/json-sync/manage";
import { requireUserId } from "@/server/session";
import { SyncSetupLimited } from "@/server/sync-setup";
import { TeamspaceError } from "@/server/teamspaces";

// JSON feed syncs (see server/json-sync): read and set up from the import dialog, looked after
// from the database's sync dialog. Expected failures come back translated.

/** The codes a feed's errors are worded by (import.json.errors). */
const CODES = ["invalidSite", "invalidInput", "unauthorized", "forbidden", "notFound", "unreachable", "keyGone", "runAsGone", "accessLost", "alreadyRunning", "failed"] as const;

async function run<T>(fn: (userId: string) => Promise<T>): Promise<ActionResult<T>> {
  const userId = await requireUserId();
  try {
    return { ok: true, data: await fn(userId) };
  } catch (error) {
    if (error instanceof JiraError) {
      const t = await getTranslations("import.json.errors");
      const code = (CODES as readonly string[]).includes(error.code) ? (error.code as (typeof CODES)[number]) : "failed";
      return { ok: false, error: t(code), code };
    }
    if (error instanceof SyncSetupLimited) return { ok: false, error: (await getTranslations("import.errors"))("rateLimited") };
    if (error instanceof AccessError || error instanceof TeamspaceError) return { ok: false, error: (await getTranslations("database.errors"))("accessDenied") };
    if (isAiError(error)) return { ok: false, error: (await getTranslations("ai.errors"))(error.code, { seconds: 0 }) };
    console.error("[json sync action]", error);
    return { ok: false, error: (await getTranslations("common"))("genericError") };
  }
}

export type JsonFeedRequest = { workspaceId: string; url: string; headerName: string; headerValue: string; path: string };

/** Reads a feed and proposes its fields (nothing is kept), in the person's language. */
export async function previewJsonFeedAction(value: JsonFeedRequest): Promise<ActionResult<JsonPreview>> {
  const locale = await getLocale();
  return run((userId) =>
    previewJsonFeed(userId, String(value?.workspaceId ?? ""), { url: value?.url, headerName: value?.headerName, headerValue: value?.headerValue, path: value?.path }, locale),
  );
}

export type JsonSyncSetup = JsonFeedRequest & {
  parentId: string | null;
  /** A teamspace id, "private", or undefined for the default teamspace (as the import route takes it). */
  teamspaceId?: string;
  title?: string;
  proposal: unknown;
  intervalMinutes: unknown;
};

/** Makes a database from a feed's records and keeps it in step (answered like an import). */
export async function createJsonSyncAction(value: JsonSyncSetup): Promise<ActionResult<ImportResult>> {
  return run(async (userId) => {
    const space = value?.teamspaceId;
    const result = await createJsonSync(
      { userId },
      {
        workspaceId: String(value?.workspaceId ?? ""),
        parentId: typeof value?.parentId === "string" && value.parentId ? value.parentId : null,
        teamspaceId: space === "private" ? null : typeof space === "string" && space ? space : undefined,
        title: typeof value?.title === "string" ? value.title : undefined,
        url: value?.url,
        headerName: value?.headerName,
        headerValue: value?.headerValue,
        path: value?.path,
        proposal: value?.proposal,
        intervalMinutes: value?.intervalMinutes,
        seedNames: await databaseSeedNames().catch(() => undefined),
      },
    );
    revalidatePath(`/w/${value.workspaceId}`, "layout");
    return result;
  });
}

export async function getJsonSyncAction(databaseId: string): Promise<ActionResult<JsonSyncView | null>> {
  return run((userId) => getJsonSync(userId, String(databaseId)));
}

export async function syncJsonNowAction(databaseId: string): Promise<ActionResult<JsonSyncView>> {
  return run((userId) => syncJsonNow(userId, String(databaseId)));
}

export async function updateJsonSyncAction(databaseId: string, patch: { intervalMinutes?: unknown }): Promise<ActionResult<JsonSyncView>> {
  return run((userId) => updateJsonSync(userId, String(databaseId), { intervalMinutes: patch?.intervalMinutes }));
}

export async function stopJsonSyncAction(databaseId: string): Promise<ActionResult> {
  return run(async (userId) => {
    await stopJsonSync(userId, String(databaseId));
    return undefined;
  });
}
