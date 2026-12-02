// Fails when the JavaScript a browser downloads grows past the budgets below. Run after `pnpm build`:
//   pnpm tsx scripts/bundle-budget.ts
// A route's first load is the chunks its client reference manifest lists for its layouts, page and
// error boundaries, plus the runtime every page loads (build-manifest.json's rootMainFiles). Every
// other chunk loads on demand (a lazy component, a dynamic import). Sizes are gzipped, as served.
// Raise a budget on purpose, in the same commit as the change that needs it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

/**
 * Gzipped kB, for what a person waits for rather than what the build holds:
 *
 * - `routeFirstLoad`: the largest first load of any route, what opening that page downloads: a
 *   page or database (about 768 kB, the editor and the table view among it), then Settings (about
 *   470 kB) and the workspace's other routes (about 365 kB).
 * - `firstLoadShared`: every chunk any route loads first, together (about 1172 kB); it grows when
 *   code moves into first loads, even into a route the largest doesn't show (the desktop app's
 *   `/quick-task` window, the New task form on a route of its own, about 35 kB). Of that, about 80 kB
 *   are what pages and databases do on their own: views' color rules, the "Available offline"
 *   switch, the meeting block's editor spec, reactions and the discussions panel, form
 *   conditions, place values and new chat cards, then suggested edits' pending count, the
 *   verified badge, pinned properties and properties beside the body, comments on property
 *   values, the feed's reactions, the chat's model picker, research steps and scope, the inbox's
 *   swipes, link mentions, button colors, the floating outline's loader, the comments panel's
 *   person filter and personal filters on views people can't change, then editing values on cards, the fill
 *   handle, date formats, comment links and mentions, the view's default template and vertical
 *   lines, the link button's page search, `+` for new pages, code captions, the backlinks
 *   popup, ratings' stars and durations in cells, personal views' tabs and the unique values
 *   switch; their dialogs (row access,
 *   color rules, Build with AI, import, verifying a page, page webhooks, button settings, image
 *   crop, turning blocks into a page) and the feed view load when opened.
 * - `onDemandChunk`: the largest chunk loaded on demand. Lazy code is free until it is used, so
 *   there is no sum of it, but one chunk is still downloaded whole when it is: the Mermaid diagram
 *   layouts (elkjs) are the largest, about 430 kB, fetched only for a diagram that uses them.
 *
 * Built-in icons cost every route about 2 kB: the icon value's reader and the component that draws
 * one, whose drawings load when one shows; the names list (for checking icons) stays out of them
 * but Settings (lib/callout-styles-parse.ts).
 *
 * What keeps first loads small: the workspace layout loads no editor (the row panel's page view is
 * lazy), database views other than table, gallery and list load when shown, and dialogs used now
 * and then (automations, import, PDF export, QR codes) load when opened. The editor loads only the
 * dictionary of the language in use, after itself: ours (Turkish, Indonesian, Thai) about 3 kB
 * each, BlockNote's (one module) about 30 kB together, English none.
 *
 * Typed dates, tags in the search box, named versions and dictation's shortcut cost a page's first
 * load about 3 kB and all first loads together about 4 kB; the grammar, the tag list, the version
 * prompt and the recorder load when used.
 *
 * Rating stars, durations, unique values and personal views in database cells and the view bar
 * cost a page's first load about 2 kB and all first loads together about 3 kB; the number format
 * menu and the sync dialogs load when opened.
 *
 * The AI chat's approval of each web call (its address shown), the invitation email limit's note
 * and the sign-in policy gate for Telegram links and API token scopes add under 1 kB to a page's
 * first load and to all first loads together.
 *
 * The chat box's toolbar menu for where answers come from, models' names and the sidebar's
 * conversations grouped by day add about 0.5 kB to both; the full-page chat's suggestions load
 * with its own route.
 *
 * A dashboard's period, the change on number widgets and view filters' quarters add about 0.5 kB
 * to a page's first load and to all first loads together.
 *
 * A table's header row and a database page's view bar kept in sight as the page scrolls add under
 * 1 kB to a page's first load and to all first loads together.
 *
 * Pivot views cost a page's first load about 0.5 kB and all first loads together under 1 kB (their
 * settings' checks, quarter grouping, the icon and text group names); the view, its settings page
 * and the published table load when shown.
 *
 * The chat box keeping its edges in line with the messages above it (it measures the list's
 * scrollbar) and growing with its text add about 0.25 kB to a page's first load and to all first
 * loads together.
 *
 * An agent's own page (its header; the chat loads with it) adds about 1.5 kB to all first loads
 * together, as a route of its own.
 *
 * The Mail tab's page (the folder's list, its keys and undo) adds about 9 kB to all first loads
 * together, as a route of its own; the open thread and a new message load when shown. Its tab in
 * the sidebar adds about 0.3 kB to every route's first load; its folders load when it is picked.
 * Asking the server to read the list's first messages ahead, and changing the address without a
 * server round trip, add about 0.5 kB to all first loads together.
 *
 * Dialogs' shared parts (title bar, body, footer bar, in components/ui.tsx, which every route loads)
 * and the inbox's tabs and row actions add under 1 kB to a page's first load and about 1 kB to all
 * first loads together.
 *
 * The chat box's Thinking picker (beside the model, shown as soon as the box is) adds about 0.3 kB
 * to a page's first load.
 *
 * Grouping by text, numbers and formulas (letters, number ranges and their labels, in
 * lib/grouping.ts, which every table loads) adds about 1 kB to a page's first load and to all
 * first loads together.
 *
 * The boxes beside the agent's page and the AI chat load with what fills them; the pages' new
 * layout (lib/side-layout.ts, the agent's card) adds about 1 kB to all first loads together.
 * The lines to a chat's questions and its button back to the latest load lazily too, but
 * ChatThread, in every workspace page's first load, takes about 1 kB more to place them.
 *
 * An AI chat answer that goes on through a reload (its run id, Stop on the server, following it
 * again) reads its stream in a module loaded with the first answer, but useChat, held beside every
 * workspace page, still adds about 0.1 kB to a page's first load.
 *
 * Shortcuts matched by the letters a keyboard types (TanStack Hotkeys' matcher in lib/shortcuts.ts,
 * which the sidebar and pages load) add about 1 kB to a page's first load and about 2 kB to all
 * first loads together.
 *
 * A row's page telling the server it was closed, so automations waiting for a new row to be filled
 * in go on, adds about 0.1 kB to all first loads together.
 *
 * Agenda views (their icon and name in the view menus, their settings' checks and what loads the
 * view and its setup dialog when shown) add about 0.4 kB to a page's first load and about 1 kB to
 * all first loads together; the view, its setup dialog and settings load when shown.
 *
 * The Mail tab's editor loads with the composer, but it is built on the same TipTap modules as the
 * page editor, and what it uses of them that the page editor doesn't (the shared module carries
 * both) adds about 3 kB to a page's first load and to all first loads together. It is bound to
 * React without TipTap's React package, which would add about 2 kB more.
 *
 * The Mail tab's page itself (its list, and opening a draft or a sent message taken back in the
 * pane) adds about 0.5 kB to all first loads together; the composer and drafts load when shown. *
 * The Mail tab's AI (a thread's summary in the open thread, the composer's writer loaded when
 * opened) adds about 3 kB to all first loads together and under 1 kB to any page's: the thread's
 * new code moves shared modules between chunks, copying a few server-action stubs into more of them.
 *
 * The AI chat on the person's mail (the steps of a search, read or draft, and a draft's approval
 * card with its sender and recipients, in ChatThread) adds under 0.5 kB to all first loads together.
 * Snoozing in the Mail tab (the list's snooze times, its key and buttons; the picker loads when
 * opened) and the composer's snippets menu (loaded with the composer) add about 1 kB to the Mail
 * tab's route and under 1 kB to a page's, and about 5 kB to all first loads together: the changed
 * graph takes My tasks' list out of a chunk the home and tasks routes shared, so each now carries
 * its own copy (about 2 kB).
 * Agents' access to your email adds a quarter of a kB to a page's route: the agent settings' mail
 * section loads when shown, leaving its loader and the rule of which runs read mail.
 * Agents run by new email (the steps of sorting and summarizing a thread in ChatThread, the
 * agents' marks in the Mail tab's list) add under 0.5 kB to all first loads together.
 * Changes an agent proposes from email, shown under its run's message in the agent's chat, add a
 * few dozen bytes to a page's route (the box itself loads when a run proposed something), which
 * stood at its budget.
 * The Mail tab's unread count, the chat box's chips stepping aside while dictating and the agents
 * in the sidebar's chat tab add under 0.5 kB to all first loads together, which stood at its budget.
 * An agent's chat box made the AI chat's (files dropped or pasted, dictation, growing with its
 * text) and reminders set from the AI chat add a few hundred bytes to a page's route, which stood
 * at its budget.
 * Stopping an agent's answer and undoing a note the chat kept (the step's Undo, shared by the AI
 * chat and agents' chats in ChatThread) add about 0.15 kB to a page's route, which stood at its
 * budget.
 * Taps on a table's cells on a touch screen (a tap selects, a double tap edits, a tap on the
 * selected cell opens its menu, which loads when first touched) add under 1 kB to a page's route,
 * which stood at its budget; saving a cell's text when its field loses focus (the phone keyboard's
 * Done) a few dozen bytes more.
 * The Memory page (the person's notes, the workspace's and each teamspace's, one section at a time)
 * is a route of its own: its chunk adds about 3 kB to all first loads together, less the Memory
 * dialog it replaces in every workspace page's first load.
 * The inbox's Focus and Other tabs and Settings' list of sender rules (with its Remove button) add
 * under 0.5 kB to all first loads together, which stood at its budget.
 * The chat list's marks for an answer waiting for its person or not seen yet, with marking a
 * conversation seen as it shows, are in every workspace page's first load (the sidebar's chat tab
 * and the panel): under 1 kB to all first loads together, which stood at its budget.
 * The sidebar's agents tab as a place of its own (groups, dragging, New agent; the same list under
 * the pages tab) adds about 4 kB to a page's route and to all first loads together, which stood at
 * their budgets.
 * The sidebar's g then a letter and the rail's marks (due tasks, a chat or agent waiting) work on
 * every workspace page, so they sit in its first load: about 2 kB to a page's route and 1 kB to all
 * first loads together.
 * The Messages place is a route of its own: a channel's list, its messages and the message box add
 * about 27 kB to all first loads together, for which that budget rose 15 kB. Its dialogs, side
 * views, threads, the switcher and messages' Markdown (preloaded as the page opens) load when shown;
 * its tab in the sidebar loads when picked.
 * Its Catch up button (the card loads when opened), the import of another chat's export (its dialog
 * loads when opened) and agents answering in channels (their source in agents' runs and triggers)
 * add about 1.5 kB to all first loads together, for which that budget rose 2 kB.
 * The search box over an agent's kept notes (its settings' Memory section) adds a few hundred bytes
 * to all first loads together, which stood at its budget: it rose 1 kB.
 * A message's files opening in the file viewer and its videos playing in place add about 1.5 kB to
 * the Messages route (link cards, a channel's webhooks and the phone code's dialog load when shown),
 * and the phone's sign-in page from a QR code is a route of its own (under 1 kB): all first loads
 * together stood at their budget and rose 3 kB.
 * The Library is a route of its own (its tabs' lists, search and new buttons; New agent's dialog
 * loads when opened), and the Memory page laid out like a database (tabs, toolbar, groups, a note's
 * dialog): about 6 kB to all first loads together, for which that budget rose 8 kB.
 * Polls in messages (sending one, its card's loader), planning time on the Calendar (dragging,
 * moving and resizing blocks on the week), the inbox's quiz and approval items and a page's
 * approval state and menu item add about 3 kB to all first loads together, which stood at their
 * budget: it rose 4 kB. Their dialogs, the To plan list, a quiz and the approval badge, history and
 * banner load when shown.
 * The 0.9 wave adds about 18 kB to all first loads together, for which that budget rose 21 kB: the
 * booking page is a route of its own (`/b/[token]`, about 7 kB), and the rest is spread thin over
 * the routes that show it: the HTML and agent blocks in the editor's menus and published bodies,
 * the chat's Plan first switch and plan cards' loader, Zendesk and Salesforce among synced
 * databases' sources, meeting speakers, Auto model and Teams in Settings, the Calendar's booking
 * button, the inbox's Catch up and the Library's skill suggestions. Their dialogs, cards and the
 * frame's source editor load when shown; an external agent's settings and the Teams link card load
 * in chunks of their own.
 * Keeping agents' work good adds about 1 kB to most routes: the Required switch and AI check entry
 * of the property menu and the marks of required values, run ratings' loader and the Tests section
 * in an agent's settings, the shared pipeline in New agent, the JSON feed among synced databases'
 * sources and a Run an agent step's volume. With it the bundler gives the property and AI helpers
 * that the workspace's routes and the published ones share a chunk for each group of routes
 * instead of one for both (about 10 kB, loaded once by a route either way), so all first loads
 * together rose 7 kB. The rating marks, the tests, the pipeline's dialog, the AI check's form and
 * the feed's tab and dialog load when shown.
 * Team messages and the calendar kept on the device: the copies' code loads when first used, but
 * the messages store's restoring and keeping, and its read marks waiting for the server's answer,
 * run as it starts: about 1 kB to all first loads together, which stood at its budget: it rose 1 kB.
 */
