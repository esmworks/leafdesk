"use client";

import { deviceStore } from "@/components/offline/device-store";
import type { CalendarItem } from "@/lib/calendar-items";
import { entriesPastLimits, roughBytes, type DeviceCopyEntry } from "@/lib/device-copies";
import { calendarStoreName } from "@/lib/offline";

/**
 * The calendar's days as last read, on this device, in the person's own database
 * (components/offline/device-store.ts): each range a calendar showed (a week, the sidebar's days),
 * shown at once the next time while the server is asked again. Every function fails quietly.
 */

/** Ranges kept, the newest-used; each goes after DEVICE_COPY_MAX_AGE_MS unused. */
const CALENDAR_LOCAL_RANGES = 60;

const store = deviceStore<DeviceCopyEntry>(calendarStoreName);
const keyOf = (workspaceId: string, from: string, to: string) => `range:${workspaceId}|${from}|${to}`;

export const storedCalendar = (userId: string, workspaceId: string, from: string, to: string) => store.read<CalendarItem[]>(userId, keyOf(workspaceId, from, to));

export async function storeCalendar(userId: string, workspaceId: string, from: string, to: string, items: CalendarItem[]) {
  if (await store.write(userId, items, { key: keyOf(workspaceId, from, to), workspaceId, usedAt: Date.now(), bytes: roughBytes(items) })) {
    store.trimSoon(userId, (entries) => entriesPastLimits(entries, Date.now(), { maxCount: CALENDAR_LOCAL_RANGES }));
  }
}
