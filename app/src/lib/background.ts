import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { getConnection, setConnection } from "./api";
import { getKv } from "./db";
import { handlePingAction } from "./comebacks";
import { handleEveningAction } from "./day";
import { snoozeReminder } from "./notify";
import { loadConnection } from "./settings";
import { call, flush } from "./sync";

export const NOTIFICATION_TASK = "lifeos-notification-actions";

/** Done / Snooze buttons on a reminder. Runs with the app closed (Android runs this task headless). */
export async function handleReminderAction(actionId: string, data: Record<string, unknown> | undefined) {
  if (await handleEveningAction(actionId)) return;
  if (await handlePingAction(actionId, data)) return;
  const itemId = typeof data?.itemId === "string" ? data.itemId : null;
  const title = typeof data?.title === "string" ? data.title : "Reminder";
  if (!itemId) return;
  if (!getConnection()) setConnection(await loadConnection());
  if (actionId === "done") {
    await call({ method: "POST", path: `/v1/items/${itemId}/status`, json: { action: "done" } });
  } else if (actionId === "hour" || actionId === "tonight" || actionId === "tomorrow") {
    const brief = getKv<{ day?: { brief?: string } }>("season")?.day?.brief;
    const at = await snoozeReminder(itemId, title, actionId, brief);
    await call({ method: "PATCH", path: `/v1/items/${itemId}`, json: { remindAt: at.toISOString() } });
  }
  await flush();
}

TaskManager.defineTask<Notifications.NotificationTaskPayload>(NOTIFICATION_TASK, async ({ data }) => {
  if (data && "actionIdentifier" in data) {
    const r = data as Notifications.NotificationResponse;
    if (r.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
      await handleReminderAction(r.actionIdentifier, r.notification.request.content.data as Record<string, unknown>);
      await Notifications.dismissNotificationAsync(r.notification.request.identifier).catch(() => {});
    }
  }
  return Notifications.BackgroundNotificationTaskResult.NoData;
});

Notifications.registerTaskAsync(NOTIFICATION_TASK).catch(() => {});
