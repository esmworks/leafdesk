/**
 * Takes down this device's notifications of inbox items dealt with here (read or archived), by their
 * ids, which are the notifications' tags (public/sw.js). Items read on another device go as the next
 * push message comes, which names them (`gone`). Never throws; a browser without notifications does nothing.
 */
export async function takeDownNotifications(ids: string[]): Promise<void> {
  if (!ids.length || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) return;
    const wanted = new Set(ids);
    for (const shown of await registration.getNotifications()) if (shown.tag && wanted.has(shown.tag)) shown.close();
  } catch {}
}
