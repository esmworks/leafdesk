import { auth } from "@/lib/auth";
import { isCrossSite } from "@/server/cross-site";
import { noticeLater } from "@/server/work-block-notices";

/**
 * Puts off the start notice of one of the signed-in user's planned blocks ten minutes: `POST
 * /api/work-blocks/<id>/later` with `X-Leafdesk-Later: 1`, sent by the service worker when the
 * Later button of a block's push notification is pressed (public/sw.js). The custom header is the
 * CSRF protection, as for the notifications' snooze; a foreign Origin is refused too.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
  if (!session) return new Response(null, { status: 401 });
  if (isCrossSite(request, "x-leafdesk-later")) return new Response(null, { status: 403 });
  const { id } = await params;
  const done = id.length <= 64 && (await noticeLater(session.user.id, id));
  return new Response(null, { status: done ? 204 : 404, headers: { "Cache-Control": "no-store" } });
}
