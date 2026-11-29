"use client";

import { Check, ChevronRight, CircleAlert, CircleDashed, FlaskConical, Pencil, Play, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import {
  deleteAgentEvalCaseAction,
  listAgentVersionsAction,
  publishAgentDraftAction,
  saveAgentDraftAction,
  saveAgentEvalCaseAction,
  startAgentEvalRunAction,
} from "@/app/actions/agents";
import { read } from "@/components/read";
import { useAction } from "@/components/settings/workspace-settings";
import { Button, cn, IconButton, Input, selectClass, textareaClass } from "@/components/ui";
import {
  MAX_EVAL_CASES,
  MAX_EVAL_CRITERIA,
  MAX_EVAL_INPUT,
  MAX_EVAL_NAME,
  type AgentDraftView,
  type AgentEvalCaseView,
  type AgentEvalResult,
  type AgentEvalRunView,
  type AgentEvalTarget,
  type AgentEvalVerdict,
} from "@/lib/agent-quality";
import { MAX_AGENT_INSTRUCTIONS, type AgentView } from "@/lib/agents";
import type { AgentVersionView } from "@/lib/agent-versions";

type TestsState = { cases: AgentEvalCaseView[]; runs: AgentEvalRunView[]; draft: AgentDraftView };

/** Test runs the comparison shows side by side, newest first. */
const COMPARED_RUNS = 4;
/** How often the page asks again while tests run. */
const POLL_MS = 2000;

/**
 * An agent's tests and draft instructions (server/agents/evals.ts), for those who edit it: a draft
 * tried beside the instructions now, the tests (a task and what a good answer does), and their runs
 * on the instructions now, the draft or a saved version, compared test by test.
 */
export function AgentTestsTab({ workspaceId, agent }: { workspaceId: string; agent: AgentView }) {
  const t = useTranslations("settings.agents.tests");
  const tc = useTranslations("common");
  const [state, setState] = useState<TestsState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const running = state?.runs.some((r) => r.status === "running") ?? false;

  useEffect(() => {
    let live = true;
    const load = () =>
      read("agentTests", workspaceId, agent.id)
        .then((res) => {
          if (!live) return;
          if (res.ok) setState(res.data);
          else setLoadError(res.error);
        })
        .catch(() => live && setLoadError(tc("genericError")));
    void load();
    return () => {
      live = false;
    };
  }, [workspaceId, agent.id, reload, tc]);

  // While tests run, their results come in one by one.
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setReload((n) => n + 1), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [running, state]);

  if (!state)
    return (
      <p className="py-3 text-sm text-fg-muted" role={loadError ? "alert" : undefined}>
        {loadError ?? tc("loading")}
      </p>
    );

  const refresh = () => setReload((n) => n + 1);
  return (
    <div className="space-y-8">
      <p className="max-w-[640px] text-[13px] text-fg-muted">{t("help")}</p>
      <DraftCard workspaceId={workspaceId} agent={agent} draft={state.draft} running={running} onChanged={refresh} />
      <CasesList workspaceId={workspaceId} agent={agent} cases={state.cases} onCases={(cases) => setState({ ...state, cases })} />
      <RunsPanel workspaceId={workspaceId} agent={agent} state={state} running={running} onChanged={refresh} />
    </div>
  );
}

// ------------------------------------------------------------------------------------- draft

