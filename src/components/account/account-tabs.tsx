import { HardDriveDownload, Info, KeyRound, Mails, Plug, SlidersHorizontal, TextQuote, UserRound, type LucideIcon } from "lucide-react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { AiAccountsGroup } from "@/components/account/ai-accounts-group";
import { AccountEmailSettings } from "@/components/account/email-settings";
import { AboutLeafdesk } from "@/components/account/about";
import { DeleteAccountSettings } from "@/components/account/delete-account";
import { PasswordSettings } from "@/components/account/password-settings";
import { IdRow } from "@/components/settings/id-row";
import { ProfileSettings } from "@/components/account/profile-settings";
import { PhoneSignIn } from "@/components/account/phone-sign-in";
import { SessionList } from "@/components/account/session-list";
import { PasskeySettings } from "@/components/security/passkeys";
import { TwoFactorSettings } from "@/components/security/two-factor";
import { CalendarFeeds } from "@/components/account/calendar-feeds";
import { ImageSenders } from "@/components/account/image-senders";
import { FolderRules } from "@/components/account/folder-rules";
import { SenderRules } from "@/components/account/sender-rules";
import { SlackGroup } from "@/components/account/slack-group";
import { TeamsGroup } from "@/components/account/teams-group";
import { TelegramGroup } from "@/components/account/telegram-group";
import { ApiTokens } from "@/components/settings/api-tokens";
import { ConnectedApps } from "@/components/settings/connected-apps";
import { DashboardEmailSettings } from "@/components/settings/dashboard-email-settings";
import { DesktopLinkSettings } from "@/components/settings/desktop-link-settings";
import { OpenOnStartSettings } from "@/components/settings/open-on-start-settings";
import { LanguageSettings } from "@/components/settings/language-settings";
import { OwnMailboxes } from "@/components/settings/mail-settings";
import { McpInstructions } from "@/components/settings/mcp-instructions";
import { NotificationSettings } from "@/components/settings/notification-settings";
import { OfflineSettings } from "@/components/settings/offline-settings";
import { WatchedPages } from "@/components/settings/watched-pages";
import { SettingsGroup, SettingsHeader } from "@/components/settings/section";
import { ContrastSettings, ThemeSettings } from "@/components/settings/theme-settings";
import { isLocale, LOCALE_COOKIE } from "@/i18n/config";
import { CONTRAST_COOKIE, isContrast, isTheme, THEME_COOKIE } from "@/lib/theme";
import { getAccountOverview, deletionPlanFor, emailChangeEnabled, proofSetupOf } from "@/server/account";
import { getAccountSecurity } from "@/server/account-security";
import { phoneSignInRefusal } from "@/server/phone-sign-in";
import { myDashboardEmails } from "@/server/dashboard-emails";
import { getDesktopLinks } from "@/server/desktop-links";
import { getOpenOnStart } from "@/server/open-on-start";
import { mailStatus } from "@/server/mail";
import { getNotificationPreferences } from "@/server/notification-preferences";
import { listWatches } from "@/server/page-watch";
import { pushEndpoints, vapidPublicKey } from "@/server/push";
import { slackNotificationsOn } from "@/server/slack/links";
import { teamsOn } from "@/server/teams/config";
import { teamsNotificationsOn } from "@/server/teams/links";
import { telegramNotificationsOn } from "@/server/telegram/links";
import type { requireSession } from "@/server/session";
import { env } from "@/lib/env";
import { settingAnchor } from "@/lib/settings-search";
import { storageNoticeOf } from "@/lib/workspace-storage";
import { instanceAdmin } from "@/server/first-admin";
import { getStorageAccounts } from "@/server/storage/accounts";
import { AccountStorage } from "@/components/settings/account-storage";
import { SnippetsPanel } from "@/components/snippets/snippets-panel";
import { listOwnMailboxes } from "@/server/row-mail/settings";
import { listSnippets } from "@/server/snippets";

/**
 * The signed-in person's own settings, shown in two places: under Settings in a workspace (the
 * usual way in) and on the account page (/account), which stays open outside any workspace to
 * someone a workspace's two-step policy holds back or who has no workspace at all.
 */
export const ACCOUNT_TABS = ["profile", "security", "preferences", "offline", "mail", "snippets", "apps", "about"] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];
export const ACCOUNT_ICONS: Record<AccountTab, LucideIcon> = {
  profile: UserRound,
  security: KeyRound,
  preferences: SlidersHorizontal,
  offline: HardDriveDownload,
  mail: Mails,
  snippets: TextQuote,
  apps: Plug,
  about: Info,
};

type Session = Awaited<ReturnType<typeof requireSession>>;

