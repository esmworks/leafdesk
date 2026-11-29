"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { createPipelineAction } from "@/app/actions/agents";
import { useAction } from "@/components/settings/workspace-settings";
import { Button, cn, Dialog, DialogBody, DialogFooter, DialogHeader, Input, textareaClass } from "@/components/ui";
import type { AgentView } from "@/lib/agents";

/** Longest name and job the dialog takes (server/agents/pipeline.ts checks them again). */
const MAX_NAME = 80;
const MAX_JOB = 6_500;

/**
 * A shared pipeline in one step (server/agents/pipeline.ts): a request database in the team's
 * space, an agent that does each request and the automations that hand it the requests and tell
 * whoever asked. The dialog says what it makes before it makes it.
 */
export function AgentPipelineDialog({
  workspaceId,
  onClose,
  onCreated,
}: {
  workspaceId: string;
  onClose: () => void;
  onCreated: (agent: AgentView, databaseId: string) => void;
}) {
  const t = useTranslations("settings.agents.pipeline");
  const tc = useTranslations("common");
  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const { pending, error, run } = useAction();
  const ready = name.trim() && job.trim();
  return (
    <Dialog open onClose={onClose} className="max-w-xl">
      <DialogHeader title={t("title")} onClose={onClose} closeLabel={tc("close")} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) run(() => createPipelineAction(workspaceId, { name, job }), ({ agent, databaseId }) => onCreated(agent, databaseId));
        }}
      >
        <DialogBody className="space-y-4">
          <p className="text-sm text-fg-muted">{t("help")}</p>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-fg-muted">{t("name")}</span>
            <Input value={name} maxLength={MAX_NAME} autoFocus required placeholder={t("namePlaceholder")} onChange={(e) => setName(e.target.value)} className="w-full" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-fg-muted">{t("job")}</span>
            <textarea
              value={job}
              rows={6}
              maxLength={MAX_JOB}
              required
              placeholder={t("jobPlaceholder")}
              onChange={(e) => setJob(e.target.value)}
              className={cn(textareaClass)}
            />
          </label>
          <div>
            <p className="mb-1 text-xs font-medium text-fg-muted">{t("makes")}</p>
            <ul className="space-y-1 text-sm text-fg-muted">
              {(["database", "agent", "automation", "notify"] as const).map((part) => (
                <li key={part} className="flex gap-2">
                  <Check aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                  {t(`parts.${part}`)}
                </li>
              ))}
            </ul>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={pending || !ready}>
            {t("create")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
