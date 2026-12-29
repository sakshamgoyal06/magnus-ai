import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { getKv, setKv } from "./db";
import { snoozeTime } from "./logic";
import type { Item, Season } from "./types";

/**
 * Local notifications: reminders with Done / Snooze 1h / Tonight / Tomorrow, the morning brief,
 * the Sunday sweep and the Pomodoro bell. The evening nudge is in lib/day.ts. All scheduled on the phone, so
 * they fire with no signal.
 */
export const CH = { reminders: "reminders", rhythm: "rhythm", focus: "focus" } as const;
export const CAT_REMINDER = "reminder";
/** "Next time you see…" checks from comebacks. */
export const CAT_COMEBACK = "comeback";
/** The evening nudge to close the day (lib/day.ts schedules it). */
export const CAT_EVENING = "evening";

export async function setupNotifications() {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CH.reminders, {
      name: "Reminders", importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 200, 120, 200], lightColor: "#F3ECE6",
    });
    await Notifications.setNotificationChannelAsync(CH.rhythm, { name: "Morning brief and Close the day", importance: Notifications.AndroidImportance.DEFAULT });
    await Notifications.setNotificationChannelAsync(CH.focus, { name: "Pomodoro", importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 400, 200, 400] });
  }
  await Notifications.setNotificationCategoryAsync(CAT_REMINDER, [
    { identifier: "done", buttonTitle: "Done", options: { opensAppToForeground: false } },
    { identifier: "hour", buttonTitle: "Snooze 1h", options: { opensAppToForeground: false } },
    { identifier: "tonight", buttonTitle: "Tonight", options: { opensAppToForeground: false } },
    { identifier: "tomorrow", buttonTitle: "Tomorrow", options: { opensAppToForeground: false } },
  ]);
  await Notifications.setNotificationCategoryAsync(CAT_EVENING, [
    { identifier: "evening_later", buttonTitle: "In 30 min", options: { opensAppToForeground: false } },
  ]);
  await Notifications.setNotificationCategoryAsync(CAT_COMEBACK, [
    { identifier: "cb_done", buttonTitle: "Done", options: { opensAppToForeground: false } },
    { identifier: "cb_later", buttonTitle: "Tomorrow", options: { opensAppToForeground: false } },
    { identifier: "cb_stop", buttonTitle: "Stop", options: { opensAppToForeground: false } },
  ]);
}

export async function askNotificationPermission(): Promise<boolean> {
  const cur = await Notifications.getPermissionsAsync();
  if (cur.granted) return true;
  const r = await Notifications.requestPermissionsAsync();
  return r.granted;
}

const reminderId = (itemId: string) => `item:${itemId}`;

export async function scheduleReminder(item: Pick<Item, "id" | "title" | "remind_at" | "pillar" | "original_text"> & Pick<Partial<Item>, "url" | "quiet" | "notes">, at?: Date) {
  const when = at ?? (item.remind_at ? new Date(item.remind_at) : null);
  if (!when || when.getTime() < Date.now() + 5_000) return;
  await Notifications.cancelScheduledNotificationAsync(reminderId(item.id)).catch(() => {});
  if (item.quiet) return;
  await Notifications.scheduleNotificationAsync({
    identifier: reminderId(item.id),
    content: {
      title: item.title,
      // A goal's daily step says what it's for, and the small one that counts on a bad day.
      body: item.url?.startsWith("lifeos://path/") && item.notes ? item.notes
        : item.original_text && item.original_text !== item.title ? item.original_text : "Reminder",
      data: { itemId: item.id, title: item.title, at: when.toISOString(), url: item.url?.startsWith("lifeos://") ? item.url : `lifeos://item/${item.id}` },
      categoryIdentifier: CAT_REMINDER,
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: when, channelId: CH.reminders },
  });
}

export async function cancelReminder(itemId: string) {
  await Notifications.cancelScheduledNotificationAsync(reminderId(itemId)).catch(() => {});
}

/** Make the phone's scheduled reminders match the server: add missing ones, move ones whose time changed, drop ones for closed or quiet items. */
export async function reconcileReminders(items: Item[]) {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const have = new Map(scheduled.filter((n) => n.identifier.startsWith("item:"))
    .map((n) => [n.identifier, { at: (n.content.data as Record<string, unknown> | undefined)?.at, title: n.content.title }]));
  const want = new Set<string>();
  for (const i of items) {
    if (i.deleted_at || !["active", "doing"].includes(i.status) || !i.remind_at || i.quiet) continue;
    if (new Date(i.remind_at).getTime() < Date.now()) continue;
    want.add(reminderId(i.id));
    const { at, title } = have.get(reminderId(i.id)) ?? {};
    // Same moment, however it's written. (A snooze is saved to the server too, so both agree.)
    // A new title counts too: a goal's daily step is renamed as it moves on.
    if (typeof at !== "string" || Date.parse(at) !== Date.parse(i.remind_at) || title !== i.title) await scheduleReminder(i);
  }
  for (const id of have.keys()) if (!want.has(id)) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
}