export async function AccountTabContent({ tab, session, query = {} }: { tab: AccountTab; session: Session; query?: Record<string, string | string[] | undefined> }) {
  if (tab === "profile") return <ProfileTab session={session} />;
  if (tab === "security") return <SecurityTab session={session} />;
  if (tab === "preferences") return <PreferencesTab userId={session.user.id} />;
  if (tab === "mail") return <MailTab userId={session.user.id} query={query} />;
  if (tab === "offline") return <OfflineTab userId={session.user.id} />;
  if (tab === "about") return <AboutLeafdesk admin={await instanceAdmin(session.user)} />;
  if (tab === "snippets") return <SnippetsTab userId={session.user.id} name={session.user.name} />;
  const [t, storage] = await Promise.all([getTranslations("account"), instanceAdmin(session.user).then((isAdmin) => getStorageAccounts(session.user.id, { isAdmin }))]);
  return (
    <>
      <SettingsHeader title={t("nav.apps")} description={t("apps.description")} />
      <div className="space-y-10">
        <AccountStorage initial={storage} notice={storageNoticeOf(query)} />
        <ConnectedApps />
        {env.ownAiKeysEnabled && <AiAccountsGroup />}
        {env.telegramBotToken && <TelegramGroup userId={session.user.id} />}
        {env.slackAppToken && env.slackBotToken && <SlackGroup userId={session.user.id} />}
        {teamsOn() && <TeamsGroup userId={session.user.id} />}
        <McpInstructions />
        <ApiTokens />
      </div>
    </>
  );
}

/** What this device keeps for offline use: read from the browser, so the tab itself is a shell. */
async function OfflineTab({ userId }: { userId: string }) {
  const [t, to] = await Promise.all([getTranslations("account"), getTranslations("offline.settings")]);
  return (
    <>
      <SettingsHeader title={t("nav.offline")} description={to("description")} />
      <OfflineSettings userId={userId} />
    </>
  );
}

/**
 * The person's mailboxes, one per workspace (server/row-mail), the senders whose images they always
 * show (server/mail-client/images.ts), and their calendar addresses (server/calendar-feeds); `mailConnected` or `mailError` say how a sign-in with Google went.
 */
async function MailTab({ userId, query }: { userId: string; query: Record<string, string | string[] | undefined> }) {
  const [mailboxes, t] = await Promise.all([listOwnMailboxes(userId), getTranslations("account")]);
  const notice = query.mailConnected === "1" ? "connected" : typeof query.mailError === "string" ? query.mailError : undefined;
  return (
    <>
      <SettingsHeader title={t("nav.mail")} description={t("mail.description")} />
      <div className="space-y-10">
        <div id={settingAnchor("mailboxes")} className="space-y-10">
          <OwnMailboxes initial={mailboxes} notice={notice} />
        </div>
        {mailboxes.length > 0 && <SenderRules userId={userId} />}
        {mailboxes.length > 0 && <FolderRules userId={userId} mailboxes={mailboxes.length} />}
        {mailboxes.length > 0 && <ImageSenders userId={userId} />}
        <CalendarFeeds userId={userId} />
      </div>
    </>
  );
}

/** The person's own snippets (server/snippets.ts), the same in every workspace. */
async function SnippetsTab({ userId, name }: { userId: string; name: string }) {
  const [list, t, ts] = await Promise.all([listSnippets(userId, { kind: "personal" }), getTranslations("account"), getTranslations("snippets.settings")]);
  return (
    <>
      <SettingsHeader title={t("nav.snippets")} description={ts("personalDescription")} />
      <SnippetsPanel workspace={null} canManage initial={list} me={name} />
    </>
  );
}

async function ProfileTab({ session }: { session: Session }) {
  const [overview, plan, proof, t] = await Promise.all([
    getAccountOverview(session),
    deletionPlanFor(session.user.id),
    proofSetupOf(session),
    getTranslations("account"),
  ]);
  return (
    <>
      <SettingsHeader title={t("nav.profile")} description={t("profile.description")} />
      <div className="space-y-10">
        <SettingsGroup anchor="profile" title={t("profile.heading")}>
          <ProfileSettings name={overview.name} image={overview.image} />
          <IdRow title={t("profile.idLabel")} description={t("profile.idDescription")} value={session.user.id} />
        </SettingsGroup>
        {/* On one computer the account's address is the app's own and reaches nobody: nothing to change or verify. */}
        {!env.localMode && (
          <SettingsGroup anchor="email" title={t("email.heading")}>
            <AccountEmailSettings
              email={overview.email}
              emailVerified={overview.emailVerified}
              pendingEmail={overview.pendingEmail}
              enabled={emailChangeEnabled()}
              proof={proof}
            />
          </SettingsGroup>
        )}
        <SettingsGroup anchor="deleteAccount" title={t("delete.heading")}>
          <DeleteAccountSettings email={overview.email} plan={plan} proof={proof} />
        </SettingsGroup>
      </div>
    </>
  );
}

