"use client";

import { ArrowLeft } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, cn, Input, textareaClass } from "@/components/ui";
import { MAX_AI_CHECK_LABEL, MAX_AI_CHECK_RULES } from "@/lib/ai-checks";

/**
 * An AI check's rules and its two options (lib/ai-checks.ts): rows AI finds meeting every rule get
 * the first, the others the second, checked again as each row changes.
 */
export function AiCheckForm({
  name,
  onBack,
  onSave,
}: {
  name: string;
  onBack: () => void;
  onSave: (name: string, rules: string, labels: { pass: string; fail: string }) => void;
}) {
  const t = useTranslations("database.propertyMenu.aiCheck");
  const ta = useTranslations("ai.autofill");
  const [rules, setRules] = useState("");
  const [pass, setPass] = useState(() => t("pass"));
  const [fail, setFail] = useState(() => t("fail"));
  const ready = rules.trim() && pass.trim() && fail.trim() && rules.trim().length <= MAX_AI_CHECK_RULES;
  return (
    <form
      className="w-80 max-w-[calc(100vw-2rem)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSave(name || t("defaultName"), rules, { pass, fail });
      }}
    >
      <div className="flex items-center gap-1 px-1 pt-1">
        <button
          type="button"
          aria-label={ta("back")}
          onClick={onBack}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-muted hover:bg-bg-hover hover:text-fg"
        >
          <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
        </button>
        <span className="truncate px-1 text-sm font-medium">{t("title")}</span>
      </div>
      <div className="space-y-2 p-2">
        <p className="px-1 text-xs text-fg-muted">{t("help")}</p>
        <textarea
          value={rules}
          rows={5}
          maxLength={MAX_AI_CHECK_RULES}
          autoFocus
          onChange={(e) => setRules(e.target.value)}
          placeholder={t("rulesPlaceholder")}
          aria-label={t("rules")}
          className={cn(textareaClass, "text-sm")}
        />
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-fg-muted">
            {t("passLabel")}
            <Input className="mt-1 h-7" value={pass} maxLength={MAX_AI_CHECK_LABEL} onChange={(e) => setPass(e.target.value)} />
          </label>
          <label className="text-xs text-fg-muted">
            {t("failLabel")}
            <Input className="mt-1 h-7" value={fail} maxLength={MAX_AI_CHECK_LABEL} onChange={(e) => setFail(e.target.value)} />
          </label>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-2">
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>
          {ta("create")}
        </Button>
      </div>
    </form>
  );
}

