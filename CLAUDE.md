# Working on Leafdesk

Only what the code, the tests and CI do not already tell you: invariants a new feature has to keep, traps that cost a
round, and the checks. For architecture see `docs/development.md` *Architecture*; for scripts and e2e files, *Development*;
for texts, CONTRIBUTING.md *Translations*. Read the code for where things live.

A workspace of pages and databases (Next.js 16 App Router + Hocuspocus in one Node process, `server.ts`; PostgreSQL 18
through Drizzle; Better Auth; BlockNote on Yjs). `desktop/` (Electron) is its own pnpm project with its own lockfile
(`cd desktop && pnpm install`); `site/` and `extension/` have no build.

## Invariants a change must keep

Access and identity
- `src/server/access.ts` alone decides who may see or change a page (`requirePageAccess`, `pageVisibleTo`; for rows
  `childVisibleTo`). Every operation runs as a real user id and access is worked out in SQL when it runs, never carried
  over from earlier. Background work runs as a stored person and is checked again when it runs.
- A person-facing check through a helper that skips sign-in policies (`pageAccessOf`, `findMembership`, `rowMailAccess`)
  also asks `sessionHeldBack`.
- A new way to create sessions goes through Better Auth's `internalAdapter.createSession` inside an auth endpoint (as
  `server/phone-sign-in.ts`): add its path to `AUTH_METHOD_BY_PATH` and the two-factor matcher in `lib/auth-security.ts`,
  never copy another session's `ssoProviderId`, and give the endpoint `use: [formCsrfMiddleware]` (Better Auth checks
  Origin only on requests with cookies). A session deleted with raw SQL needs `disconnectEndedSessions`.
- Exports go through `workspaces.ts` `exportAllowed`; a permanent delete asks `deleteForeverAllowed`.
- `src/server/legal-hold.ts` is the one check before content is deleted for good: a new hard delete of pages, rows,
  files or what people wrote calls it (moving to the trash does not).
- A fetch of an address a member or visitor gives passes `{ untrusted: true }` (`connections/fetch.ts`): only
  `WEB_FETCH_ALLOWED_HOSTS` applies, never `CONNECTOR_ALLOWED_HOSTS`. A synced database's network calls reach
  `CONNECTOR_ALLOWED_HOSTS` only inside `sync-reach.ts` `withSyncReach`; a new sync network call goes inside it.
- Never load a third-party script on the app's address (session cookies live there); analytics headers are set only on a
  site's own domain.
- Page decoration (background, cover, anything like them) never loads a URL or image a person supplies, only colors,
  patterns and gradients written in the stylesheet (`src/lib/page-background.ts`). The owner asked for this to keep the
  attack surface small; file and image blocks are content, not decoration.
- Every query that serves or lists a publication to visitors adds `livePublication()` (links can expire; no job
  unpublishes). A new block with private props gets a case in `published-body.ts` `sanitizeValue`. A path a published
  page needs on a site host goes into `routeOnSiteHost`.
- A new read of views adds `viewOwnedBy(userId)`; published or copied views take only `ownerId is null`.
- Rows a non-owner trashes in bulk and page exports in bulk notify owners (`mass-trash.ts`, `mass-export.ts`); new bulk
  paths call them.

Data and writes
- The Yjs document is the source of truth for page content. Server writes go through `getCollab()`; a `build` passed to
  `writeBlocks`/`editBlocks` must be safe to run twice (it is retried when the body changed meanwhile).
- Unique ID numbers come from Postgres triggers (`drizzle/0131_unique_id.sql`), never from app code. Copies that must
  keep numbers insert the rows before the property.
- A row write that can repeat a unique value is wrapped in `withUniqueValues`; a batch calls `dropRepeatedValues` first.
  Required values: writes that give a row's values at once pass `requireFilled`.
- A new schema write in `databases.ts` gets a `trackSchema` wrapper; making a new database with properties runs inside
  `asSetup`. A new property-id field of `ViewConfig` goes into `lib/duplicate.ts` (`remapViewConfig`,
  `dropPropertyReferences`), `lib/convert-property.ts` `retypeViewConfig` and `lib/views.ts` `layoutConfigError`.
- Row values are checked in `databases.ts` `normalizeRowProperties`; a write that stores values another way
  (`ai-properties.ts` `saveValue`) calls `followOrRefuse` itself.