async function SecurityTab({ session }: { session: Session }) {
  const [overview, security, proof, phoneBlock, t, ts] = await Promise.all([
    getAccountOverview(session),
    getAccountSecurity(session.user.id),
    proofSetupOf(session),
    // On one computer no phone can reach the server.
    env.localMode ? null : phoneSignInRefusal(session.user.id),
    getTranslations("account"),
    getTranslations("security"),
  ]);
  return (
    <>
      <SettingsHeader title={t("nav.security")} description={ts("description")} />
      <div className="space-y-10">
        <SettingsGroup anchor="password" title={t("password.heading")}>
          <PasswordSettings hasPassword={overview.hasPassword} providers={overview.providers} proof={proof} />
        </SettingsGroup>
        <SettingsGroup anchor="twoFactor" title={ts("twoFactor.heading")} description={ts("twoFactor.headingDescription")}>
          <TwoFactorSettings enabled={security.twoFactorEnabled} hasPassword={security.hasPassword} />
        </SettingsGroup>
        <SettingsGroup anchor="passkeys" title={ts("passkeys.heading")} description={ts("passkeys.headingDescription")}>
          <PasskeySettings passkeys={security.passkeys} />
        </SettingsGroup>
        {!env.localMode && (
          <SettingsGroup title={t("phoneSignIn.heading")}>
            <PhoneSignIn proof={proof} block={phoneBlock} />
          </SettingsGroup>
        )}
        <SessionList sessions={overview.sessions} />
        <p className="text-sm text-fg-muted">{ts("connectedAppsNote")}</p>
      </div>
    </>
  );
}

async function PreferencesTab({ userId }: { userId: string }) {
  const publicKey = vapidPublicKey();
  const [cookieStore, notificationPreferences, desktopLinks, openOnStart, watches, dashboardEmails, endpoints, telegram, slack, teams, t, ts] = await Promise.all([
    cookies(),
    getNotificationPreferences(userId),
    getDesktopLinks(userId),
    getOpenOnStart(userId),
    listWatches(userId),
    // On one computer there is no email to get.
    env.localMode ? [] : myDashboardEmails(userId),
    publicKey ? pushEndpoints(userId) : [],
    telegramNotificationsOn(userId),
    slackNotificationsOn(userId),
    teamsNotificationsOn(userId),
    getTranslations("account"),
    getTranslations("settings"),
  ]);
  const savedLocale = cookieStore.get(LOCALE_COOKIE)?.value;
  const savedTheme = cookieStore.get(THEME_COOKIE)?.value;
  const savedContrast = cookieStore.get(CONTRAST_COOKIE)?.value;
  return (
    <>
      <SettingsHeader title={t("nav.preferences")} description={ts("preferences.description")} />
      <div className="space-y-10">
        <SettingsGroup anchor="language" title={ts("language.heading")}>
          <LanguageSettings current={isLocale(savedLocale) ? savedLocale : null} />
        </SettingsGroup>
        <SettingsGroup anchor="theme" title={ts("theme.heading")}>
          <ThemeSettings current={isTheme(savedTheme) ? savedTheme : null} />
          <div id={settingAnchor("contrast")}>
            <ContrastSettings current={isContrast(savedContrast) ? savedContrast : null} />
          </div>
        </SettingsGroup>
        <SettingsGroup anchor="openOnStart" title={ts("openOnStart.heading")}>
          <OpenOnStartSettings current={openOnStart} />
        </SettingsGroup>
        {/* Leafdesk on one computer is the desktop app itself: there is no browser to come from. */}
        {!env.localMode && (
          <SettingsGroup anchor="desktopLinks" title={ts("desktopLinks.heading")}>
            <DesktopLinkSettings current={desktopLinks} />
          </SettingsGroup>
        )}
        <SettingsGroup
          anchor="notifications"
          title={ts("notifications.heading")}
          description={
            <>
              {ts("notifications.description")}
              {publicKey && <> {ts("notifications.pushDescription")}</>}
              {/* On one computer email isn't offered at all, so there is nothing to explain. */}
              {mailStatus() === "disabled" && !env.localMode && <> {ts("notifications.mailOff")}</>}
            </>
          }
        >
          <NotificationSettings preferences={notificationPreferences} push={publicKey ? { publicKey, endpoints } : null} chatApps={[...(telegram ? ["telegram" as const] : []), ...(slack ? ["slack" as const] : []), ...(teams ? ["teams" as const] : [])]} />
        </SettingsGroup>
        <SettingsGroup anchor="watchedPages" title={ts("notifications.watchedHeading")} description={ts("notifications.watchedDescription")}>
          <WatchedPages pages={watches.pages} teamspaces={watches.teamspaces} />
        </SettingsGroup>
        {!env.localMode && (
          <SettingsGroup anchor="dashboardEmails" title={ts("notifications.dashboardEmailsHeading")} description={ts("notifications.dashboardEmailsDescription")}>
            <DashboardEmailSettings emails={dashboardEmails} viewerId={userId} />
          </SettingsGroup>
        )}
      </div>
    </>
  );
}