export async function snoozeReminder(itemId: string, title: string, choice: "hour" | "tonight" | "tomorrow", briefTime?: string) {
  const at = snoozeTime(choice, new Date(), briefTime);
  await scheduleReminder({ id: itemId, title, remind_at: at.toISOString(), pillar: null, original_text: null }, at);
  return at;
}

/** Morning brief (from the season's day times) and the Sunday sweep. Close the day has its own nudge (lib/day.ts). */
export async function scheduleRhythm(season: Pick<Season, "day"> | null) {
  const day = season?.day ?? { brief: "07:30", shutdown: "21:30", wake: "06:30", workStart: "10:00", workEnd: "19:00" };
  for (const id of ["rhythm:brief", "rhythm:shutdown", "rhythm:review", "rhythm:sweep"]) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
  const [bh, bm] = day.brief.split(":").map(Number);
  // The server plans the brief once the phone has synced pings (real lines, capped); this is the fallback.
  if (!getKv<boolean>("pings.serverBrief")) await Notifications.scheduleNotificationAsync({
    identifier: "rhythm:brief",
    content: { title: "Your day is ready", body: "One tap to see focus, calendar and reminders.", data: { url: "lifeos://today?brief=1" } },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: bh ?? 7, minute: bm ?? 30, channelId: CH.rhythm },
  });
  await scheduleSweep();
  setKv("sweep.off", false);
}

/** Sundays at 6 pm: the five-minute sweep (weekday 1 is Sunday). */
const scheduleSweep = () => Notifications.scheduleNotificationAsync({
  identifier: "rhythm:sweep",
  content: { title: "Sunday sweep, 5 minutes", body: "Clear what's open and empty your head for the week.", data: { url: "lifeos://sweep" } },
  trigger: { type: Notifications.SchedulableTriggerInputTypes.WEEKLY, weekday: 1, hour: 18, minute: 0, channelId: CH.rhythm },
});

/** Take the sweep off while a mode covers the coming Sunday, and put back only what this took off. */
export async function syncSweep(on: boolean) {
  const off = getKv<boolean>("sweep.off") === true;
  if (on === !off) return;
  if (on) await scheduleSweep();
  else {
    const all = await Notifications.getAllScheduledNotificationsAsync();
    if (!all.some((n) => n.identifier === "rhythm:sweep")) return;
    await Notifications.cancelScheduledNotificationAsync("rhythm:sweep");
  }
  setKv("sweep.off", !on);
}

export async function scheduleFocusBell(endsAt: Date, kind: "focus" | "short_break" | "long_break", title: string | null) {
  await Notifications.cancelScheduledNotificationAsync("focus:bell").catch(() => {});
  await Notifications.scheduleNotificationAsync({
    identifier: "focus:bell",
    content: {
      title: kind === "focus" ? "Round done. Take 5." : "Break's over",
      body: kind === "focus" ? (title ? `Nice work on ${title}.` : "Nice work.") : "Ready for the next round?",
      data: { url: "lifeos://focus" },
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: endsAt, channelId: CH.focus },
  });
}
export async function cancelFocusBell() {
  await Notifications.cancelScheduledNotificationAsync("focus:bell").catch(() => {});
}

/** `id` names what it's about: showing the same one again replaces it instead of adding a second. */
export async function notifyNow(title: string, body: string, url?: string, id?: string) {
  await Notifications.scheduleNotificationAsync({ ...(id ? { identifier: id } : {}), content: { title, body, data: url ? { url } : {} }, trigger: null });
}

/** Phones set up before the Sunday sweep (old Sunday review, or no sweep yet): reschedule once. */
export async function upgradeRhythm(season: Pick<Season, "day"> | null) {
  const all = await Notifications.getAllScheduledNotificationsAsync();
  const has = (id: string) => all.some((n) => n.identifier === id);
  if (has("rhythm:review") || (has("rhythm:shutdown") && !has("rhythm:sweep"))) await scheduleRhythm(season);
}
