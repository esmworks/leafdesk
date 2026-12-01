import { cookies } from "next/headers";
import { TIME_ZONE_COOKIE } from "@/i18n/config";
import { auth } from "@/lib/auth";
import { DESKTOP_BRIDGE_HEADER } from "@/lib/desktop-bridge";
import { dayNumber, dayString, isTimeZone, timestampDay } from "@/lib/time-zone";
import { todayItems } from "@/lib/today-items";
import { AccessError } from "@/server/access";
import { calendarItems } from "@/server/calendar";
import { isCrossSite } from "@/server/cross-site";
import { lastViewedPage } from "@/server/page-views";
import { listWorkspaces } from "@/server/pages";

export const dynamic = "force-dynamic";

const WORKSPACE_ID = /^[\w-]{1,100}$/;

/**
 * The timed items of the person's Calendar today and tomorrow (lib/today-items.ts), for the
 * desktop app's menu bar item, which reads them with the window's session cookie and its own
 * header (lib/desktop-bridge.ts) while no window may be open. Tomorrow too, so the item can say
 * what comes next late in the evening.
 *
 * `workspace` is the workspace of the app's shown tab; without one, the workspace the person
 * viewed last, else their first. The answer names the workspace read, for the app's link to its Calendar. `tz` is the computer's time zone, which decides what today is;
 * without a valid one, the person's own (the time zone cookie), else UTC.
 */
export async function GET(request: Request) {
  if (isCrossSite(request, DESKTOP_BRIDGE_HEADER)) return new Response(null, { status: 403 });
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
  if (!session) return new Response(null, { status: 401 });
  const userId = session.user.id;

  const params = new URL(request.url).searchParams;
  const asked = params.get("workspace");
  const workspaceId =
    asked && WORKSPACE_ID.test(asked) ? asked : ((await lastViewedPage(userId))?.workspaceId ?? (await listWorkspaces(userId))[0]?.id);
  if (!workspaceId) return Response.json({ workspaceId: null, items: [] }, { headers: { "Cache-Control": "no-store" } });

  const zone = params.get("tz");
  const cookieZone = (await cookies()).get(TIME_ZONE_COOKIE)?.value;
  const timeZone = isTimeZone(zone) ? zone : isTimeZone(cookieZone) ? cookieZone : "UTC";
  const today = timestampDay(new Date(), timeZone)!;
  try {
    const items = await calendarItems(userId, workspaceId, { from: today, to: dayString(dayNumber(today) + 1), timeZone });
    return Response.json({ workspaceId, items: todayItems(items) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // A workspace the person isn't in (any more): the app then asks without one.
    if (error instanceof AccessError) return new Response(null, { status: 404 });
    console.error("[desktop today]", error);
    return new Response(null, { status: 500 });
  }
}
