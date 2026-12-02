/**
 * Agents named in a row's person property (assigning the row to them, as to a teammate) start
 * working on it: server/agents/assignments.ts. This is the pure part: who a write newly named, the
 * limits, and the task the run is given (for the model, so in English).
 */

/** Runs one agent may have waiting or under way from assignments at once; more assignments wait for none. */
export const MAX_ASSIGNED_RUNS = 20;
/** Runs one write may start (a paste of many rows naming an agent starts the first ones). */
export const MAX_ASSIGNED_STARTS = 20;

type Change = { rowId: string; before: Record<string, unknown>; after: Record<string, unknown> };

const ids = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/**
 * The people (user ids) each change's person properties name now and didn't before, once per row
 * and person, with the first property that names them. Names kept or removed start nothing.
 */
export function newlyNamed(changes: Change[], personPropertyIds: string[]): { rowId: string; userId: string; propertyId: string }[] {
  const out: { rowId: string; userId: string; propertyId: string }[] = [];
  const seen = new Set<string>();
  for (const { rowId, before, after } of changes) {
    for (const propertyId of personPropertyIds) {
      const had = new Set(ids(before[propertyId]));
      for (const userId of ids(after[propertyId])) {
        const key = `${rowId}\u0000${userId}`;
        if (had.has(userId) || seen.has(key)) continue;
        seen.add(key);
        out.push({ rowId, userId, propertyId });
      }
    }
  }
  return out;
}

/** The task of an assigned run; the row itself is read into the run (agents/run.ts). */
export function assignedTask(propertyName: string): string {
  const name = propertyName.replace(/["\n\r]/g, " ").trim() || "person";
  return [
    `You were assigned the row below: its "${name}" property names you.`,
    "Do the work it asks for, as a teammate it was assigned to would.",
    "If the row has a status, move it along as you start and when you are done.",
    "End with a comment on the row saying what you did, and what you need from a person if you couldn't finish.",
  ].join(" ");
}
