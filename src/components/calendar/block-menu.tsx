"use client";

import { ArrowUpRight, CalendarCheck, CalendarPlus, CircleCheck, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { markAssignedDoneAction } from "@/app/actions/assigned";
import { addWorkBlockToCalendarAction, removeWorkBlockAction } from "@/app/actions/work-blocks";
import { read } from "@/components/read";
import { showToast } from "@/components/toast";
import { MenuItem, MenuSeparator, Popover } from "@/components/ui";
import type { CalendarItem } from "@/lib/calendar-items";

/**
 * The menu of time planned for a task (a right click or its ⋯): open the task, mark it done the
 * way My tasks does (a row's status, a to-do ticked) when it can be, add it to each Google Calendar
 * synced both ways the person may write to as an event that moves with it, and remove the block,
 * which leaves the task (and its event) as they are. `onChanged` reads the Calendar again after a change.
 */
export function BlockMenu({
  workspaceId,
  item,
  at,
  onClose,
  onChanged,
}: {
  workspaceId: string;
  item: CalendarItem;
  at: { x: number; y: number } | Element;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations("calendar");
  const router = useRouter();
  const blockId = item.id.slice("block:".length);
  const task = item.task;
  // The calendars it can go to, read as the menu opens (none for a block already in one).
  const [calendars, setCalendars] = useState<{ databaseId: string; calendarName: string }[]>([]);
  useEffect(() => {
    if (item.inCalendar) return;
    let current = true;
    read("bookingCalendars", workspaceId)
      .then((list) => current && list && setCalendars(list))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [workspaceId, item.inCalendar]);

  const addTo = async (calendar: { databaseId: string; calendarName: string }) => {
    onClose();
    const result = await addWorkBlockToCalendarAction(workspaceId, blockId, calendar.databaseId).catch(() => ({ ok: false, error: "failed" }) as const);
    if (!result.ok) {
      showToast({ message: t(`blockErrors.${result.error}`) });
      return;
    }
    showToast({ message: t("blockMenu.added", { calendar: result.data.calendar }) });
    onChanged();
  };

  const markDone = async () => {
    onClose();
    if (!task) return;
    const result = await markAssignedDoneAction(task.ref).catch(() => null);
    if (!result?.ok) {
      showToast({ message: result?.error ?? t("blockErrors.failed") });
      return;
    }
    onChanged();
  };
  const remove = async () => {
    onClose();
    const result = await removeWorkBlockAction(workspaceId, blockId).catch(() => ({ ok: false, error: "failed" }) as const);
    if (!result.ok) {
      showToast({ message: t(`blockErrors.${result.error}`) });
      return;
    }
    if (item.inCalendar) showToast({ message: t("blockMenu.eventStays") });
    onChanged();
  };

  return (
    <Popover at={at} align="end" open onOpenChange={(open) => !open && onClose()} trigger={() => null}>
      {item.href && (
        <MenuItem
          icon={<ArrowUpRight className="h-4 w-4" />}
          onClick={() => {
            onClose();
            router.push(item.href!);
          }}
        >
          {t("blockMenu.openTask")}
        </MenuItem>
      )}
      {task?.markable && (
        <MenuItem icon={<CircleCheck className="h-4 w-4" />} onClick={() => void markDone()}>
          {t("blockMenu.markDone")}
        </MenuItem>
      )}
      {item.inCalendar ? (
        <MenuItem icon={<CalendarCheck className="h-4 w-4" />} disabled>
          {t("blockMenu.inCalendar")}
        </MenuItem>
      ) : (
        calendars.map((calendar) => (
          <MenuItem key={calendar.databaseId} icon={<CalendarPlus className="h-4 w-4" />} onClick={() => void addTo(calendar)}>
            {t("blockMenu.addTo", { calendar: calendar.calendarName })}
          </MenuItem>
        ))
      )}
      <MenuSeparator />
      <MenuItem icon={<Trash2 className="h-4 w-4" />} danger onClick={() => void remove()}>
        {t("blockMenu.remove")}
      </MenuItem>
    </Popover>
  );
}
