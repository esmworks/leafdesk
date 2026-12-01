/**
 * A look at a row from the keyboard (components/database/row-peek.tsx): Space on a focused row or
 * cell opens its card. Held, the card goes when Space is let go; tapped, it stays until Space is
 * pressed again (or Escape, a click, focus leaving the rows), following focus from row to row.
 */

/** Space held at least this long counts as held: letting go closes the card. */
export const PEEK_HOLD_MS = 300;

export type Peek = { rowId: string; since: number; stays: boolean } | null;

/** Space went down (not a repeat) on `rowId`. */
export function spaceDown(peek: Peek, rowId: string, at: number): Peek {
  if (peek?.stays) return null;
  return { rowId, since: at, stays: false };
}

/** Space came up. */
export function spaceUp(peek: Peek, at: number): Peek {
  if (!peek || peek.stays) return peek;
  return at - peek.since >= PEEK_HOLD_MS ? null : { ...peek, stays: true };
}

/** Focus moved to another row (`rowId`), or away from the rows (null). */
export function focusMoved(peek: Peek, rowId: string | null): Peek {
  if (!peek) return null;
  if (rowId === null) return null;
  return rowId === peek.rowId ? peek : { ...peek, rowId };
}
