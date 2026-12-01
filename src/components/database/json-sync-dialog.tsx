"use client";

import { RefreshCw } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { stopJsonSyncAction, syncJsonNowAction, updateJsonSyncAction } from "@/app/actions/json-sync";
import { read } from "@/components/read";
import { Button, Dialog, DialogBody, DialogHeader, selectClass } from "@/components/ui";
import { JIRA_INTERVALS, jiraIntervalKey } from "@/lib/jira-sync";
import type { JsonSyncView } from "@/lib/json-sync";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/** The codes a feed's errors are worded by (import.json.errors); others read as failed. */
const WORDED = ["invalidSite", "invalidInput", "unauthorized", "forbidden", "notFound", "unreachable", "keyGone", "runAsGone", "accessLost", "alreadyRunning", "failed"] as const;

/**
 * A database synced from a JSON feed (lib/json-sync): its address (without the query, which may hold
 * a key), where the records are and which fields find and name them, when it last synced and what
 * went wrong, and, for people with full access to the database, how often, syncing now and
 * stopping. A new address or header is a new sync: stop this one and set it up again. Loaded the
 * first time it opens.
 */
export default function JsonSyncDialog({ databaseId, onClose, onChanged }: { databaseId: string; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations("database");
  const ti = useTranslations("import");
  const tc = useTranslations("common");
  const format = useFormatter();
  const [sync, setSync] = useState<JsonSyncView | null | "loading">("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    read("jsonSync", databaseId).then(
      (result) => live && (result.ok ? setSync(result.data) : (setSync(null), setError(result.error))),
      () => live && (setSync(null), setError(tc("genericError"))),
    );
    return () => {
      live = false;
    };
  }, [databaseId, tc]);

  async function act<T>(call: () => Promise<Result<T>>, done?: (data: T) => void) {
    setBusy(true);
    setError(null);
    try {
      const result = await call();
      if (!result.ok) return setError(result.error);
      done?.(result.data);
      onChanged();
    } catch {
      setError(tc("genericError"));
    } finally {
      setBusy(false);
    }
  }

  const worded = (code: string) => ti(`json.errors.${(WORDED as readonly string[]).includes(code) ? (code as (typeof WORDED)[number]) : "failed"}`);

  return (
    <Dialog open onClose={busy ? () => {} : onClose} className="max-w-lg">
      <DialogHeader title={t("jsonSync.title")} onClose={onClose} closeLabel={tc("close")} closeDisabled={busy} />
      <DialogBody className="max-h-[70vh] overflow-y-auto" aria-busy={busy}>
        {sync === "loading" ? (
          <p className="text-sm text-fg-muted">{tc("loading")}</p>
        ) : !sync ? null : (
          <>
            <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-fg-muted">{ti("json.url")}</dt>
              <dd className="min-w-0 truncate font-mono text-xs">{sync.siteUrl}</dd>
              {sync.query.path && (
                <>
                  <dt className="text-fg-muted">{ti("json.path")}</dt>
                  <dd className="font-mono text-xs">{sync.query.path}</dd>
                </>
              )}
              <dt className="text-fg-muted">{ti("json.keyField")}</dt>
              <dd className="font-mono text-xs">{sync.query.keyField}</dd>
              <dt className="text-fg-muted">{ti("json.titleField")}</dt>
              <dd className="font-mono text-xs">{sync.query.titleField}</dd>
              {sync.header && (
                <>
                  <dt className="text-fg-muted">{ti("json.headerName")}</dt>
                  <dd className="font-mono text-xs">{sync.header}</dd>
                </>
              )}
              <dt className="text-fg-muted">{ti("jira.every")}</dt>
              <dd>
                {sync.canManage ? (
                  <select
                    className={`${selectClass} h-7`}
                    aria-label={ti("jira.every")}
                    value={sync.intervalMinutes}
                    disabled={busy}
                    onChange={(e) => void act(() => updateJsonSyncAction(databaseId, { intervalMinutes: Number(e.target.value) }), setSync)}
                  >
                    {JIRA_INTERVALS.map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {ti(`jira.intervals.${jiraIntervalKey(minutes)}`)}
                      </option>
                    ))}
                  </select>
                ) : (
                  ti(`jira.intervals.${jiraIntervalKey(sync.intervalMinutes)}`)
                )}
              </dd>
            </dl>
            <p className="text-sm">
              {busy || sync.running
                ? t("jiraSync.running")
                : sync.lastRunAt
                  ? t("postgresSync.lastRun", { when: format.relativeTime(new Date(sync.lastRunAt), new Date()), count: sync.lastCount ?? 0 })
                  : t("jiraSync.never")}
            </p>
            {sync.lastError && (
              <p role="status" className="rounded-md border border-border bg-bg-subtle px-3 py-2 text-sm">
                {!sync.enabled && <span className="me-1.5 font-medium text-danger">{t("jiraSync.paused")}:</span>}
                {worded(sync.lastError)}
              </p>
            )}
            <p className="text-xs text-fg-muted">{t("jsonSync.overwrite")}</p>
            {sync.canManage ? (
              <>
                {error && (
                  <p role="alert" className="text-sm text-danger">
                    {error}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="primary" disabled={busy || sync.running} onClick={() => void act(() => syncJsonNowAction(databaseId), setSync)}>
                    <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                    {t("jiraSync.syncNow")}
                  </Button>
                  <Button
                    variant="ghost"
                    className="ms-auto text-danger hover:text-danger"
                    disabled={busy}
                    onClick={() => {
                      if (!confirm(t("jiraSync.stopConfirm"))) return;
                      void act(() => stopJsonSyncAction(databaseId), onClose);
                    }}
                  >
                    {t("jiraSync.stop")}
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-xs text-fg-muted">{t("jiraSync.viewOnly")}</p>
            )}
          </>
        )}
        {(!sync || sync === "loading") && error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </DialogBody>
    </Dialog>
  );
}
