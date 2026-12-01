/**
 * Finding decision card markers (lib/decision-cards.ts) in a message's words, and taking them out
 * for plain text. Its own small module with no imports: plain text of messages is made in the
 * browser's first load, which the card rules stay out of.
 */

/** The ranges of fenced code blocks: markers in them are examples, not cards. */
function fencedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  let open = -1;
  let at = 0;
  while (at <= text.length) {
    const end = text.indexOf("\n", at);
    const line = text.slice(at, end < 0 ? text.length : end);
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      if (open < 0) open = at;
      else {
        ranges.push([open, end < 0 ? text.length : end]);
        open = -1;
      }
    }
    if (end < 0) break;
    at = end + 1;
  }
  if (open >= 0) ranges.push([open, text.length]);
  return ranges;
}

export type Marker = { kind: "ask" | "ship" | "close"; json: string; start: number; end: number };

/** The markers in a body, in order, outside fenced code. */
export function markers(body: string): Marker[] {
  if (!body.includes("<!--")) return [];
  const fenced = fencedRanges(body);
  const out: Marker[] = [];
  let at = 0;
  for (;;) {
    const start = body.indexOf("<!--", at);
    if (start < 0) break;
    const end = body.indexOf("-->", start + 4);
    if (end < 0) break;
    at = end + 3;
    if (fenced.some(([a, b]) => start >= a && start < b)) continue;
    const inner = body.slice(start + 4, end).trim();
    const m = /^leafdesk:(ask|ship|close)\b/.exec(inner);
    if (!m) continue;
    out.push({ kind: m[1] as Marker["kind"], json: inner.slice(m[0].length).trim(), start, end: end + 3 });
  }
  return out;
}

/** A body without its card markers, for plain text (search, notifications, previews). */
export function withoutCardMarkers(body: string): string {
  const found = markers(body);
  if (!found.length) return body;
  let out = "";
  let at = 0;
  for (const m of found) {
    out += body.slice(at, m.start);
    at = m.end;
  }
  return (out + body.slice(at)).replace(/\n{3,}/g, "\n\n").trim();
}

/** Whether a body is only close markers (and space): such a message has nothing to show. */
export function onlyCloses(body: string): boolean {
  const found = markers(body);
  return found.length > 0 && found.every((m) => m.kind === "close") && !withoutCardMarkers(body).trim();
}

