"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { databaseSeedNames } from "@/app/actions/seed-names";
import type { ActionResult } from "@/app/actions/workspaces";
import type { ImportResult } from "@/lib/import/result";
import type { KolaybiSource, KolaybiSyncView } from "@/lib/kolaybi-sync";
import { AccessError } from "@/server/access";
import { JiraError } from "@/server/jira-sync/client";
import { createKolaybiSync, getKolaybiSync, kolaybiSources, stopKolaybiSync, syncKolaybiNow, updateKolaybiSync, type KolaybiSyncPatch } from "@/server/kolaybi-sync/manage";
import { requireUserId } from "@/server/session";
import { SyncSetupLimited } from "@/server/sync-setup";
import { TeamspaceError } from "@/server/teamspaces";

// KolayBi syncs (see server/kolaybi-sync): set up from the import dialog, looked after from each
// database's sync dialog. Expected failures come back translated, with KolayBi's own words for a
// refused read: Next.js hides thrown messages.

async function run<T>(fn: (userId: string) => Promise<T>): Promise<ActionResult<T>> {
  const userId = await requireUserId();
  try {
    return { ok: true, data: await fn(userId) };
  } catch (error) {
    if (error instanceof JiraError) {
      const t = await getTranslations("import.kolaybi.errors");
      const message = t(error.code);
      return { ok: false, error: error.code === "badQuery" && error.detail ? `${message} ${error.detail}` : message, code: error.code };
    }
    if (error instanceof SyncSetupLimited) {
      const t = await getTranslations("import.errors");
      return { ok: false, error: t("rateLimited") };
    }
    if (error instanceof AccessError || error instanceof TeamspaceError) {
      const t = await getTranslations("database.errors");
      return { ok: false, error: t("accessDenied") };
    }
    console.error("[kolaybi sync action]", error);
    const t = await getTranslations("common");
    return { ok: false, error: t("genericError") };
  }
}

/** The KolayBi connections the person may sync through. */
export async function kolaybiSourcesAction(workspaceId: string): Promise<ActionResult<KolaybiSource[]>> {
  return run((userId) => kolaybiSources(userId, String(workspaceId ?? "")));
}

export type KolaybiSyncSetup = {
  workspaceId: string;
  parentId: string | null;
  /** A teamspace id; anything else is private to the person. */
  teamspaceId?: string;
  title?: string;
  connectionId: string;
  intervalMinutes: unknown;
};

/** Makes the databases of a company's books and keeps them in step (answered like an import). */
export async function createKolaybiSyncAction(value: KolaybiSyncSetup): Promise<ActionResult<ImportResult>> {
  return run(async (userId) => {
    const space = value?.teamspaceId;
    const result = await createKolaybiSync(
      { userId },
      {
        workspaceId: String(value?.workspaceId ?? ""),
        parentId: typeof value?.parentId === "string" && value.parentId ? value.parentId : null,
        teamspaceId: typeof space === "string" && space && space !== "private" ? space : null,
        title: typeof value?.title === "string" ? value.title : undefined,
        connectionId: value?.connectionId,
        intervalMinutes: value?.intervalMinutes,
        seedNames: await databaseSeedNames().catch(() => undefined),
      },
    );
    revalidatePath(`/w/${value.workspaceId}`, "layout");
    return result;
  });
}

export async function getKolaybiSyncAction(databaseId: string): Promise<ActionResult<KolaybiSyncView | null>> {
  return run((userId) => getKolaybiSync(userId, String(databaseId)));
}

export async function syncKolaybiNowAction(databaseId: string): Promise<ActionResult<KolaybiSyncView>> {
  return run((userId) => syncKolaybiNow(userId, String(databaseId)));
}

export async function updateKolaybiSyncAction(databaseId: string, patch: KolaybiSyncPatch): Promise<ActionResult<KolaybiSyncView>> {
  return run((userId) => updateKolaybiSync(userId, String(databaseId), { intervalMinutes: patch?.intervalMinutes, connectionId: patch?.connectionId }));
}

export async function stopKolaybiSyncAction(databaseId: string): Promise<ActionResult> {
  return run(async (userId) => {
    await stopKolaybiSync(userId, String(databaseId));
    return undefined;
  });
}
