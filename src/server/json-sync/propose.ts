import { checkProposal, guessProposal, type JsonField, type JsonProposal } from "@/lib/json-sync";
import { aiEnabledFor, complete, isAiError } from "@/server/ai";
import { frameData } from "@/server/ai/frame";

/**
 * Which of a feed's fields to keep and what to call them, proposed by the fast model from the
 * fields and a few of their values (framed as data from outside: a feed's values are anyone's
 * words), checked against the fields found (lib/json-sync checkProposal). Without AI, or when the
 * model's answer doesn't hold, the plain guess from the fields' names stands.
 */

const SYSTEM = [
  "You set up a database that is kept in step with a JSON feed. You get the fields of the feed's records, each with its kind and a few values.",
  "Pick the field that identifies each record (its values are all different and don't change: an id), the field that names it, and the fields worth keeping as columns (leave out internal ones: hashes, raw ids of other things, long blobs).",
  "Name each kept field as a short column name a person would read, in the language given.",
  'Reply with JSON only: {"keyField": "<path>", "titleField": "<path>", "fields": [{"field": "<path>", "name": "<column name>", "kind": "text|number|checkbox|date|url"}]}.',
].join(" ");

export async function proposeMapping(
  userId: string,
  workspaceId: string,
  path: string,
  records: Record<string, unknown>[],
  fields: JsonField[],
  language: string,
): Promise<{ proposal: JsonProposal | null; by: "model" | "guess" | null }> {
  const guess = guessProposal(path, records, fields);
  if (!fields.length || !(await aiEnabledFor(workspaceId))) return { proposal: guess, by: guess ? "guess" : null };
  const listed = fields.map((f) => `- ${f.path} (${f.kind}): ${f.samples.map((s) => JSON.stringify(s)).join(", ")}`).join("\n");
  try {
    const answer = await complete({
      feature: "sync.map",
      userId,
      workspaceId,
      system: SYSTEM,
      messages: [{ role: "user", content: `Language for the column names: ${language}\n\n${frameData("The feed's fields, from its records:", listed, 12_000)}` }],
    });
    const start = answer.text.indexOf("{");
    const end = answer.text.lastIndexOf("}");
    const parsed = start >= 0 && end > start ? JSON.parse(answer.text.slice(start, end + 1)) : null;
    const proposal = checkProposal(parsed, fields, path);
    if (proposal) return { proposal, by: "model" };
  } catch (error) {
    // A model that failed or answered nonsense leaves the guess.
    if (!(error instanceof SyntaxError) && !isAiError(error)) throw error;
  }
  return { proposal: guess, by: guess ? "guess" : null };
}
