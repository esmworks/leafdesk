"use client";

import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { previewJsonFeedAction } from "@/app/actions/json-sync";
import { Button, cn, Input } from "@/components/ui";
import { DEFAULT_JIRA_INTERVAL, JIRA_INTERVALS, jiraIntervalKey } from "@/lib/jira-sync";
import { feedUrl, fieldName, JSON_KINDS, MAX_JSON_FIELDS, type JsonKind, type JsonPreview, type JsonProposal } from "@/lib/json-sync";

const selectClass = "h-8 w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent disabled:opacity-60";
const labelClass = "mb-1 block text-xs font-medium text-fg-muted";

/** What the import dialog sends to set a feed sync up, once it was read and its fields chosen. */
export type JsonSetup = { url: string; headerName: string; headerValue: string; path: string; proposal: JsonProposal; intervalMinutes: number; title: string };

/** A field as the dialog lists it: kept or not, under which name and kind. */
type Choice = { field: string; kind: JsonKind; samples: string[]; keep: boolean; name: string };

/**
 * The import dialog's JSON tab (lib/json-sync): the feed's address, a header to send (an API key)
 * and where the records are, then Read: the fields found, with the ones a model proposes to keep
 * (or a guess from their names without AI) ticked and named, and the fields that find and name each
 * record. Tells the dialog the setup (or null while it isn't read or complete) as it changes.
 */