const BUDGET = { routeFirstLoad: 804, firstLoadShared: 1345, onDemandChunk: 450 };

const NEXT = ".next";
const kB = (bytes: number) => bytes / 1024;

const gzipped = new Map<string, number>();
function gzipSize(file: string) {
  let size = gzipped.get(file);
  if (size === undefined) {
    size = gzipSync(readFileSync(join(NEXT, file)), { level: 9 }).length;
    gzipped.set(file, size);
  }
  return size;
}

function manifests(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return manifests(path);
    return name.endsWith("_client-reference-manifest.js") ? [path] : [];
  });
}

let buildManifest: { rootMainFiles: string[] };
try {
  buildManifest = JSON.parse(readFileSync(join(NEXT, "build-manifest.json"), "utf8"));
} catch {
  console.error("No build found in .next; run `pnpm build` first.");
  process.exit(1);
}

const firstLoad = new Set(buildManifest.rootMainFiles);
const routes: { route: string; size: number }[] = [];
for (const path of manifests(join(NEXT, "server", "app"))) {
  const sandbox: { globalThis?: unknown; __RSC_MANIFEST?: Record<string, { entryJSFiles?: Record<string, string[]> }> } = {};
  sandbox.globalThis = sandbox;
  runInNewContext(readFileSync(path, "utf8"), sandbox);
  for (const [route, manifest] of Object.entries(sandbox.__RSC_MANIFEST ?? {})) {
    const files = new Set(buildManifest.rootMainFiles);
    for (const chunks of Object.values(manifest.entryJSFiles ?? {})) chunks.forEach((chunk) => files.add(chunk));
    files.forEach((file) => firstLoad.add(file));
    routes.push({ route, size: [...files].reduce((sum, file) => sum + gzipSize(file), 0) });
  }
}
if (routes.length === 0) {
  console.error("No client reference manifests found; the build output format may have changed.");
  process.exit(1);
}

