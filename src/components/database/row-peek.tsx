"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { lazyPart } from "@/components/lazy-part";
import { focusMoved, spaceDown, spaceUp, type Peek } from "@/lib/row-peek";

/**
 * Space on a focused row of a view (a table's selected cell, or a row's opener that takes focus:
 * a list's line, a gallery's card, a calendar's, timeline's or agenda's row, a feed's title; any
 * element carrying `openRowProps`' `data-open-row` that isn't a button) shows the row's card, the one a page mention
 * shows (page-preview-card.tsx: its first values or lines), under the focused element. Held, it
 * goes when Space is let go; tapped, it stays and follows focus from row to row (arrows in a table,
 * Tab in a list) until Space again, Escape, a click or focus leaving the rows (rules in
 * lib/row-peek.ts). Every database view mounts it; one set of listeners serves them all.
 */

const PreviewCard = lazyPart(() => import("@/components/page/page-preview-card").then((m) => m.default));

/** The card, found by its attribute. */
const CARD = "[data-page-preview]";

type Shown = { peek: NonNullable<Peek>; anchor: HTMLElement };

let shown: Shown | null = null;
const listeners = new Set<() => void>();
const owners: symbol[] = [];
let stop: (() => void) | null = null;

function show(next: Shown | null) {
  shown = next;
  for (const listener of listeners) listener();
}

function set(peek: Peek, anchor: HTMLElement | null) {
  show(peek && anchor ? { peek, anchor } : null);
}

/**
 * The row a focused element stands for, when Space there may peek at it: only a table's cell itself
 * or its editor opener (its row carries the mark) or a row's opener itself, never a control inside them, whose own Space
 * (a checkbox, a button, a field) stays its own.
 */
function rowOf(target: EventTarget | null): string | null {
  if (!(target instanceof HTMLElement) || target.isContentEditable) return null;
  // A clicked cell's focus sits on its editor opener (property-cell.tsx), which leaves Space to this in a table.
  if (target.hasAttribute("data-cell") || (target.hasAttribute("data-cell-open") && target.closest("[data-cell]"))) {
    return target.closest<HTMLElement>("[data-open-row]")?.dataset.openRow || null;
  }
  if (target.matches("[data-open-row]:not(button, input, select, textarea)")) return target.dataset.openRow || null;
  return null;
}

function listen(): () => void {
  // Escape is taken before anything else: only the card closes, the selection or panel under it stays.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !shown) return;
    e.preventDefault();
    e.stopPropagation();
    set(null, null);
  };
  // Space after the page's own handlers, which may have used it.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || e.defaultPrevented) return;
    const rowId = rowOf(e.target);
    if (!rowId) return;
    e.preventDefault();
    if (e.repeat) return;
    set(spaceDown(shown?.peek ?? null, rowId, Date.now()), e.target as HTMLElement);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== " " || !shown) return;
    set(spaceUp(shown.peek, Date.now()), shown.anchor);
  };
  const onFocus = (e: FocusEvent) => {
    if (!shown || (e.target instanceof Element && e.target.closest(CARD))) return;
    set(focusMoved(shown.peek, rowOf(e.target)), e.target as HTMLElement);
  };
  const onDown = (e: PointerEvent) => {
    if (shown && !(e.target instanceof Element && e.target.closest(CARD))) set(null, null);
  };
  const onBlur = () => set(null, null);
  document.addEventListener("keydown", onEscape, true);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("keyup", onKeyUp, true);
  document.addEventListener("focusin", onFocus);
  document.addEventListener("pointerdown", onDown, true);
  window.addEventListener("blur", onBlur);
  return () => {
    set(null, null);
    document.removeEventListener("keydown", onEscape, true);
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("keyup", onKeyUp, true);
    document.removeEventListener("focusin", onFocus);
    document.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("blur", onBlur);
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function RowPeeks() {
  const [me] = useState(() => Symbol("row-peek"));
  const current = useSyncExternalStore(
    subscribe,
    () => (owners[0] === me ? shown : null),
    () => null,
  );

  useEffect(() => {
    owners.push(me);
    stop ??= listen();
    show(shown);
    return () => {
      owners.splice(owners.indexOf(me), 1);
      if (!owners.length) {
        stop?.();
        stop = null;
      }
      show(shown);
    };
  }, [me]);

  if (!current) return null;
  return <PreviewCard key={current.peek.rowId} anchor={current.anchor} target={{ kind: "page", id: current.peek.rowId }} />;
}
