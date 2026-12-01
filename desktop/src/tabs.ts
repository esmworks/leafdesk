/**
 * Tabs: several of the server's pages in one window (windows.ts draws them). What is here needs no
 * Electron: the order of a window's tabs and which one shows, the tabs closed lately, the keys that
 * switch tabs, and what of a window's tabs is kept for the next start.
 */

/** A window's tabs, by id, in the order the strip shows them, and the one shown. */
export class TabList {
  ids: number[] = [];
  active: number | null = null;
  /** Pinned tabs: always first in the strip, a new tab never goes among them. */
  readonly pinned = new Set<number>();
  /** Tabs opened from the shown one (a link opened in a new tab) since it was shown: the next goes after them. */
  private openedFromActive: number[] = [];

  /**
   * Adds a tab. A tab of its own (New Tab) goes last; one opened from a link on the shown tab goes
   * right after it, after the others opened from it. `show`: it becomes the shown tab.
   */
  open(id: number, { fromActive = false, show = true }: { fromActive?: boolean; show?: boolean } = {}) {
    let index = this.ids.length;
    if (fromActive && this.active !== null) {
      const after = [this.active, ...this.openedFromActive].map((tab) => this.ids.indexOf(tab)).filter((at) => at >= 0);
      index = Math.max(...after) + 1;
    }
    this.ids.splice(Math.max(index, this.pinned.size), 0, id);
    if (show) this.show(id);
    else if (fromActive) this.openedFromActive.push(id);
  }

  /** Shows a tab; false when there is no such tab. */
  show(id: number) {
    if (!this.ids.includes(id)) return false;
    if (this.active !== id) this.openedFromActive = [];
    this.active = id;
    return true;
  }

  /**
   * Takes a tab out and returns the tab shown now: the one shown before, or, when the closed tab was
   * shown, its neighbour to the right, else to the left (null: no tab is left).
   */
  close(id: number): number | null {
    const index = this.ids.indexOf(id);
    if (index < 0) return this.active;
    this.ids.splice(index, 1);
    this.pinned.delete(id);
    this.openedFromActive = this.openedFromActive.filter((tab) => tab !== id);
    if (this.active === id) {
      this.active = this.ids[Math.min(index, this.ids.length - 1)] ?? null;
      this.openedFromActive = [];
    }
    return this.active;
  }

  /** Moves a tab to `index` in the strip, kept among the pinned tabs or after them, as it is. */
  move(id: number, index: number) {
    const from = this.ids.indexOf(id);
    if (from < 0) return;
    this.ids.splice(from, 1);
    const pinned = this.pinned.has(id);
    const others = this.pinned.size - (pinned ? 1 : 0);
    const [min, max] = pinned ? [0, others] : [others, this.ids.length];
    this.ids.splice(Math.max(min, Math.min(Math.trunc(index), max)), 0, id);
  }

  /** Pins a tab, after the tabs pinned already, or unpins it, right after them. */
  pin(id: number, pin = true) {
    if (!this.ids.includes(id) || this.pinned.has(id) === pin) return;
    if (pin) this.pinned.add(id);
    else this.pinned.delete(id);
    this.move(id, pin ? this.pinned.size - 1 : this.pinned.size);
  }

  /** The tab `step` places after the shown one (before it, for a negative step), going round. */
  neighbour(step: number): number | null {
    if (this.active === null || !this.ids.length) return null;
    const index = this.ids.indexOf(this.active);
    const length = this.ids.length;
    return this.ids[(((index + step) % length) + length) % length];
  }

  /** The tab Cmd/Ctrl+`number` shows: 1 to 8 by place, 9 the last one. */
  numbered(number: number): number | null {
    if (number === 9) return this.ids.at(-1) ?? null;
    return this.ids[number - 1] ?? null;
  }

  /** The other tabs but the pinned ones, for Close Other Tabs. */
  others(id: number) {
    return this.ids.filter((tab) => tab !== id && !this.pinned.has(tab));
  }
}

/** A tab closed lately: what it showed and where it was in its window's strip, for Reopen Closed Tab. */
export type ClosedTab = { url: string; index: number };

/** The tabs closed lately, the last closed on top; only so many are kept. */
export class ClosedTabs {
  private stack: ClosedTab[] = [];
  private readonly limit: number;

  constructor(limit = 25) {
    this.limit = limit;
  }

  push(tab: ClosedTab) {
    this.stack.push(tab);
    if (this.stack.length > this.limit) this.stack.shift();
  }

  pop(): ClosedTab | undefined {
    return this.stack.pop();
  }

  get size() {
    return this.stack.length;
  }
}