function DraftCard({ workspaceId, agent, draft, running, onChanged }: { workspaceId: string; agent: AgentView; draft: AgentDraftView; running: boolean; onChanged: () => void }) {
  const t = useTranslations("settings.agents.tests.draft");
  const format = useFormatter();
  const router = useRouter();
  const [text, setText] = useState(draft?.instructions ?? "");
  const [published, setPublished] = useState(false);
  const { pending, error, run } = useAction();
  useEffect(() => setText(draft?.instructions ?? ""), [draft?.instructions]);
  const dirty = draft !== null && text.trim() !== draft.instructions;

  return (
    <section aria-labelledby="agent-draft" className="max-w-[720px] rounded-lg border border-border p-4">
      <h3 id="agent-draft" className="text-sm font-semibold">
        {t("title")}
      </h3>
      <p className="mt-1 text-[13px] text-fg-muted">{t("help")}</p>
      {published && (
        <p role="status" className="mt-2 text-[13px] text-accent">
          {t("published")}
        </p>
      )}
      {draft === null ? (
        <Button className="mt-3" disabled={pending || agent.archived} onClick={() => run(() => saveAgentDraftAction(workspaceId, agent.id, agent.instructions), () => onChanged())}>
          <Pencil aria-hidden className="h-3.5 w-3.5" />
          {t("start")}
        </Button>
      ) : (
        <div className="mt-3 space-y-2">
          <textarea
            value={text}
            maxLength={MAX_AGENT_INSTRUCTIONS}
            rows={10}
            onChange={(e) => setText(e.target.value)}
            aria-label={t("title")}
            className={cn(textareaClass, "font-mono text-[13px]")}
          />
          <p className="text-xs text-fg-faint">
            {draft.byName ? t("savedBy", { name: draft.byName, time: format.dateTime(new Date(draft.updatedAt), { dateStyle: "medium", timeStyle: "short" }) }) : null}
            {text.trim() === agent.instructions.trim() && ` ${t("same")}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending || !dirty} onClick={() => run(() => saveAgentDraftAction(workspaceId, agent.id, text), () => onChanged())}>
              {t("save")}
            </Button>
            <Button
              disabled={pending || dirty || running}
              onClick={() => run(() => startAgentEvalRunAction(workspaceId, agent.id, { kind: "draft" }), () => onChanged())}
              title={dirty ? t("saveFirst") : undefined}
            >
              <Play aria-hidden className="h-3.5 w-3.5" />
              {t("test")}
            </Button>
            <Button
              variant="primary"
              disabled={pending || dirty}
              onClick={() => {
                if (!window.confirm(t("confirmPublish"))) return;
                run(
                  () => publishAgentDraftAction(workspaceId, agent.id),
                  () => {
                    setPublished(true);
                    onChanged();
                    router.refresh();
                  },
                );
              }}
            >
              {t("publish")}
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                if (window.confirm(t("confirmDiscard"))) run(() => saveAgentDraftAction(workspaceId, agent.id, null), () => onChanged());
              }}
            >
              {t("discard")}
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------- tests

function CasesList({ workspaceId, agent, cases, onCases }: { workspaceId: string; agent: AgentView; cases: AgentEvalCaseView[]; onCases: (cases: AgentEvalCaseView[]) => void }) {
  const t = useTranslations("settings.agents.tests");
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const { pending, error, run } = useAction();

  return (
    <section aria-labelledby="agent-tests" className="max-w-[720px]">
      <div className="flex items-center gap-2">
        <h3 id="agent-tests" className="min-w-0 flex-1 text-sm font-semibold">
          {t("cases", { count: cases.length })}
        </h3>
        {editing !== "new" && cases.length < MAX_EVAL_CASES && !agent.archived && (
          <Button size="sm" onClick={() => setEditing("new")}>
            <FlaskConical aria-hidden className="h-3.5 w-3.5" />
            {t("add")}
          </Button>
        )}
      </div>
      {cases.length === 0 && editing !== "new" && <p className="mt-2 text-[13px] text-fg-muted">{t("empty")}</p>}
      <ul className="mt-2 divide-y divide-border">
        {cases.map((c, i) =>
          editing === c.id ? (
            <li key={c.id} className="py-2">
              <CaseForm
                initial={c}
                pending={pending}
                onCancel={() => setEditing(null)}
                onSave={(value) => run(() => saveAgentEvalCaseAction(workspaceId, agent.id, c.id, value), (next) => (onCases(next), setEditing(null)))}
              />
            </li>
          ) : (
            <li key={c.id} className="flex items-start gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{caseLabel(c, i, t)}</p>
                <p className="line-clamp-2 text-[13px] whitespace-pre-wrap text-fg-muted">{c.input}</p>
                {c.criteria ? (
                  <p className="mt-0.5 line-clamp-2 text-xs whitespace-pre-wrap text-fg-faint">
                    <span className="font-medium">{t("criteriaShort")}</span> {c.criteria}
                  </p>
                ) : (
                  <p className="mt-0.5 text-xs text-fg-faint">{t("noCriteria")}</p>
                )}
              </div>
              <IconButton label={t("edit")} onClick={() => setEditing(c.id)}>
                <Pencil className="h-3.5 w-3.5" />
              </IconButton>
              <IconButton
                label={t("delete")}
                disabled={pending}
                onClick={() => {
                  if (window.confirm(t("confirmDelete"))) run(() => deleteAgentEvalCaseAction(workspaceId, agent.id, c.id), onCases);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </IconButton>
            </li>
          ),
        )}
      </ul>
      {editing === "new" && (
        <div className="mt-2 rounded-lg border border-border p-3">
          <CaseForm
            initial={{ name: "", input: "", criteria: "" }}
            pending={pending}
            onCancel={() => setEditing(null)}
            onSave={(value) => run(() => saveAgentEvalCaseAction(workspaceId, agent.id, null, value), (next) => (onCases(next), setEditing(null)))}
          />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

const caseLabel = (c: { name: string; input: string }, index: number, t: ReturnType<typeof useTranslations<"settings.agents.tests">>) =>
  c.name || c.input.split("\n")[0].slice(0, 80) || t("untitled", { number: index + 1 });

function CaseForm({
  initial,
  pending,
  onSave,
  onCancel,
}: {
  initial: { name: string; input: string; criteria: string };
  pending: boolean;
  onSave: (value: { name: string; input: string; criteria: string }) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("settings.agents.tests");
  const tc = useTranslations("common");
  const [value, setValue] = useState(initial);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value);
      }}
    >
      <label className="block text-xs font-medium text-fg-muted">
        {t("name")}
        <Input className="mt-1 w-full" value={value.name} maxLength={MAX_EVAL_NAME} placeholder={t("namePlaceholder")} onChange={(e) => setValue({ ...value, name: e.target.value })} />
      </label>
      <label className="block text-xs font-medium text-fg-muted">
        {t("input")}
        <textarea
          className={cn(textareaClass, "mt-1")}
          rows={4}
          required
          value={value.input}
          maxLength={MAX_EVAL_INPUT}
          placeholder={t("inputPlaceholder")}
          onChange={(e) => setValue({ ...value, input: e.target.value })}
        />
      </label>
      <label className="block text-xs font-medium text-fg-muted">
        {t("criteria")}
        <textarea
          className={cn(textareaClass, "mt-1")}
          rows={3}
          value={value.criteria}
          maxLength={MAX_EVAL_CRITERIA}
          placeholder={t("criteriaPlaceholder")}
          onChange={(e) => setValue({ ...value, criteria: e.target.value })}
        />
      </label>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {tc("cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={pending || !value.input.trim()}>
          {tc("save")}
        </Button>
      </div>
    </form>
  );
}

// --------------------------------------------------------------------------------- test runs

function useTargetLabel() {
  const t = useTranslations("settings.agents.tests.targets");
  return (target: AgentEvalTarget) => (target.kind === "version" ? t("version", { number: target.number }) : t(target.kind));
}

function RunsPanel({ workspaceId, agent, state, running, onChanged }: { workspaceId: string; agent: AgentView; state: TestsState; running: boolean; onChanged: () => void }) {
  const t = useTranslations("settings.agents.tests");
  const format = useFormatter();
  const label = useTargetLabel();
  const [target, setTarget] = useState("current");
  const [versions, setVersions] = useState<AgentVersionView[]>([]);
  const { pending, error, run } = useAction();

  useEffect(() => {
    let live = true;
    listAgentVersionsAction(workspaceId, agent.id)
      .then((res) => live && res.ok && setVersions(res.data))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId, agent.id]);

  const chosen: AgentEvalTarget = target === "current" || target === "draft" ? { kind: target } : { kind: "version", number: Number(target.split(":")[1]) };
  const compared = state.runs.slice(0, COMPARED_RUNS);

  return (
    <section aria-labelledby="agent-test-runs">
      <h3 id="agent-test-runs" className="text-sm font-semibold">
        {t("runs")}
      </h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label={t("target")} className={selectClass}>
          <option value="current">{label({ kind: "current" })}</option>
          {state.draft && <option value="draft">{label({ kind: "draft" })}</option>}
          {versions.map((v) => (
            <option key={v.number} value={`version:${v.number}`}>
              {label({ kind: "version", number: v.number })} · {format.dateTime(new Date(v.updatedAt), { dateStyle: "medium" })}
            </option>
          ))}
        </select>
        <Button variant="primary" disabled={pending || running || state.cases.length === 0 || agent.archived} onClick={() => run(() => startAgentEvalRunAction(workspaceId, agent.id, chosen), () => onChanged())}>
          <Play aria-hidden className="h-3.5 w-3.5" />
          {running ? t("running") : t("run", { count: state.cases.length })}
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-fg-faint">{t("runNote")}</p>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
      {compared.length === 0 ? (
        <p className="mt-3 text-[13px] text-fg-muted">{t("noRuns")}</p>
      ) : (
        <>
          <Comparison cases={state.cases} runs={compared} />
          <ul className="mt-4 divide-y divide-border">
            {state.runs.map((r) => (
              <RunRow key={r.id} run={r} cases={state.cases} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function VerdictMark({ verdict, className }: { verdict: AgentEvalVerdict | null; className?: string }) {
  const t = useTranslations("settings.agents.tests.verdicts");
  if (verdict === null) return <span className={cn("text-fg-faint", className)}>–</span>;
  const Icon = verdict === "pass" ? Check : verdict === "fail" ? X : verdict === "unjudged" ? CircleDashed : CircleAlert;
  return (
    <span title={t(verdict)} className={cn("inline-flex items-center", verdict === "pass" ? "text-accent" : verdict === "unjudged" ? "text-fg-muted" : "text-danger", className)}>
      <Icon aria-hidden className="h-4 w-4" />
      <span className="sr-only">{t(verdict)}</span>
    </span>
  );
}

/** The latest test runs side by side: one row per test, one column per run. */
function Comparison({ cases, runs }: { cases: AgentEvalCaseView[]; runs: AgentEvalRunView[] }) {
  const t = useTranslations("settings.agents.tests");
  const format = useFormatter();
  const label = useTargetLabel();
  const byRun = useMemo(() => runs.map((r) => new Map(r.results.map((x) => [x.caseId, x]))), [runs]);
  return (
    <div className="relative mt-3 overflow-x-auto">
      <table className="w-full min-w-[480px] border-collapse text-sm">
        <caption className="sr-only">{t("comparison")}</caption>
        <thead>
          <tr className="border-b border-border text-start text-xs text-fg-muted">
            <th scope="col" className="py-1.5 pe-3 text-start font-medium">
              {t("test")}
            </th>
            {runs.map((r) => (
              <th key={r.id} scope="col" className="px-2 py-1.5 text-center font-medium whitespace-nowrap">
                <span className="block">{label(r.target)}</span>
                <span className="block font-normal text-fg-faint">
                  {r.status === "running" ? t("running") : t("score", { passed: r.passed, total: r.total })} · {format.dateTime(new Date(r.createdAt), { timeStyle: "short" })}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cases.map((c, i) => (
            <tr key={c.id} className="border-b border-border last:border-0">
              <th scope="row" className="max-w-[260px] truncate py-1.5 pe-3 text-start font-normal">
                {caseLabel(c, i, t)}
              </th>
              {byRun.map((results, j) => (
                <td key={runs[j].id} className="px-2 py-1.5 text-center">
                  <VerdictMark verdict={results.get(c.id)?.verdict ?? null} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RunRow({ run, cases }: { run: AgentEvalRunView; cases: AgentEvalCaseView[] }) {
  const t = useTranslations("settings.agents.tests");
  const format = useFormatter();
  const label = useTargetLabel();
  const [open, setOpen] = useState(false);
  const names = new Map(cases.map((c, i) => [c.id, caseLabel(c, i, t)]));
  return (
    <li className="py-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 text-start">
        <ChevronRight aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-fg-muted transition-transform", open ? "rotate-90" : "rtl:rotate-180")} />
        <span className="min-w-0 flex-1 truncate text-sm">{label(run.target)}</span>
        <span className={cn("shrink-0 text-xs", run.status === "failed" ? "text-danger" : "text-fg-muted")}>
          {run.status === "running"
            ? t("progress", { done: run.results.length, total: run.total })
            : run.status === "failed"
              ? t("failed")
              : t("score", { passed: run.passed, total: run.total })}
        </span>
        <span className="shrink-0 text-xs text-fg-faint">{format.dateTime(new Date(run.createdAt), { dateStyle: "medium", timeStyle: "short" })}</span>
      </button>
      {open && (
        <ol className="mt-2 ms-6 space-y-3">
          {run.results.map((r) => (
            <ResultItem key={r.caseId} result={r} name={names.get(r.caseId) ?? r.name ?? t("removedTest")} />
          ))}
          {run.status === "running" && <li className="text-xs text-fg-muted">{t("progress", { done: run.results.length, total: run.total })}</li>}
        </ol>
      )}
    </li>
  );
}

function ResultItem({ result, name }: { result: AgentEvalResult; name: string }) {
  const t = useTranslations("settings.agents.tests");
  const ta = useTranslations("ai.errors");
  // An answer that failed keeps the AI's error code (lib/ai AiErrorCode) as its reason.
  const aiError = ta as unknown as { has: (key: string) => boolean; (key: string, values: { seconds: number }): string };
  const reason =
    result.verdict === "error"
      ? result.reason === "judge"
        ? t("judgeUnclear")
        : aiError.has(result.reason)
          ? aiError(result.reason, { seconds: 0 })
          : t("noAnswer")
      : result.reason;
  return (
    <li className="text-sm">
      <div className="flex items-center gap-1.5">
        <VerdictMark verdict={result.verdict} />
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      </div>
      {reason && <p className="mt-0.5 ms-5.5 text-[13px] text-fg-muted">{reason}</p>}
      {result.output && (
        <details className="mt-1 ms-5.5">
          <summary className="cursor-pointer text-xs text-fg-muted select-none">{t("answer")}</summary>
          <p className="mt-1 rounded-md bg-bg-subtle p-2 text-[13px] break-words whitespace-pre-wrap">{result.output}</p>
        </details>
      )}
    </li>
  );
}