const chunkDir = join(NEXT, "static", "chunks");
const allChunks = readdirSync(chunkDir, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".js"))
  .map((name) => relative(NEXT, join(chunkDir, name)));
const missing = [...firstLoad].filter((file) => !allChunks.includes(file));
if (missing.length > 0) {
  console.error(`First-load chunks missing from ${chunkDir}: ${missing.slice(0, 3).join(", ")}; the build output format may have changed.`);
  process.exit(1);
}
const shared = [...firstLoad].reduce((sum, file) => sum + gzipSize(file), 0);
const onDemand = allChunks.filter((file) => !firstLoad.has(file)).map((file) => ({ file, size: gzipSize(file) }));
onDemand.sort((a, b) => b.size - a.size);
const onDemandTotal = onDemand.reduce((sum, chunk) => sum + chunk.size, 0);

routes.sort((a, b) => b.size - a.size);
const row = (size: number, name: string) => `  ${kB(size).toFixed(0).padStart(6)} kB  ${name}`;
console.log("Largest first loads (gzipped):");
for (const { route, size } of routes.slice(0, 8)) console.log(row(size, route));
console.log(`First-load chunks of all routes: ${kB(shared).toFixed(0)} kB in ${firstLoad.size} chunks`);
console.log("Largest chunks loaded on demand:");
for (const { file, size } of onDemand.slice(0, 5)) console.log(row(size, file));
console.log(`On demand in all: ${kB(onDemandTotal).toFixed(0)} kB in ${onDemand.length} chunks (no budget: each loads only when used)`);