- A write of the model's (agent runs, chat, approved proposals) sets `WriteActor.model`, so `writeBlocks` turns media that
  would load another site into links; a new place where a model writes a page sets it.
- Team messages: every write goes through `messages/core.ts` `write` (or it is never seen live nor caught up); a new
  browser-callable operation goes into the `OPS` table in `socket.ts`. Anything storing messages without a person writing
  them (an import) must not call `sendMessage`, or mentions of agents start runs. Message views sent to a person pass
  `viewer`.
- Better Auth `before` hooks: a returned `body` is merged into the request body, so leaving a key out does not remove
  it; `delete` it from `ctx.body` (`src/lib/auth-options.ts`).
- Tables with `$onUpdate` (`grep -rn 'onUpdate' src/db/schema`) get a new `updated_at` on every Drizzle `update()`; to
  leave a row exactly as it was (restores, repairs) use raw SQL through `tx.execute(sql\`…\`)`.
- Drizzle: a column put into a `sql` template inside `select({…})` renders without its table, so in a correlated
  subquery it resolves to the subquery's own table; write outer columns qualified by hand.

AI, agents, MCP, API
- `src/server/ai/index.ts` is the only door to the model library. Outside text goes to the model through `ai/frame.ts`
  `externalData`/`frameData`.
- Anything that carries data out (web calls, outbound tools) asks first in the chat and in agent runs the person did not
  write; a new outbound tool goes through `lib/web-calls.ts`.
- Every starter of agent runs filters `kind = internal` (external agents run nothing here); `startTriggered`
  (`server/triggers.ts`) starts every run. A new source of outside words goes into `lib/agents.ts` `readOthersWords`.
- A new MCP tool outside `CORE_TOOLS` gets a category in `mcp/catalog.ts`; tools without `readOnlyHint: true` are
  treated as writes, so keep reads and writes in separate tools (clients ask before writes). Only the first 2048
  characters of the instructions reach Claude Code. `ops.inputs` is shared with the REST API's OpenAPI: change MCP's view
  of an input with `.extend` in `mcp/`, not there.
- The MCP app bundle (`mcp/app-bundle.ts`) is generated by `pnpm tsx scripts/mcp-app.ts`; run it after changing the
  view's sources, including after a merge (`app-bundle.test.ts` fails otherwise).
- The coding-agent hook `public/agent-hooks/leafdesk-hook.mjs` reads `GET /memory` and `GET /search`: a change to their
  answers' shape is a change to it.
- A new background job is started in `server.ts` after `listen`. Use `startSweep` or a DB queue claiming rows with
  `for update skip locked`. State shared between Next's bundle and `server.ts` lives on `globalThis.__leafdesk*` (separate
  module graphs).
- `server.ts` imports `src/server/*` only after env is loaded (they read `DATABASE_URL` at import).
- Import readers (`src/lib/import/`) take untrusted files up to 100 MB on the one process: no regex that retries a
  quantified run against what follows (`\s+X$`, adjacent `\s*`); scan by hand and add a `fast()` test.
- `pdfmake` must stay in `serverExternalPackages` in `next.config.ts` (bundled, it loses its font files).

Frontend
- No user-facing string in code: add the key to `src/i18n/messages/en/<ns>.json` and every other locale. Add the texts
  before the code that reads them: a missing key makes `tsc` run out of memory ("Map maximum size exceeded") instead of
  failing with an error. Code that runs outside a request uses `createTranslator` with `loadMessages`.
- `docs/design.md` is the interface's rules; use the tokens in `src/app/globals.css`. Server components may render
  `src/components/ui.tsx` components but must not call its `cn()`.
- Per-row and per-card components do not call `useRouter`, `useSearchParams` or `usePathname` (in Next 16 they re-render
  on every URL change); the router is read once in `database-page.tsx` and handed down.
- Next runs a tab's server actions one at a time: reads a component fires on its own go through `read()`
  (`components/read.ts`, listed in `READS`); an e2e script calling an action no client calls any more fails with "No id
  for": call `/api/read/<name>` (`callRead`). A dialog, menu or panel whose code loads on first open is a `lazyPart`, not
  `next/dynamic` with `ssr: false`.
- Anything in `src/app/w/[workspaceId]/layout.tsx`'s static imports is in every workspace route's first load: load
  editors, views and dialogs there lazily. Put new helpers in a module of their own instead of small shared ones reached
  from there (they get copied into several chunks).
