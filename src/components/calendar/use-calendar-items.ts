"use client";

import { useCallback, useEffect, useState } from "react";
import { useOffline } from "@/components/offline/offline-context";
import { read } from "@/components/read";
import type { CalendarItem } from "@/lib/calendar-items";

/** The device copy's code, loaded when first used (the sidebar's days are in every page's first load). */
const copyCode = () => import("./calendar-local");

/** How often the items are read again while the window is shown. */
const CALENDAR_MS = 60_000;

/**
 * The person's calendar items from `from` to `to` (YYYY-MM-DD, both included; server/calendar.ts),
 * read again every minute, as the window comes back, as `again` changes (the page shown) and on
 * `reload`. Null until the first read; the last items stay while a new range is read. A range read
 * before shows at once from the device (calendar-local.ts), offline too, until the server answers.
 */
export function useCalendarItems(workspaceId: string, from: string, to: string, { offline = false, again }: { offline?: boolean; again?: unknown } = {}) {
  const userId = useOffline()?.userId ?? null;
  const [items, setItems] = useState<{ key: string; items: CalendarItem[] } | null>(null);
  const key = `${from}/${to}`;
  const load = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    read("calendarItems", workspaceId, from, to)
      .then((result) => {
        if (!result) return;
        setItems({ key: `${from}/${to}`, items: result });
        if (userId) void copyCode().then(({ storeCalendar }) => storeCalendar(userId, workspaceId, from, to, result)).catch(() => {});
      })
      .catch(() => {});
  }, [workspaceId, from, to, userId]);
  useEffect(() => {
    if (!userId) return;
    let live = true;
    void copyCode()
      .then(({ storedCalendar }) => storedCalendar(userId, workspaceId, from, to))
      .then((stored) => {
        // Only until the server's answer for the range came.
        if (live && stored) setItems((now) => (now?.key === `${from}/${to}` ? now : { key: `${from}/${to}`, items: stored }));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [userId, workspaceId, from, to]);
  useEffect(() => {
    if (offline) return;
    load();
    const timer = setInterval(load, CALENDAR_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [offline, load, again]);
  return { items: items?.items ?? null, current: items?.key === key, reload: load };
}
