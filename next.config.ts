import { randomUUID } from "node:crypto";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import createNextIntlPlugin from "next-intl/plugin";

// One id per `next build`: Next writes it to .next/BUILD_ID, which the server reads at runtime, and
// it is compiled into the browser bundle, so a tab can tell it isn't running the server's build
// (see lib/build-id). Development has none: the bundle changes under an open tab all the time.
// Kept in the environment so build workers that load this file again inherit the same id.
const buildOnly = (phase: string): NextConfig => {
  if (phase !== PHASE_PRODUCTION_BUILD) return {};
  const buildId = (process.env.LEAFDESK_BUILD_ID ||= randomUUID());
  return { generateBuildId: () => buildId, env: { LEAFDESK_BUILD_ID: buildId } };
};

const config = (phase: string): NextConfig => ({
  ...buildOnly(phase),
  // The desktop app's build (desktop/scripts/bundle-server.ts): only the files the server runs, its
  // packages traced from the repository alone (not from a checkout around it). Without the image
  // optimizer, which nothing uses and whose sharp is native code for one kind of processor: the
  // same server goes into both Mac apps. Without the type check: CI's check job type checks the
  // same commit (`pnpm typecheck` and its own `next build`), and here it would run again on each
  // platform, for minutes, needing more memory than Node gives itself on the macOS runner.
  ...(process.env.LEAFDESK_STANDALONE === "1" && {
    output: "standalone",
    outputFileTracingRoot: process.cwd(),
    // pdfmake's fonts, which it reads by path (server/pdf.ts): the trace doesn't see them. One
    // route is enough, the packages are shared.
    outputFileTracingIncludes: { "/api/ai/chat": ["./node_modules/.pnpm/pdfmake@*/node_modules/pdfmake/fonts/Roboto/*.ttf"] },
    images: { unoptimized: true },
    typescript: { ignoreBuildErrors: true },
  }),
  // Loaded by the custom server too; keep one copy of each in the process. prosemirror-model
  // too: the server editor's schema comes from the external @blocknote/server-util, and a bundled
  // second copy doesn't take its nodes (synced-body's suggested-edits view).
  serverExternalPackages: ["postgres", "@blocknote/server-util", "prosemirror-model", "jsdom", "yjs", "nodemailer", "@earendil-works/pi-ai", "unpdf", "pdfmake", "web-push", "imapflow", "mailparser"],
  experimental: {
    // The desktop app's and the Docker image's builds start from nothing every time and never read
    // Turbopack's cache again; written to disk as the build ends (over a gigabyte), it kept the
    // macOS runner's `next build` open for more than 20 minutes after the build was done.
    ...((process.env.LEAFDESK_STANDALONE === "1" || process.env.LEAFDESK_IMAGE_BUILD === "1") && {
      turbopackFileSystemCacheForBuild: false,
    }),
    // Dev only: Turbopack's disk cache under .next/dev never shrinks. With a dev server in the main
    // checkout and in each worktree it grew to 6-36 GB per checkout within days and filled the
    // disk. Restarts compile from scratch instead.
    turbopackFileSystemCacheForDev: false,
    // Dev only: with the debug channel React waits for debug data sent over the HMR websocket
    // before it hydrates or applies a navigation. The custom server restarts on every server
    // file change, and the new process doesn't know the old requests, so open tabs froze
    // (visible but dead). Without it the debug data is inlined in the RSC payload.
    reactDebugChannel: false,
  },
  // Dev only: Next prints every server action call with its arguments, and account actions take
  // passwords and two-step codes. Dev logs end up pasted into issues.
  logging: { serverFunctions: false },
  async headers() {
    // Every response, API routes and files included: no other site frames anything of ours (pages
    // also say so in their Content-Security-Policy, see src/proxy.ts; this covers older browsers),
    // and nothing is read as another type than it is served as.
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
  async rewrites() {
    // OAuth / MCP discovery documents must live at the origin root.
    return [{ source: "/.well-known/:path*", destination: "/api/well-known/:path*" }];
  },
});

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default function nextConfig(phase: string) {
  return withNextIntl(config(phase));
}