- Avatar initials are upper-cased by the page's locale (`lib/presence.ts` `initialOf`); a bare `toLocaleUpperCase()` fails
  hydration for Turkish.
- Something fixed to the window's top edge starts at `top-(--app-top)`; something fixed to the bottom clears a phone's
  home indicator (`bottom-safe-4`, `pb-(--safe-bottom)`).
- A place kept across async work in the editor is a Yjs relative position (others' edits arrive as whole-document
  replacements, so ProseMirror mapping does not follow them). A new editable editor of page blocks adds `TabKeys`.
- A new setting gets an entry in `src/lib/settings-search.ts`.

## Migrations

- Change `src/db/schema/*`, then `pnpm db:generate`. Hand-written SQL goes after the generated statements behind
  `--> statement-breakpoint`, or in `drizzle-kit generate --custom --name <name>`. The server never migrates on start:
  run `pnpm db:migrate`.
- Never edit a migration's SQL once it has shipped, not even a trailing newline: databases record its hash and
  `scripts/upgrade-test.sh` fails.
- Renumbering after a parallel branch took the number: rename the file, its journal tag and the snapshot `id`/`prevId`
  chain, and keep `when` in `_journal.json` increasing (`max(now, previous + 1)`); Drizzle silently skips a migration whose
  `when` is older than the last applied one, on existing databases only.
- `src/db/schema/auth.ts` is generated by `pnpm auth:schema`; do not edit it by hand.
- Every new table goes into `BACKED_UP` or `LEFT_OUT` in `src/server/backup/tables.ts` (a test fails otherwise).
- A new server env var goes into `src/lib/env.ts` (AI settings: `src/server/ai/config.ts`), `.env.example` and the
  `app.environment` list in `docker-compose.yml`; desktop local mode passes only the variables in
  `desktop/src/local-server.ts`. A new runtime CLI script is added to the `COPY scripts/…` line in `Dockerfile`.

## Budgets and the tests that guard layout

`access.test.ts` fails if any file outside the allowed modules mentions `workspace_member`/`workspaceMember`, even in a
comment: a per-person-per-workspace preference gets its read/write function in `workspaces.ts` and others call it.
`tools-context.test.ts` and `scripts/bundle-budget.ts` hold the MCP tool-list and client-JS budgets: raise a number only
on purpose, in the same commit, and first move what is needed only now and then into a docs topic or a lazy chunk.

## Running and checking

CI (`.github/workflows/ci.yml`) runs typecheck, lint (`--max-warnings 0`), the translation check, the full test suite,
`next build`, the bundle budget and the e2e scripts. Locally, run only what your change touches: `pnpm typecheck`, `pnpm
eslint <changed files>`, `pnpm vitest run <test files>`, and the `scripts/<area>-e2e.ts` of the area you changed (`pnpm tsx
scripts/<name>-e2e.ts`). Each e2e script's header says whether it needs a running server or must run with none on the same
database (a server's workers would take the queued work).

- On macOS `HOSTNAME=localhost` binds only `::1` while the server fetches its own JWKS from `127.0.0.1`: MCP then answers
  401 "no token payload". Leave `HOSTNAME` unset or use `127.0.0.1`.
- No Prettier config exists; format by hand in the surrounding style (about 160 columns).
- Every user-visible change gets an entry under `## Unreleased` in CHANGELOG.md (`### Added`/`Changed`/`Fixed`), with a
  bold lead sentence, migration numbers and new env vars named.

## Releases

The version lives in `package.json`, `site/index.html`, `extension/manifest.json`, example strings in `.env.example`,
`README.md`, `.github/workflows/{docker,desktop}.yml` and the Dokploy template (`deploy/dokploy/leafdesk/`); find them with
`git grep -n '<old version>' -- ':!CHANGELOG.md' ':!pnpm-lock.yaml' ':!drizzle'`. A release heading `## X.Y.Z — date` starts
with `### Upgrading from <previous>`. Publishing a GitHub release builds the Docker image and the desktop installers.

## Don't name the products we take ideas from

Commit messages, pull request descriptions, code comments and changelog entries describe what Leafdesk does on its own
terms; they never mention Notion or another product a feature was modelled on or compared with. Naming a product is fine
only where Leafdesk works with it (the Notion importer, connectors, the trademark notice).
