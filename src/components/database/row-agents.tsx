"use client";

import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";
import { IconGlyph } from "@/components/builtin-icon";
import { cn } from "@/components/ui";
import type { RowAgentState, RowAgentWork } from "@/lib/row-agents";

/** The dot beside an agent at work: moving while it works, still while it waits. */
function StateDot({ state }: { state: RowAgentState }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", state === "working" ? "bg-accent motion-safe:animate-pulse" : state === "waiting" ? "bg-accent" : "bg-fg-faint")}
    />
  );
}

function AgentGlyph({ icon }: { icon: string | null }) {
  return icon ? <IconGlyph icon={icon} className="shrink-0 text-xs leading-none" /> : <Bot className="size-3.5 shrink-0" aria-hidden />;
}

/**
 * The agents at work on a row (lib/row-agents.ts), on its card or line: each agent's icon and how
 * its run goes. `compact` (a table's or list's line) shows the icons and dots only, named in their
 * titles; a card shows the first agent's name and state too.
 */
export function RowAgents({ agents, compact = false, className }: { agents: RowAgentWork[]; compact?: boolean; className?: string }) {
  const t = useTranslations("database.rowAgents");
  if (!agents.length) return null;
  const label = agents.map((a) => t("label", { name: a.name, state: a.state })).join(", ");
  if (compact) {
    return (
      <span role="img" aria-label={label} title={label} className={cn("flex shrink-0 items-center gap-1 text-fg-muted", className)}>
        {agents.slice(0, 3).map((a) => (
          <span key={a.userId} className="flex items-center gap-0.5">
            <AgentGlyph icon={a.icon} />
            <StateDot state={a.state} />
          </span>
        ))}
      </span>
    );
  }
  const [first, ...rest] = agents;
  return (
    <div title={label} className={cn("flex min-w-0 items-center gap-1.5 text-xs text-fg-muted", className)}>
      <AgentGlyph icon={first.icon} />
      <span className="min-w-0 truncate">{first.name}</span>
      <StateDot state={first.state} />
      <span className="shrink-0">{t(first.state)}</span>
      {rest.length > 0 && <span className="shrink-0 text-fg-faint">+{rest.length}</span>}
    </div>
  );
}
