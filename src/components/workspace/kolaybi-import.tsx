"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { kolaybiSourcesAction } from "@/app/actions/kolaybi-sync";
import { Input } from "@/components/ui";
import { DEFAULT_JIRA_INTERVAL, JIRA_INTERVALS, jiraIntervalKey } from "@/lib/jira-sync";
import { KOLAYBI_TOOLS, type KolaybiSource } from "@/lib/kolaybi-sync";

const selectClass = "h-8 w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent disabled:opacity-60";
const labelClass = "mb-1 block text-xs font-medium text-fg-muted";

/** What the import dialog sends to set a KolayBi sync up, once a connection is chosen. */
export type KolaybiSetup = { connectionId: string; intervalMinutes: number; title: string };

/**
 * The import dialog's KolayBi tab: the connection to read through (the ones the person may use),
 * how often to sync, and the name and place of the page the databases go on. Tells the dialog the
 * setup (or null while there is no connection) as it changes.
 */
export function KolaybiTab({
  workspaceId,
  busy,
  inTeamspace,
  destinationPicker,
  onSetup,
}: {
  workspaceId: string;
  busy: boolean;
  /** The dialog was opened from a teamspace, whose people see what goes to its top level. */
  inTeamspace: boolean;
  destinationPicker: React.ReactNode;
  onSetup: (setup: KolaybiSetup | null) => void;
}) {
  const t = useTranslations("import");
  const tc = useTranslations("common");
  const [sources, setSources] = useState<KolaybiSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState<number>(DEFAULT_JIRA_INTERVAL);
  const [name, setName] = useState("");

  useEffect(() => {
    let live = true;
    kolaybiSourcesAction(workspaceId)
      .then((result) => {
        if (!live) return;
        if (!result.ok) return setError(result.error);
        setSources(result.data);
        setConnectionId(result.data[0]?.id ?? "");
      })
      .catch(() => live && setError(tc("genericError")));
    return () => {
      live = false;
    };
  }, [workspaceId, tc]);

  useEffect(() => {
    onSetup(connectionId ? { connectionId, intervalMinutes, title: name } : null);
  }, [connectionId, intervalMinutes, name, onSetup]);

  if (sources === null) {
    return error ? (
      <p role="alert" className="text-sm text-danger">
        {error}
      </p>
    ) : (
      <p className="text-sm text-fg-muted">{t("kolaybi.loading")}</p>
    );
  }
  if (!sources.length) {
    return (
      <div className="space-y-2 text-sm text-fg-muted">
        <p>{t("kolaybi.help")}</p>
        <p className="rounded-lg border border-border px-3 py-2 break-words">{t("kolaybi.noConnection", { tools: KOLAYBI_TOOLS.join(", ") })}</p>
      </div>
    );
  }

  return (
    <>
      <p className="text-sm text-fg-muted">{t("kolaybi.help")}</p>
      {sources.length > 1 ? (
        <label className="block">
          <span className={labelClass}>{t("kolaybi.connection")}</span>
          <select className={selectClass} value={connectionId} disabled={busy} onChange={(e) => setConnectionId(e.target.value)}>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="text-xs text-fg-muted">{t("googleDocs.through", { name: sources[0].name })}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={labelClass}>{t("kolaybi.name")}</span>
          <Input value={name} maxLength={200} placeholder={t("tabs.kolaybi")} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block">
          <span className={labelClass}>{t("jira.every")}</span>
          <select className={selectClass} value={intervalMinutes} disabled={busy} onChange={(e) => setIntervalMinutes(Number(e.target.value))}>
            {JIRA_INTERVALS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {t(`jira.intervals.${jiraIntervalKey(minutes)}`)}
              </option>
            ))}
          </select>
        </label>
        {destinationPicker}
      </div>
      {!inTeamspace && <p className="text-xs text-fg-muted">{t("kolaybi.private")}</p>}
    </>
  );
}
