"use client";

import { Bot } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { IconGlyph } from "@/components/builtin-icon";
import { read } from "@/components/read";
import { panelHeading, panelMeta, panelRow } from "@/components/sidebar/panel";
import { cn } from "@/components/ui";
import { activityOngoing, shownActivity, type AgentActivityItem } from "@/lib/agent-activity";
import type { SidebarAgent } from "@/server/agents/manage";

/** How often the list is read again while something on it goes. */
const GOING_MS = 5_000;
const clearedKey = (workspaceId: string) => `leafdesk.agentActivityCleared.${workspaceId}`;

function readCleared(workspaceId: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(clearedKey(workspaceId)));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * The agents tab's Now list, above the agents (lib/agent-activity.ts): the person's runs that wait
 * for them, work or wait their turn, then those that ended lately, each opening its chat or run.
 * Clear hides the ended ones (remembered in this browser). Nothing shows while the list is empty.
 * Read again every few seconds while a run goes, and when the agents' counts change.
 */
export function AgentActivity({ workspaceId, agents, offline }: { workspaceId: string; agents: SidebarAgent[]; offline: boolean }) {
  const t = useTranslations("sidebar.agentActivity");
  const format = useFormatter();
  const [items, setItems] = useState<AgentActivityItem[]>([]);
  const [cleared, setCleared] = useState<number | null>(() => (typeof window === "undefined" ? null : readCleared(workspaceId)));
  const counts = agents.map((a) => `${a.active}:${a.waiting}:${a.working}`).join();

  const load = useCallback(() => {
    read("agentActivity", workspaceId)
      .then((result) => result.ok && setItems(result.data))
      .catch(() => {});
  }, [workspaceId]);
  useEffect(() => {
    if (!offline) load();
  }, [load, offline, counts]);
  const going = items.some((item) => activityOngoing(item.state));
  useEffect(() => {
    if (!going || offline) return;
    const timer = window.setInterval(load, GOING_MS);
    return () => window.clearInterval(timer);
  }, [going, offline, load]);

  const shown = shownActivity(items, cleared);
  if (!shown.length) return null;
  const ended = shown.some((item) => !activityOngoing(item.state));
  const byId = new Map(agents.map((a) => [a.id, a]));
  const clear = () => {
    const now = Date.now();
    setCleared(now);
    try {
      window.localStorage.setItem(clearedKey(workspaceId), String(now));
    } catch {}
  };
  const stateText = (item: AgentActivityItem) => {
    if (item.state === "done" || item.state === "failed") return t(item.state, { time: format.relativeTime(new Date(item.at), Date.now()) });
    return t(item.state);
  };

  return (
    <section aria-label={t("heading")} className="mb-3">
      <div className="flex items-center justify-between">
        <p className={panelHeading}>{t("heading")}</p>
        {ended && (
          <button type="button" onClick={clear} className="rounded-md px-2 text-xs text-fg-muted hover:bg-bg-hover hover:text-fg">
            {t("clear")}
          </button>
        )}
      </div>
      <ul className="space-y-0.5">
        {shown.map((item) => {
          const agent = byId.get(item.agentId);
          return (
            <li key={item.runId}>
              <Link href={item.href} className={cn(panelRow, "h-auto min-h-7 py-1")} title={item.label || undefined}>
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {agent?.icon ? <IconGlyph icon={agent.icon} className="text-sm" /> : <Bot className="h-4 w-4 text-fg-icon" aria-hidden />}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-fg">{item.label || agent?.name || t("untitled")}</span>
                  <span className={cn(panelMeta, "truncate", item.state === "waiting" && "font-medium text-accent", item.state === "failed" && "text-danger")}>
                    {agent && item.label ? `${agent.name} · ${stateText(item)}` : stateText(item)}
                  </span>
                </span>
                {(item.state === "running" || item.state === "waiting") && (
                  <span className={cn("size-1.5 shrink-0 rounded-full bg-accent", item.state === "running" && "animate-pulse")} aria-hidden />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