/** What switches tabs from the keyboard, besides the menu's own shortcuts. */
export type TabKey = { kind: "next" } | { kind: "previous" } | { kind: "number"; number: number };

/** A key press as Electron's `before-input-event` tells it. */
export type KeyInput = { type: string; key: string; control: boolean; meta: boolean; shift: boolean; alt: boolean };

/**
 * The keys the app takes before the page: Ctrl+Tab and Ctrl+Shift+Tab everywhere, Ctrl+Page Down
 * and Ctrl+Page Up outside macOS, Cmd/Ctrl+1 to 9. The menu holds the rest (tabShortcuts).
 */
export function tabKey(input: KeyInput, platform: NodeJS.Platform): TabKey | null {
  if (input.type !== "keyDown" || input.alt) return null;
  const mac = platform === "darwin";
  if (input.control && !input.meta && input.key === "Tab") return input.shift ? { kind: "previous" } : { kind: "next" };
  if (!mac && input.control && !input.shift && !input.meta) {
    if (input.key === "PageDown") return { kind: "next" };
    if (input.key === "PageUp") return { kind: "previous" };
  }
  const modifier = mac ? input.meta && !input.control : input.control && !input.meta;
  if (modifier && !input.shift && /^[1-9]$/.test(input.key)) return { kind: "number", number: Number(input.key) };
  return null;
}

/** The menu's shortcuts for tabs and windows, in Electron's accelerator form. */
export function tabShortcuts(platform: NodeJS.Platform) {
  const mac = platform === "darwin";
  return {
    newTab: "CmdOrCtrl+T",
    newWindow: "CmdOrCtrl+Shift+N",
    closeTab: "CmdOrCtrl+W",
    closeWindow: "CmdOrCtrl+Shift+W",
    reopenClosedTab: "CmdOrCtrl+Shift+T",
    nextTab: mac ? "Cmd+Shift+]" : "Ctrl+Tab",
    previousTab: mac ? "Cmd+Shift+[" : "Ctrl+Shift+Tab",
  };
}

/** One tab as it is kept for the next start: its path on the server, its title and icon to show until it loads, and whether it is pinned. */
export type SavedTab = { path: string; title?: string; icon?: string; pinned?: true };
export type SavedWindow = { tabs: SavedTab[]; active: number };
/** The windows' tabs on one server: its origin, or "local" for Leafdesk on this computer (last-page.ts). */
export type SavedTabs = { server: string; windows: SavedWindow[] };

/** Paths a tab is restored on: Leafdesk's pages and screens in a workspace, and AI chat. */
const TAB_PATH = /^\/(?:w\/[\w-]{1,100}(?:\/[\w-]{1,100}){0,4}|ai)$/;
const MAX_SEARCH = 500;
const MAX_TITLE = 200;
const MAX_TABS = 50;
const MAX_WINDOWS = 10;

/**
 * The path (and query) to keep of a tab showing `url` from `origin`: one of Leafdesk's pages there,
 * else the server's home. Nothing from elsewhere is kept, so a saved tab only opens the server's pages.
 */
export function tabPath(url: string | undefined, origin: string | undefined): string {
  if (!url || !origin) return "/";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "/";
  }
  if (parsed.origin !== origin || !TAB_PATH.test(parsed.pathname)) return "/";
  return parsed.search.length <= MAX_SEARCH ? `${parsed.pathname}${parsed.search}` : parsed.pathname;
}

/** Whether a saved path is one a tab may open (tabPath's rule, read back from the settings file). */
function isTabPath(path: unknown): path is string {
  if (typeof path !== "string") return false;
  if (path === "/") return true;
  const query = path.indexOf("?");
  const pathname = query < 0 ? path : path.slice(0, query);
  return TAB_PATH.test(pathname) && path.length - pathname.length <= MAX_SEARCH && !path.includes("#");
}

function readTab(value: unknown): SavedTab | null {
  if (!value || typeof value !== "object") return null;
  const { path, title, icon, pinned } = value as Partial<SavedTab>;
  if (!isTabPath(path)) return null;
  const tab: SavedTab = { path };
  if (pinned === true) tab.pinned = true;
  if (typeof title === "string" && title) tab.title = title.slice(0, MAX_TITLE);
  const saved = readIcon(icon);
  if (saved) tab.icon = saved;
  return tab;
}