export function JsonFeedTab({
  workspaceId,
  busy,
  destinationPicker,
  onSetup,
}: {
  workspaceId: string;
  busy: boolean;
  destinationPicker: React.ReactNode;
  onSetup: (setup: JsonSetup | null) => void;
}) {
  const t = useTranslations("import");
  const [url, setUrl] = useState("");
  const [headerName, setHeaderName] = useState("");
  const [headerValue, setHeaderValue] = useState("");
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState<JsonPreview | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [keyField, setKeyField] = useState("");
  const [titleField, setTitleField] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intervalMinutes, setIntervalMinutes] = useState<number>(DEFAULT_JIRA_INTERVAL);
  const [name, setName] = useState("");
  const address = feedUrl(url);

  async function read() {
    if (!address) return;
    setReading(true);
    setError(null);
    try {
      const result = await previewJsonFeedAction({ workspaceId, url, headerName, headerValue, path });
      if (!result.ok) {
        setPreview(null);
        setError(result.error);
        return;
      }
      const found = result.data;
      setPreview(found);
      const proposal = found.proposal;
      setPath(proposal?.path ?? path);
      setKeyField(proposal?.keyField ?? found.fields[0]?.path ?? "");
      setTitleField(proposal?.titleField ?? found.fields[0]?.path ?? "");
      setChoices(
        found.fields.map((f) => {
          const kept = proposal?.fields.find((p) => p.field === f.path);
          return { field: f.path, kind: kept?.kind ?? f.kind, samples: f.samples, keep: Boolean(kept), name: kept?.name ?? fieldName(f.path) };
        }),
      );
    } catch {
      setError(t("json.errors.failed"));
    } finally {
      setReading(false);
    }
  }

  const kept = choices.filter((c) => c.keep && c.field !== keyField && c.field !== titleField && c.name.trim());
  const complete = Boolean(address && preview && keyField && titleField && kept.length <= MAX_JSON_FIELDS);
  useEffect(() => {
    onSetup(
      complete
        ? {
            url,
            headerName,
            headerValue,
            path,
            proposal: { path, keyField, titleField, fields: kept.map((c) => ({ field: c.field, name: c.name.trim(), kind: c.kind })) },
            intervalMinutes,
            title: name,
          }
        : null,
    );
    // `kept` follows `choices`, `keyField` and `titleField`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete, url, headerName, headerValue, path, choices, keyField, titleField, intervalMinutes, name, onSetup]);

  const change = (field: string, patch: Partial<Choice>) => setChoices((list) => list.map((c) => (c.field === field ? { ...c, ...patch } : c)));
  // A new address or header reads anew.
  const reset = () => setPreview(null);

  return (
    <>
      <p className="text-sm text-fg-muted">{t("json.help")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className={labelClass}>{t("json.url")}</span>
          <Input
            value={url}
            placeholder="https://api.example.com/v1/customers"
            autoComplete="url"
            disabled={busy || reading}
            onChange={(e) => {
              setUrl(e.target.value);
              reset();
            }}
          />
        </label>
        <label className="block">
          <span className={labelClass}>{t("json.headerName")}</span>
          <Input value={headerName} placeholder="Authorization" autoComplete="off" disabled={busy || reading} onChange={(e) => (setHeaderName(e.target.value), reset())} />
        </label>
        <label className="block">
          <span className={labelClass}>{t("json.headerValue")}</span>
          <Input type="password" value={headerValue} autoComplete="off" disabled={busy || reading} onChange={(e) => (setHeaderValue(e.target.value), reset())} />
        </label>
        <label className="block sm:col-span-2">
          <span className={labelClass}>{t("json.path")}</span>
          <Input value={path} placeholder={t("json.pathPlaceholder")} disabled={busy || reading} onChange={(e) => (setPath(e.target.value), reset())} />
        </label>
      </div>
      <p className="text-xs text-fg-muted">{t("json.headerHelp")}</p>
      <div>
        <Button size="sm" disabled={!address || busy || reading} onClick={() => void read()}>
          {reading ? t("json.reading") : t("json.read")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {preview && (
        <>
          <p className="flex items-center gap-1.5 text-sm text-fg-muted">
            {preview.proposedBy === "model" && <Sparkles aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />}
            {t("json.found", { count: preview.count, fields: preview.fields.length })} {preview.proposedBy === "model" ? t("json.proposedByModel") : preview.proposedBy === "guess" ? t("json.proposedByGuess") : ""}
          </p>
          {preview.fields.length === 0 ? (
            <p className="text-sm text-danger">{t("json.noFields")}</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className={labelClass}>{t("json.keyField")}</span>
                  <select className={selectClass} value={keyField} disabled={busy} onChange={(e) => setKeyField(e.target.value)}>
                    {preview.fields.map((f) => (
                      <option key={f.path} value={f.path}>
                        {f.path}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className={labelClass}>{t("json.titleField")}</span>
                  <select className={selectClass} value={titleField} disabled={busy} onChange={(e) => setTitleField(e.target.value)}>
                    {preview.fields.map((f) => (
                      <option key={f.path} value={f.path}>
                        {f.path}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <fieldset>
                <legend className={labelClass}>{t("json.fields", { count: kept.length, max: MAX_JSON_FIELDS })}</legend>
                <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border">
                  {choices
                    .filter((c) => c.field !== keyField && c.field !== titleField)
                    .map((c) => (
                      <li key={c.field} className="flex flex-wrap items-center gap-2 px-2 py-1.5">
                        <input type="checkbox" checked={c.keep} disabled={busy} aria-label={c.field} onChange={(e) => change(c.field, { keep: e.target.checked })} />
                        <span className="min-w-0 flex-1 truncate text-sm" title={c.samples.join(", ")}>
                          <span className="font-mono text-xs">{c.field}</span>
                          {c.samples.length > 0 && <span className="ms-2 text-xs text-fg-faint">{c.samples.join(", ")}</span>}
                        </span>
                        <Input
                          value={c.name}
                          maxLength={100}
                          disabled={busy || !c.keep}
                          aria-label={t("json.propertyName", { field: c.field })}
                          onChange={(e) => change(c.field, { name: e.target.value })}
                          className={cn("h-7 w-36")}
                        />
                        <select
                          className={cn(selectClass, "h-7 w-28")}
                          value={c.kind}
                          disabled={busy || !c.keep}
                          aria-label={t("json.kind", { field: c.field })}
                          onChange={(e) => change(c.field, { kind: e.target.value as JsonKind })}
                        >
                          {JSON_KINDS.map((k) => (
                            <option key={k} value={k}>
                              {t(`json.kinds.${k}`)}
                            </option>
                          ))}
                        </select>
                      </li>
                    ))}
                </ul>
              </fieldset>
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={labelClass}>{t("csv.name")}</span>
              <Input value={name} maxLength={200} placeholder={address ? new URL(address).hostname : ""} disabled={busy} onChange={(e) => setName(e.target.value)} />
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
          </div>
          {destinationPicker}
        </>
      )}
    </>
  );
}