const failures: string[] = [];
const largest = routes[0];
if (kB(largest.size) > BUDGET.routeFirstLoad) {
  failures.push(`${largest.route} loads ${kB(largest.size).toFixed(0)} kB, over the ${BUDGET.routeFirstLoad} kB budget`);
}
if (kB(shared) > BUDGET.firstLoadShared) {
  failures.push(`the first-load chunks of all routes are ${kB(shared).toFixed(0)} kB, over the ${BUDGET.firstLoadShared} kB budget`);
}
const biggest = onDemand[0];
if (biggest && kB(biggest.size) > BUDGET.onDemandChunk) {
  failures.push(`${biggest.file}, loaded on demand, is ${kB(biggest.size).toFixed(0)} kB, over the ${BUDGET.onDemandChunk} kB budget for one chunk`);
}
if (failures.length > 0) {
  for (const failure of failures) console.error(`Over budget: ${failure}.`);
  console.error("Load the new code lazily (or split it), or raise the budget in scripts/bundle-budget.ts if the growth is intended.");
  process.exit(1);
}
console.log(
  `Within budget (first load ${BUDGET.routeFirstLoad} kB, all first loads ${BUDGET.firstLoadShared} kB, one on-demand chunk ${BUDGET.onDemandChunk} kB).`,
);
