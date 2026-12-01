import { MAX_AUTOFILL_PROMPT, type AiAutofillConfig } from "./ai";

/**
 * An AI check: a select property whose value AI works out from the row against rules written in
 * words ("a product memo names the problem, the users and how success is measured"), with one
 * option for rows that meet them and one for rows that don't. It is AI autofill (server/
 * ai-properties.ts) set up for it: the row's values and its page go along, and it follows the row,
 * so a row checks again as it changes. A view filtered on the failing option lists what needs work.
 */

/** What the prompt adds around the rules, so the rules may take the rest of MAX_AUTOFILL_PROMPT. */
const FRAME = (rules: string, pass: string, fail: string) =>
  `Check this row against the rules below, reading its values and its page's content.\n\nRules:\n${rules}\n\nAnswer "${pass}" when the row meets every rule; otherwise answer "${fail}".`;

/** The longest rules an AI check takes (its labels are short). */
export const MAX_AI_CHECK_RULES = MAX_AUTOFILL_PROMPT - 300;
/** The longest option name a check takes. */
export const MAX_AI_CHECK_LABEL = 40;

/**
 * The property and autofill settings of an AI check, or why it can't be made. Braces in the rules
 * are kept as text: `{Name}` would read a property's value into them, which the rules don't mean.
 */
export function aiCheckSetup(
  name: string,
  rules: string,
  labels: { pass: string; fail: string },
): { ok: true; name: string; pass: string; fail: string; config: AiAutofillConfig } | { ok: false; code: "promptRequired" | "promptTooLong" | "noOptions" } {
  const text = rules.trim().replace(/[{}]/g, (c) => (c === "{" ? "(" : ")"));
  const pass = labels.pass.trim().slice(0, MAX_AI_CHECK_LABEL);
  const fail = labels.fail.trim().slice(0, MAX_AI_CHECK_LABEL);
  if (!text) return { ok: false, code: "promptRequired" };
  if (text.length > MAX_AI_CHECK_RULES) return { ok: false, code: "promptTooLong" };
  if (!pass || !fail || pass.toLowerCase() === fail.toLowerCase() || /["{}]/.test(pass + fail)) return { ok: false, code: "noOptions" };
  return {
    ok: true,
    name: name.trim() || pass,
    pass,
    fail,
    config: { mode: "custom", prompt: FRAME(text, pass, fail), includeBody: true, auto: true },
  };
}
