import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { getConnection, request, setConnection } from "./api";
import { emit } from "./bus";
import { putChat } from "./db";
import { syncPings } from "./comebacks";
import { syncEvening } from "./day";
import { notifyNow } from "./notify";
import { refreshItems } from "./sync";
import { loadConnection } from "./settings";
import { sharedLoads } from "./sharedLoad";

/** Opening the app asks from two places at once (start and "active"): one pull at a time, shared, so nothing notifies twice. */
const pull = sharedLoads();

/**
 * Goal checks: every few days the server has Magnus hold the goals up against what actually
 * happened. The app pulls new ones into Chat as a Magnus message and shows a notification. It checks
 * when the app opens and, with the app closed, in Android's background task (roughly hourly, when
 * the phone allows).
 */
export interface GoalCheck { id: string; run_on: string; text: string; review: { headline: string }; created_at: string }

export const goalChecksApi = {
  list: () => request<{ unseen: GoalCheck[]; latest: GoalCheck | null; everyDays: number }>("/v1/goal-reviews"),
  seen: (id: string) => request<{ ok: boolean }>(`/v1/goal-reviews/${id}/seen`, { method: "POST" }),
  runNow: () => request<{ review: GoalCheck }>("/v1/goal-reviews/run", { method: "POST", timeoutMs: 90_000 }),
};

/** Put a goal check in Chat (once: the row id is fixed per check). */
export function showInChat(c: GoalCheck) {
  putChat({ id: `goal-check:${c.id}`, role: "magnus", kind: "goal_check", reply: c.text, cards: [], state: "sent", createdAt: c.created_at });
}

/** Pull unseen goal checks into Chat, notify, and mark them seen. Quiet on any failure. */
export const pullGoalChecks = (opts: { notify: boolean }) => pull("goal-checks", () => doPullGoalChecks(opts), false);

async function doPullGoalChecks(opts: { notify: boolean }) {
  if (!getConnection()) setConnection(await loadConnection());
  if (!getConnection()) return;
  const { unseen } = await goalChecksApi.list();
  for (const c of unseen) {
    showInChat(c);
    if (opts.notify) await notifyNow("Magnus: goal check", c.review?.headline ?? "How the last few days line up with your goals.", "lifeos://chat", `goal-check:${c.id}`).catch(() => {});
    await goalChecksApi.seen(c.id).catch(() => {});
  }
  if (unseen.length) emit("chat");
}

/**
 * Money alerts from the server (a big or unusual spend just read from Gmail, Gmail needing a reconnect):
 * shown as notifications once, then marked seen. Quiet on any failure.
 */
export const pullMoneyAlerts = () => pull("money-alerts", doPullMoneyAlerts, false);

async function doPullMoneyAlerts() {
  if (!getConnection()) setConnection(await loadConnection());
  if (!getConnection()) return;
  const { alerts } = await request<{ alerts: { id: string; title: string; body: string | null; url: string | null }[] }>("/v1/money/alerts");
  for (const a of alerts) {
    await notifyNow(a.title, a.body ?? "", a.url ?? "lifeos://spends", `money-alert:${a.id}`).catch(() => {});
    await request(`/v1/money/alerts/${a.id}/seen`, { method: "POST" }).catch(() => {});
  }
  if (alerts.length) emit("spends");
}

export const GOAL_CHECK_TASK = "lifeos-goal-checks";

TaskManager.defineTask(GOAL_CHECK_TASK, async () => {
  try {
    await pullGoalChecks({ notify: true });
    await pullMoneyAlerts().catch(() => {});
    // Also keep the day's pings (brief, nudges) and repeating reminders in step with the server.
    await syncPings().catch(() => {});
    await syncEvening().catch(() => {});
    await refreshItems().catch(() => {});
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerGoalCheckTask() {
  if (await TaskManager.isTaskRegisteredAsync(GOAL_CHECK_TASK)) return;
  await BackgroundTask.registerTaskAsync(GOAL_CHECK_TASK, { minimumInterval: 60 });
}
