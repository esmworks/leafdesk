"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { NewTaskForm, type TaskPerson } from "./new-task-form";

/**
 * The desktop app's quick add window (app/quick-task): the New task form alone. Adding a task
 * closes the window; in a browser tab, which a page may not close, it says what was added and
 * stays ready for the next one, and Escape goes to My tasks.
 */
export function QuickTask({ workspaceId, workspaceName, today, people, adds }: { workspaceId: string; workspaceName: string; today: string; people: TaskPerson[]; adds: boolean }) {
  const t = useTranslations("home.quickTask");
  const [added, setAdded] = useState<string | null>(null);
  const leave = () => {
    window.close();
    // Still here: a tab the page didn't open.
    setTimeout(() => window.location.assign(`/w/${workspaceId}/tasks`), 150);
  };
  return (
    <main className="flex min-h-dvh flex-col bg-bg px-4 pt-4 pb-3">
      <p className="mb-2 truncate text-xs text-fg-muted">{t("heading", { workspace: workspaceName })}</p>
      {adds ? (
        <NewTaskForm
          workspaceId={workspaceId}
          today={today}
          people={people}
          onClose={leave}
          onAdded={(title) => {
            setAdded(title);
            setTimeout(() => window.close(), 400);
          }}
        />
      ) : (
        <p className="text-sm text-fg-muted">{t("guests")}</p>
      )}
      {added && (
        <p role="status" className="mt-2 flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
          <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="truncate">{t("added", { title: added })}</span>
        </p>
      )}
    </main>
  );
}
