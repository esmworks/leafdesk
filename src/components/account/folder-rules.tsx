import { getTranslations } from "next-intl/server";
import { FolderInput } from "lucide-react";
import { SettingsGroup } from "@/components/settings/section";
import { listFolderRules } from "@/server/mail-client/folder-rules";
import { FolderRuleRemove } from "./folder-rule-remove";

/**
 * Account > Mail: the folders the person's mailboxes file mail in as it comes
 * (server/mail-client/folder-rules.ts), each with a way to stop. Rules are made from a
 * conversation's menu in Mail, or by asking the AI chat.
 */
export async function FolderRules({ userId, mailboxes }: { userId: string; mailboxes: number }) {
  const [rules, t] = await Promise.all([listFolderRules(userId), getTranslations("account.mail")]);
  return (
    <SettingsGroup anchor="folderRules" title={t("folderRulesHeading")} description={t("folderRulesDescription")}>
      {rules.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-fg-muted">{t("folderRulesEmpty")}</p>
      ) : (
        rules.map((rule) => {
          const sender = rule.sender ? (rule.sender.includes("@") ? rule.sender : `@${rule.sender}`) : null;
          const what = sender && rule.subject ? t("folderRuleBoth", { sender, subject: rule.subject }) : sender ? t("folderRuleSender", { sender }) : t("folderRuleSubject", { subject: rule.subject ?? "" });
          return (
            <div key={rule.id} className="flex items-center gap-3 px-5 py-3">
              <FolderInput className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">{what}</div>
                <div className="truncate text-xs text-fg-muted">
                  {t("folderRuleTo", { folder: rule.folder })}
                  {rule.markRead && ` · ${t("folderRuleRead")}`}
                  {mailboxes > 1 && ` · ${rule.mailbox}`}
                </div>
              </div>
              <FolderRuleRemove id={rule.id} />
            </div>
          );
        })
      )}
    </SettingsGroup>
  );
}