/** The saved tabs from the settings file, if they are such: anything else in them is dropped. */
export function readSavedTabs(value: unknown): SavedTabs | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { server, windows } = value as Partial<SavedTabs>;
  if (typeof server !== "string" || !server || !Array.isArray(windows)) return undefined;
  const read = windows
    .map((window: unknown): SavedWindow | null => {
      if (!window || typeof window !== "object") return null;
      const { tabs: list, active: shown } = window as Partial<SavedWindow>;
      if (!Array.isArray(list)) return null;
      const tabs = list.map(readTab).filter((tab): tab is SavedTab => tab !== null).slice(0, MAX_TABS);
      if (!tabs.length) return null;
      const active = Number.isInteger(shown) && (shown as number) >= 0 && (shown as number) < tabs.length ? (shown as number) : 0;
      return { tabs, active };
    })
    .filter((window): window is SavedWindow => window !== null)
    .slice(0, MAX_WINDOWS);
  return read.length ? { server, windows: read } : undefined;
}

/** The windows to open at the start on `server`: the tabs saved there, else one tab on `fallback`. */
export function windowsToRestore(saved: SavedTabs | undefined, server: string | undefined, fallback: string): SavedWindow[] {
  if (saved && server && saved.server === server) return saved.windows;
  return [{ tabs: [{ path: fallback }], active: 0 }];
}

/**
 * A tab's title from its page's: Leafdesk ends every title with its name ("Page · Leafdesk"),
 * which a tab has no room for.
 */
export function tabTitle(title: string) {
  const trimmed = title.replace(/\s+[·|–—-]\s+Leafdesk$/u, "").trim();
  return trimmed || title.trim();
}

/** A page's icon as the page reports it: an emoji (lib/icon.ts on the server), else none. */
export function readIcon(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const icon = value.trim();
  return icon && [...icon].length <= 8 ? icon : null;
}

/**
 * The shade a dialog's backdrop lays over a page (`<html data-tab-strip-shade>`, from
 * src/components/desktop-tab-strip.tsx in the web app), which the strip lays over itself too: a
 * computed CSS color such as `rgba(0, 0, 0, 0.3)` or `oklab(0 0 0 / 0.3)`; null for none or
 * anything else.
 */
export function readShade(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 80) return null;
  return /^(rgba?|hsla?|oklab|oklch|lab|lch|color)\([a-z0-9 .,%/-]+\)$/.test(value) ? value : null;
}

/**
 * Where the tab strip lies over a page: all its width but what its sidebar takes at the left and
 * right edges, in the page's CSS pixels.
 */
export type StripRoom = { left: number; right: number };

/**
 * What a page of the server reports through `<html data-tab-strip-room>` (src/components/desktop-tab-strip.tsx
 * in the web app): "left right", or "none" for the strip above the page; null: anything else.
 */
export function readStripRoom(value: unknown): StripRoom | "none" | null {
  if (value === "none") return "none";
  if (typeof value !== "string") return null;
  const match = /^(\d{1,5}) (\d{1,5})$/.exec(value);
  return match ? { left: Number(match[1]), right: Number(match[2]) } : null;
}

/** macOS's window buttons at the window's left edge: a strip that starts before this leaves them room. */
export const CONTROLS_WIDTH = 78;

type Box = { x: number; y: number; width: number; height: number };

/** The line between two tabs side by side, in the window's background. */
export const SPLIT_GAP = 1;

/**
 * Two tabs side by side in `page` (below the strip): halves with a line between them, the first
 * tab at the window's start (its right edge right to left).
 */
export function splitPage(page: Box, rtl: boolean): [Box, Box] {
  const first = Math.max(0, Math.floor((page.width - SPLIT_GAP) / 2));
  const secondX = page.x + first + SPLIT_GAP;
  const start: Box = { x: page.x, y: page.y, width: first, height: page.height };
  const end: Box = { x: secondX, y: page.y, width: Math.max(0, page.x + page.width - secondX), height: page.height };
  return rtl ? [end, start] : [start, end];
}

/**
 * Where the tab strip and the shown tab go in a window of `width` × `height`: the strip over the
 * page beside its sidebar (`room`, at the page's `zoom`), the page filling the window; without
 * room, the strip across the top and the page below it. `clearOfControls`: the strip starts past
 * macOS's window buttons, so it needn't leave them room.
 */
export function placeStrip(room: StripRoom | null, width: number, height: number, stripHeight: number, zoom: number): { strip: Box; page: Box; clearOfControls: boolean } {
  if (!room) {
    return {
      strip: { x: 0, y: 0, width, height: stripHeight },
      page: { x: 0, y: stripHeight, width, height: Math.max(0, height - stripHeight) },
      clearOfControls: false,
    };
  }
  const x = Math.min(width, Math.round(room.left * zoom));
  const end = Math.max(x, width - Math.round(room.right * zoom));
  return {
    strip: { x, y: 0, width: end - x, height: Math.round(stripHeight * zoom) },
    page: { x: 0, y: 0, width, height },
    clearOfControls: x >= CONTROLS_WIDTH,
  };
}
