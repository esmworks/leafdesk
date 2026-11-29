"use client";

import { FlaskConical, ThumbsDown, ThumbsUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { rateAgentRunAction, saveAgentEvalCaseAction, type AgentRunDetails } from "@/app/actions/agents";
import { read } from "@/components/read";
import { useAction } from "@/components/settings/workspace-settings";
import { Button, cn, textareaClass } from "@/components/ui";
import { FEEDBACK_DAYS, MAX_FEEDBACK_NOTE, runTaskText, type AgentFeedbackSummary, type AgentRunFeedbackView, type AgentRunRating } from "@/lib/agent-quality";

/**
 * Rating a finished run good or bad, with a note (server/agents/feedback.ts). Those who edit the
 * agent may also turn the run into one of its tests, its task as the test's and the note as what a
 * good answer does.
 */
export function RunFeedback({
  workspaceId,
  agentId,
  run,
  edits,
  onTests,
}: {
  workspaceId: string;
  agentId: string;
  run: AgentRunDetails;
  edits: boolean;
  /** Opens the agent's tests, after one was added from this run. */
  onTests?: () => void;
}) {
  const t = useTranslations("settings.agents.feedback");
  const [feedback, setFeedback] = useState<AgentRunFeedbackView>(run.feedback);
  const [note, setNote] = useState(run.feedback.note);
  const [testAdded, setTestAdded] = useState(false);
  const { pending, error, run: act } = useAction();
  const task = runTaskText(run);

  const rate = (rating: AgentRunRating | null, text = note) =>
    act(
      () => rateAgentRunAction(workspaceId, agentId, run.id, rating, text),
      (view) => {
        setFeedback(view);
        setNote(view.note);
      },
    );

  return (
    <div className="space-y-1.5 rounded-lg border border-border p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="me-1 text-xs text-fg-muted">{t("question")}</span>
        {(["good", "bad"] as const).map((rating) => {
          const Icon = rating === "good" ? ThumbsUp : ThumbsDown;
          const chosen = feedback.mine === rating;
          return (
            <button
              key={rating}
              type="button"
              disabled={pending}
              aria-pressed={chosen}
              title={t(rating)}
              aria-label={t(rating)}
              onClick={() => rate(chosen ? null : rating)}
              className={cn(
                "flex h-7 items-center gap-1 rounded-md border px-2 text-xs",
                chosen ? (rating === "good" ? "border-accent text-accent" : "border-danger text-danger") : "border-border text-fg-muted hover:bg-bg-hover hover:text-fg",
              )}
            >
              <Icon aria-hidden className="h-3.5 w-3.5" />
              {feedback[rating] > 0 && <span className="tabular-nums">{feedback[rating]}</span>}
            </button>
          );
        })}
        {edits && task && (
          <Button
            size="sm"
            variant="ghost"
            className="ms-auto"
            disabled={pending || testAdded}
            onClick={() =>
              act(
                () => saveAgentEvalCaseAction(workspaceId, agentId, null, { name: "", input: task, criteria: feedback.mine === "bad" ? note : "" }),
                () => setTestAdded(true),
              )
            }
          >
            <FlaskConical aria-hidden className="h-3.5 w-3.5" />
            {testAdded ? t("testAdded") : t("addTest")}
          </Button>
        )}
      </div>
      {feedback.mine && (
        <form
          className="flex items-start gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            rate(feedback.mine, note);
          }}
        >
          <textarea
            value={note}
            maxLength={MAX_FEEDBACK_NOTE}
            rows={2}
            onChange={(e) => setNote(e.target.value)}
            placeholder={feedback.mine === "bad" ? t("notePlaceholderBad") : t("notePlaceholderGood")}
            aria-label={t("note")}
            className={cn(textareaClass, "min-w-0 flex-1 text-sm")}
          />
          <Button size="sm" type="submit" disabled={pending || note.trim() === feedback.note}>
            {t("saveNote")}
          </Button>
        </form>
      )}
      {testAdded && onTests && (
        <button type="button" onClick={onTests} className="text-xs text-accent hover:underline">
          {t("openTests")}
        </button>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A run's rating in the list of runs: bad when anyone found it so, else good. */
export function RatingMark({ feedback }: { feedback: AgentRunFeedbackView }) {
  const t = useTranslations("settings.agents.runs");
  return feedback.bad > 0 ? (
    <ThumbsDown aria-label={t("ratedBad")} className="h-3 w-3 shrink-0 self-center text-danger" />
  ) : (
    <ThumbsUp aria-label={t("ratedGood")} className="h-3 w-3 shrink-0 self-center text-fg-muted" />
  );
}

/** How the agent's runs were rated in the last FEEDBACK_DAYS and the newest notes on bad ones, for those who edit it. */
export function FeedbackSummary({ workspaceId, agentId, version, onOpenRun }: { workspaceId: string; agentId: string; version: number; onOpenRun: (runId: string) => void }) {
  const t = useTranslations("settings.agents.feedback");
  const format = useFormatter();
  const [summary, setSummary] = useState<AgentFeedbackSummary | null>(null);

  useEffect(() => {
    let live = true;
    read("agentFeedback", workspaceId, agentId)
      .then((res) => live && res.ok && setSummary(res.data))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId, agentId, version]);

  if (!summary || summary.good + summary.bad === 0) return null;
  const share = Math.round((summary.good / (summary.good + summary.bad)) * 100);
  return (
    <div className="mb-2 rounded-md border border-border px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{t("summary", { days: FEEDBACK_DAYS })}</span>
        <span className="flex items-center gap-1 text-fg-muted">
          <ThumbsUp aria-hidden className="h-3.5 w-3.5" />
          <span className="tabular-nums">{summary.good}</span>
        </span>
        <span className={cn("flex items-center gap-1", summary.bad ? "text-danger" : "text-fg-muted")}>
          <ThumbsDown aria-hidden className="h-3.5 w-3.5" />
          <span className="tabular-nums">{summary.bad}</span>
        </span>
        <span className="text-xs text-fg-muted">{t("goodShare", { share })}</span>
      </div>
      {summary.notes.length > 0 && (
        <details className="mt-1.5 text-xs text-fg-muted">
          <summary className="cursor-pointer select-none">{t("badNotes", { count: summary.notes.length })}</summary>
          <ul className="mt-1 space-y-1">
            {summary.notes.map((n) => (
              <li key={`${n.runId}-${n.at}`}>
                <button type="button" onClick={() => onOpenRun(n.runId)} className="text-start hover:text-fg">
                  <span className="text-fg">{n.note}</span>{" "}
                  <span className="text-fg-faint">
                    · {n.byName} · {format.dateTime(new Date(n.at), { dateStyle: "medium" })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
