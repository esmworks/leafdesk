"use client";

import { deviceStore } from "@/components/offline/device-store";
import { entriesPastLimits, roughBytes, type DeviceCopyEntry } from "@/lib/device-copies";
import { MESSAGES_LOCAL_WORKSPACES, messagesLocalKey, type MessagesCopy } from "@/lib/messages-local";
export { fromMessagesCopy, messagesCopy } from "@/lib/messages-local";
import { messagesStoreName } from "@/lib/offline";

/**
 * Team messages as last seen, on this device (lib/messages-local.ts says what), in the person's own
 * database (components/offline/device-store.ts). Every function fails quietly. store.ts imports
 * this module lazily, with the copy's pure part, so it stays out of every page's first load.
 */

const store = deviceStore<DeviceCopyEntry>(messagesStoreName);

export const storedMessages = (userId: string, workspaceId: string) => store.read<MessagesCopy>(userId, messagesLocalKey(workspaceId));

export async function storeMessages(userId: string, workspaceId: string, copy: MessagesCopy) {
  const key = messagesLocalKey(workspaceId);
  if (await store.write(userId, copy, { key, workspaceId, usedAt: Date.now(), bytes: roughBytes(copy) })) {
    store.trimSoon(userId, (entries) => entriesPastLimits(entries, Date.now(), { maxCount: MESSAGES_LOCAL_WORKSPACES }));
  }
}

/** The workspace's copy goes (the person may no longer read its messages here). */
export const forgetMessages = (userId: string, workspaceId: string) => store.drop(userId, (entries) => entries.filter((e) => e.key === messagesLocalKey(workspaceId)).map((e) => e.key));
