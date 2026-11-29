// Client-safe: no imports, so menus and cells can ask which properties may be required.

/**
 * Properties whose rows must hold a value (options.required), so incomplete rows can't get in:
 * a value once given can't be emptied by anyone (server/databases.ts normalizeRowProperties), and
 * a row made with its values at once (MCP, the REST API, the AI chat, agents, automations,
 * buttons) must give it (requireFilled). Rows a person adds in the app start empty and show what
 * they still need. Computed types and checkboxes (unticked is a value) can't be required.
 */
export const REQUIRABLE_TYPES = [
  "text",
  "number",
  "select",
  "status",
  "multi_select",
  "date",
  "person",
  "relation",
  "files",
  "url",
  "email",
  "phone",
  "place",
] as const;

export const isRequirable = (type: string) => (REQUIRABLE_TYPES as readonly string[]).includes(type);

/** No value: nothing typed (or only spaces), nothing picked, an empty list. */
export function isMissingValue(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return true;
  if (typeof value === "string") return !value.trim();
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/** The required properties of `properties` that `values` (keyed by id) leave empty. */
export function missingRequired<P extends { id: string; type: string; options?: { required?: boolean } | null }>(properties: P[], values: Record<string, unknown>): P[] {
  return properties.filter((p) => p.options?.required && isRequirable(p.type) && isMissingValue(values[p.id]));
}
