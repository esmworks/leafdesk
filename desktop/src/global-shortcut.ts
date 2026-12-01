/**
 * The global shortcuts: from any app, one brings Leafdesk forward on its AI chat (the server's `/ai`
 * sends a workspace without AI to a quick note instead), the other opens a small window to add a task
 * to the person's own list (the server's `/quick-task`). For each the person picks one of a few
 * shortcuts in the menu, or none; main.ts registers them with the system.
 */

/** "off": no shortcut. */
export const SHORTCUT_OFF = "off";

/** The shortcuts the menu offers, in Electron's accelerator form; the first is the default. */
export function shortcutChoices(platform: NodeJS.Platform): string[] {
  const mod = platform === "darwin" ? "Command" : "Control";
  const alt = platform === "darwin" ? "Option" : "Alt";
  return [`${mod}+Shift+J`, `${mod}+Shift+Space`, `${mod}+${alt}+L`];
}

export function defaultShortcut(platform: NodeJS.Platform) {
  return shortcutChoices(platform)[0];
}

/** A stored setting, kept only if it is one of the choices or "off"; anything else is the default (unset). */
export function readShortcut(value: unknown, platform: NodeJS.Platform): string | undefined {
  if (value === SHORTCUT_OFF) return SHORTCUT_OFF;
  return typeof value === "string" && shortcutChoices(platform).includes(value) ? value : undefined;
}

/** The accelerator to register for a setting, or null when it is off. */
export function activeShortcut(setting: string | undefined, platform: NodeJS.Platform): string | null {
  if (setting === SHORTCUT_OFF) return null;
  return readShortcut(setting, platform) ?? defaultShortcut(platform);
}

/**
 * The quick add shortcuts, none of them one of AI chat's. Control and Alt together type letters
 * on some keyboards outside macOS (AltGr), so those take Shift too; macOS's Control+Option+Space
 * switches the input source, so it isn't offered.
 */
export function quickAddChoices(platform: NodeJS.Platform): string[] {
  if (platform === "darwin") return ["Control+Option+N", "Command+Option+Shift+N", "Command+Option+Shift+T"];
  return ["Control+Shift+Alt+N", "Control+Shift+Alt+T", "Control+Shift+Alt+Space"];
}

export function defaultQuickAdd(platform: NodeJS.Platform) {
  return quickAddChoices(platform)[0];
}

/** A stored quick add setting, kept only if it is one of the choices or "off"; anything else is the default (unset). */
export function readQuickAdd(value: unknown, platform: NodeJS.Platform): string | undefined {
  if (value === SHORTCUT_OFF) return SHORTCUT_OFF;
  return typeof value === "string" && quickAddChoices(platform).includes(value) ? value : undefined;
}

/** The quick add accelerator to register for a setting, or null when it is off. */
export function activeQuickAdd(setting: string | undefined, platform: NodeJS.Platform): string | null {
  if (setting === SHORTCUT_OFF) return null;
  return readQuickAdd(setting, platform) ?? defaultQuickAdd(platform);
}

const MAC_SYMBOLS: Record<string, string> = { Control: "⌃", Option: "⌥", Alt: "⌥", Shift: "⇧", Command: "⌘" };
const MAC_ORDER = ["Control", "Option", "Alt", "Shift", "Command"];

/**
 * How the menu shows a shortcut: macOS's symbols in its order (⇧⌘J), elsewhere the keys' names
 * (Ctrl+Shift+J). Shown as the item's label, not its accelerator, so the menu doesn't take the keys.
 */
export function shortcutLabel(accelerator: string, platform: NodeJS.Platform) {
  const keys = accelerator.split("+");
  const key = keys.pop() ?? "";
  if (platform !== "darwin") return [...keys.map((name) => (name === "Control" ? "Ctrl" : name)), key].join("+");
  const modifiers = keys.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b)).map((name) => MAC_SYMBOLS[name] ?? name);
  return `${modifiers.join("")}${key}`;
}

/** The workspace a page of the server's is in (`/w/<id>/…`), if it is one. */
export function workspaceIn(url: string, origin: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.origin !== origin) return undefined;
  const match = /^\/w\/([^/]+)/.exec(parsed.pathname);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
}

/** The server's address for AI chat (or the quick note), in the given workspace or the person's first. */
export function aiChatPath(workspace?: string) {
  return workspace ? `/ai?${new URLSearchParams({ workspace })}` : "/ai";
}

/** The quick add window's page on the server, for the given workspace or the person's first. */
export function quickTaskPath(workspace?: string) {
  return workspace ? `/quick-task?${new URLSearchParams({ workspace })}` : "/quick-task";
}

/** Whether an address is the quick add window's own page on the server: anything else leaves the window. */
export function isQuickTaskPage(url: string, origin: string) {
  try {
    const parsed = new URL(url);
    return parsed.origin === origin && parsed.pathname === "/quick-task";
  } catch {
    return false;
  }
}
