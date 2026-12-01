import type { PropertyType } from "@/db/schema/app";

/**
 * A database kept in step with a JSON feed (`source` "json"; server/json-sync): any address that
 * answers a list of records as JSON (an internal tool's API, a vendor's export, a status page).
 * Where the list sits (`path`), which field finds each record again (`keyField`) and which names it
 * (`titleField`) are the query; each other field read becomes a property of a kind. The fields are
 * found in the records themselves and a model proposes which to keep (server/json-sync/propose.ts),
 * so a feed nobody wrote a connector for is set up in a minute. Pure: the import dialog shows the
 * same fields the server reads.
 */

export type JsonQuery = {
  /** Dots and list positions to the list of records in the answer ("data.items"); "" for the answer itself. */
  path: string;
  keyField: string;
  titleField: string;
};

export const JSON_KINDS = ["text", "number", "checkbox", "date", "url"] as const;
export type JsonKind = (typeof JSON_KINDS)[number];

/** The type a field's property has, by its kind. */
export const JSON_KIND_TYPES: Record<JsonKind, PropertyType> = { text: "text", number: "number", checkbox: "checkbox", date: "date", url: "url" };

export type JsonMapping = {
  /** The text property holding each record's key. */
  key: string;
  fields: { field: string; property: string; kind: JsonKind }[];
};

/** A field found in the records, the kind its values read as, and a few of them. */
export type JsonField = { path: string; kind: JsonKind; samples: string[] };

/** What setting a feed up proposes (and the person changes before it is made). */
export type JsonProposal = {
  path: string;
  keyField: string;
  titleField: string;
  /** The fields to keep, each with the property name it gets. */
  fields: { field: string; name: string; kind: JsonKind }[];
};

/** Records a run reads at most; a feed with more keeps the first ones. */
export const MAX_JSON_RECORDS = 5_000;
/** Fields a sync writes at most, besides its key and title. */
export const MAX_JSON_FIELDS = 30;
/** The biggest answer read, in bytes. */
export const MAX_JSON_BYTES = 10_000_000;
/** How deep fields of nested objects are read ("owner.name" is two). */
const MAX_DEPTH = 3;
/** The longest text value kept. */
const MAX_TEXT = 2_000;
/** Records looked at to find the fields. */
const SAMPLED = 200;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The parts of a path: names and list positions ("data.items.0" → data, items, 0). */
function steps(path: string): string[] {
  return path
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The value at a path, or undefined. */
export function valueAt(value: unknown, path: string): unknown {
  let at = value;
  for (const step of steps(path)) {
    if (Array.isArray(at) && /^\d+$/.test(step)) at = at[Number(step)];
    else if (isRecord(at)) at = at[step];
    else return undefined;
  }
  return at;
}

/** The records at `path`: a list of objects (other items are left out), or null when none is there. */
export function recordsAt(body: unknown, path: string): Record<string, unknown>[] | null {
  const list = valueAt(body, path);
  if (!Array.isArray(list)) return null;
  return list.filter(isRecord).slice(0, MAX_JSON_RECORDS);
}

/**
 * Where the records are when the person didn't say: the answer itself when it is a list, else the
 * first list of objects among its fields, one level down at most ("data", "results", "items").
 */
export function findRecordsPath(body: unknown): string | null {
  if (Array.isArray(body)) return "";
  if (!isRecord(body)) return null;
  for (const [key, value] of Object.entries(body)) if (Array.isArray(value) && value.some(isRecord)) return key;
  for (const [key, value] of Object.entries(body)) {
    if (!isRecord(value)) continue;
    for (const [inner, list] of Object.entries(value)) if (Array.isArray(list) && list.some(isRecord)) return `${key}.${inner}`;
  }
  return null;
}

const DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const URL_START = /^https?:\/\/\S+$/i;

/** The kind one value reads as; null for nothing to read (empty, an object). */
function kindOf(value: unknown): JsonKind | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? "number" : null;
  if (typeof value === "boolean") return "checkbox";
  if (typeof value === "string") return DATE.test(value.trim()) ? "date" : URL_START.test(value.trim()) ? "url" : "text";
  if (Array.isArray(value)) return value.every((v) => typeof v !== "object" || v === null) ? "text" : null;
  return null;
}

/** A value as the text a sample or a text property shows. */
function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => String(v ?? "")).filter(Boolean).join(", ");
  return String(value ?? "");
}

/**
 * The fields of the records, by path ("id", "owner.name"), each with the kind most of its values
 * read as (text when they disagree, beyond numbers among text) and up to three samples, in the
 * order they first appear.
 */
export function describeRecords(records: Record<string, unknown>[]): JsonField[] {
  const seen = new Map<string, { kinds: Map<JsonKind, number>; samples: string[] }>();
  const visit = (value: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [key, inner] of Object.entries(value)) {
      if (key.includes(".")) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      if (isRecord(inner)) {
        if (depth < MAX_DEPTH) visit(inner, path, depth + 1);
        continue;
      }
      const kind = kindOf(inner);
      const entry = seen.get(path) ?? { kinds: new Map<JsonKind, number>(), samples: [] as string[] };
      seen.set(path, entry);
      if (!kind) continue;
      entry.kinds.set(kind, (entry.kinds.get(kind) ?? 0) + 1);
      const sample = textOf(inner).slice(0, 80);
      if (entry.samples.length < 3 && sample && !entry.samples.includes(sample)) entry.samples.push(sample);
    }
  };
  for (const record of records.slice(0, SAMPLED)) visit(record, "", 1);
  return [...seen.entries()]
    .filter(([, e]) => e.kinds.size > 0)
    .map(([path, e]) => {
      const kinds = [...e.kinds.keys()];
      const kind: JsonKind = kinds.length === 1 ? kinds[0] : "text";
      return { path, kind, samples: e.samples };
    });
}

