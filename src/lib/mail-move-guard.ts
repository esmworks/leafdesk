/**
 * The Mail tab's move keys (e archive, # trash, ! junk) move a thread and open the next one, so a
 * key held down, or pressed twice in a hurry, would move the next thread too without its being
 * seen. A repeat of the key is never taken, nor a move key within MOVE_GUARD_MS of the last move.
 */
export const MOVE_GUARD_MS = 400;

export const MOVE_KEYS: ReadonlySet<string> = new Set(["e", "#", "!"]);

/** Whether a move key pressed at `now` moves anything, the last move having been at `lastMove` (0: none yet). */
export function moveKeyTaken(repeat: boolean, now: number, lastMove: number): boolean {
  return !repeat && now - lastMove >= MOVE_GUARD_MS;
}