/** A record's key as text ("" when it has none to find it by). */
export function keyOf(record: Record<string, unknown>, keyField: string): string {
  const value = valueAt(record, keyField);
  return typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, 500) : "";
}

/** A record's values for the mapping's properties, as normalizeRowProperties takes them (null clears one). */
export function jsonValues(record: Record<string, unknown>, mapping: JsonMapping): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { field, property, kind } of mapping.fields) {
    const value = valueAt(record, field);
    if (value === null || value === undefined || value === "") {
      out[property] = null;
      continue;
    }
    if (kind === "number") out[property] = typeof value === "number" && Number.isFinite(value) ? value : Number.isFinite(Number(value)) ? Number(value) : null;
    else if (kind === "checkbox") out[property] = value === true || value === "true" || value === 1;
    else if (kind === "date") out[property] = typeof value === "string" && DATE.test(value.trim()) ? value.trim() : null;
    else if (kind === "url") out[property] = typeof value === "string" && URL_START.test(value.trim()) ? value.trim() : null;
    else out[property] = textOf(value).slice(0, MAX_TEXT) || null;
  }
  return out;
}

/** A field's path as a property name: its last part, words split ("created_at" → "Created at"). */
export function fieldName(path: string): string {
  const last = steps(path).at(-1) ?? path;
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 100) || path;
}

/** The fields' paths that identify a record, by how often feeds name them so. */
const KEY_NAMES = ["id", "uuid", "key", "slug", "code", "number"];
const TITLE_NAMES = ["title", "name", "subject", "summary", "label", "full_name", "fullname", "display_name", "displayname"];

/**
 * A proposal made without a model: the key a field named like an id whose values are all different,
 * the title a field named like a name, and every other field (up to MAX_JSON_FIELDS).
 */
export function guessProposal(path: string, records: Record<string, unknown>[], fields: JsonField[]): JsonProposal | null {
  const unique = (field: string) => {
    const keys = records.map((r) => keyOf(r, field));
    return keys.every(Boolean) && new Set(keys).size === keys.length;
  };
  const byName = (names: string[]) => names.map((n) => fields.find((f) => f.path.toLowerCase() === n)).find(Boolean);
  const key = [byName(KEY_NAMES), ...fields].find((f) => f && (f.kind === "text" || f.kind === "number" || f.kind === "url") && unique(f.path));
  if (!key) return null;
  const title = byName(TITLE_NAMES) ?? fields.find((f) => f.kind === "text" && f.path !== key.path) ?? key;
  return {
    path,
    keyField: key.path,
    titleField: title.path,
    fields: fields
      .filter((f) => f.path !== key.path && f.path !== title.path)
      .slice(0, MAX_JSON_FIELDS)
      .map((f) => ({ field: f.path, name: fieldName(f.path), kind: f.kind })),
  };
}

/**
 * A proposal as the person (or a model) sent it, checked against the fields found: unknown fields
 * and kinds are dropped, names trimmed and made unique, beside the key's property (named
 * `fieldName(keyField)`) too; null without a key and title among them.
 */
export function checkProposal(value: unknown, fields: JsonField[], path: string): JsonProposal | null {
  if (!isRecord(value)) return null;
  const known = new Map(fields.map((f) => [f.path, f]));
  const keyField = typeof value.keyField === "string" ? value.keyField : "";
  const titleField = typeof value.titleField === "string" ? value.titleField : "";
  if (!known.has(keyField) || !known.has(titleField)) return null;
  const taken = new Set<string>([fieldName(keyField).toLowerCase()]);
  const list = Array.isArray(value.fields) ? value.fields : [];
  const out: JsonProposal["fields"] = [];
  for (const item of list) {
    if (!isRecord(item) || typeof item.field !== "string") continue;
    const found = known.get(item.field);
    if (!found || item.field === keyField || item.field === titleField || out.some((o) => o.field === item.field)) continue;
    const kind = (JSON_KINDS as readonly unknown[]).includes(item.kind) ? (item.kind as JsonKind) : found.kind;
    let name = (typeof item.name === "string" && item.name.trim() ? item.name.trim() : fieldName(item.field)).slice(0, 100);
    while (taken.has(name.toLowerCase())) name = `${name} (2)`;
    taken.add(name.toLowerCase());
    out.push({ field: item.field, name, kind });
    if (out.length >= MAX_JSON_FIELDS) break;
  }
  return { path, keyField, titleField, fields: out };
}

/** A feed's address checked: http(s), no credentials in it. Null when it can't be one. */
export function feedUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** What a sync's dialog on the database shows (never its header's value). */
export type JsonSyncView = {
  siteUrl: string;
  query: JsonQuery;
  /** The name of the header it sends, if any; empty for people who can't manage the sync. */
  header: string;
  intervalMinutes: number;
  enabled: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastCount: number | null;
  lastError: string | null;
  canManage: boolean;
};

/** What reading a feed found, for the import dialog to show and change before setting it up. */
export type JsonPreview = { count: number; fields: JsonField[]; proposal: JsonProposal | null; proposedBy: "model" | "guess" | null };
