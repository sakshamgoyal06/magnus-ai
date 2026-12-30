import { File } from "expo-file-system";
import * as Notifications from "expo-notifications";
import { api, ApiError, isLimited, isOffline, request } from "./api";
import { emit } from "./bus";
import { enqueue, getKv, setKv } from "./db";
import { closingDay, DEFAULT_NUDGE, isHoliday, modeOn, nudgeText, nudgeTimes, type DayDigest, type EveningNudge, type ModeSpan } from "./evening";
import { journal, keepUnsent, refreshCounted, refreshJournal, type Recall } from "./journal";
import { addDayPhotos, addMoment } from "./moments";
import { CAT_EVENING, CH, syncSweep } from "./notify";
import type { SpendCategory } from "./spends";
import { capture, newId } from "./sync";
import type { Pillar } from "./theme";
import type { Item } from "./types";
import type { Counted } from "./weekBook";

/** Close the day: what the server knows about today, saving how it was, and the evening nudge. */
export interface DayFacts {
  day: string;
  done: { id: string; title: string; pillar: Pillar | null }[];
  focus: { minutes: number; rounds: number };
  events: string[];
  health: {
    score: number | null; onTrack: boolean; steps: number | null; stepsTarget: number | null; sleepMinutes: number | null;
    calories: number | null; proteinG: number | null; trained: string[]; missed: string[];
    flag?: "unlogged" | "partial" | "paused" | null; asOf: string | null;
  } | null;
  money: {
    spent: number; count: number; top: { id: string; merchant: string | null; amount: number; category: SpendCategory }[];
    usualDay: number | null; needsLook: number;
  } | null;
  moments: string[];
  entries: { id: string; kind: string; summary: string | null; mood: number | null }[];
  tomorrow: { title: string; at: string | null }[];
}
export interface Closing {
  day: string; closedAt: string; mood: number | null; energy: number | null; review: string; by: "magnus" | "code";
  entryId: string | null; clientId: string; digest: DayDigest; recall?: Recall | null; counted?: Counted[];
}
export interface DayReview { facts: DayFacts; ask: string; closed: Closing | null; /** Still open on that day, which after midnight is not today. */ open?: Item[] }

export const dayApi = {
  review: (day: string) => request<DayReview>(`/v1/day/review?day=${day}`),
  closings: () => request<{ closings: Closing[] }>("/v1/day/closings"),
  nudge: () => request<EveningNudge>("/v1/day/nudge"),
  setNudge: (n: EveningNudge) => request<EveningNudge>("/v1/day/nudge", { method: "PUT", json: n }),
};

/**
 * Today's journal so far, kept on the phone so leaving halfway loses nothing. The Journal tab and Close the day
 * write into the same one.
 */
export interface CloseDraft {
  day: string; clientId: string; mood: number | null; energy: number | null;
  /** How today was: becomes the day's journal entry. */
  text: string; spoken: boolean;
  /** Whatever else is in your head: goes to Magnus to file, like anything said in Chat. */
  dump: string; dumpSpoken: boolean;
  /** Photos that go with how today was. */
  dayPhotos: string[];
  /** A moment of the day: a line, photos or both, and the part of life it belongs to if they say. */
  photos: string[]; caption: string; pillar: Pillar | null;
}
const DRAFT = "day.draft";
export function closeDraft(day: string): CloseDraft {
  const d = getKv<CloseDraft>(DRAFT);
  const empty: CloseDraft = { day, clientId: newId(), mood: null, energy: null, text: "", spoken: false, dump: "", dumpSpoken: false, dayPhotos: [], photos: [], caption: "", pillar: null };
  if (!d) return empty;
  // Android may clear a photo that waited in the draft: leave out any that are gone.
  const kept = { ...empty, ...d, dayPhotos: (d.dayPhotos ?? []).filter(onPhone), photos: (d.photos ?? []).filter(onPhone) };
  // Written on an earlier day and never saved: the words move to today instead of being lost, the mood doesn't.
  return d.day === day ? kept : { ...kept, day, clientId: empty.clientId, mood: null, energy: null };
}
function onPhone(uri: string): boolean {
  try { return new File(uri).exists; } catch { return false; }
}
/** Something written or added but not sent yet. A mood alone doesn't count. */
export const unsent = (d: CloseDraft) => !!(d.text.trim() || d.dump.trim() || d.dayPhotos.length || hasMoment(d));
export const hasMoment = (d: Pick<CloseDraft, "photos" | "caption">) => !!(d.caption.trim() || d.photos.length);
export const NO_MOMENT = { photos: [] as string[], caption: "", pillar: null };
export const saveDraft = (d: CloseDraft | null) => setKv(DRAFT, d);

/** The last day closed on this phone, so its nudge stays quiet and Today says it's done. */
export const closedDay = () => getKv<string>("day.closed");

/**
 * Close the day. Returns Magnus's review, or null when there is no connection (or today's limit is
 * reached): then it waits in the outbox like any message, and the words show in the Journal meanwhile.
 */
export async function closeDay(d: CloseDraft, calendar: string[]): Promise<Closing | null> {
  const text = d.text.trim();
  const json = { clientId: d.clientId, day: d.day, kind: d.spoken ? "voice" : "text", text: text || null, mood: d.mood, energy: d.energy, calendar: calendar.map((c) => c.slice(0, 200)).slice(0, 20) };
  let closing: Closing | null = null;
  try {
    closing = await request<Closing>("/v1/day/close", { method: "POST", json, timeoutMs: 60_000 });
  } catch (e) {
    // The server said no (not a connection problem): the words stay in the draft, and the screen says why.
    if (!isOffline(e) && !isLimited(e)) throw e;
    enqueue(d.clientId, "call", { method: "POST", path: "/v1/day/close", json });
    if (text) keepUnsent({ clientId: d.clientId, words: text, mood: d.mood, kind: d.spoken ? "voice" : "text" });
  }
  saveDraft(null);
  setKv("day.closed", d.day);
  emit("journal", "today", "outbox");
  if (closing?.counted?.length) void refreshCounted();
  if (closing) void refreshJournal().catch(() => {});
  void scheduleEvening().catch(() => {});
  return closing;
}

/**
 * Keep the moment in the draft. It's on the phone and in the outbox at once; waits a few seconds at most for the
 * server, so a review written right after knows about it.
 */
export async function keepMoment(d: Pick<CloseDraft, "photos" | "caption" | "pillar">): Promise<void> {
  if (!hasMoment(d)) return;
  await Promise.race([addMoment({ text: d.caption, pillar: d.pillar, photos: d.photos }).catch(() => {}), new Promise((r) => setTimeout(r, 4_000))]);
}

/** Photos added to the day's words stay with that day. On the phone at once, sent from the outbox. */
export function keepDayPhotos(d: Pick<CloseDraft, "day" | "dayPhotos">): void {
  void addDayPhotos(d.day, new Date(), d.dayPhotos, 10).catch(() => {});
}

/**
 * Save everything in the draft without closing the day: the moment, the entry with its mood, and what was on
 * your mind. All of it is on the phone before anything is sent. Returns the brain dump's id in Chat.
 */
export async function saveJournal(d: CloseDraft): Promise<string | null> {
  saveDraft(null);
  keepDayPhotos(d);
  void keepMoment(d);
  const text = d.text.trim();
  if (text) await journal({ kind: d.spoken ? "voice" : "text", text, mood: d.mood });
  else if (d.mood != null) await journal({ kind: "mood", mood: d.mood });
  return emptyHead(d);
}

/** Hand the brain dump to Magnus, who files all of it without asking anything back. Returns its id in Chat. */
export async function emptyHead(d: Pick<CloseDraft, "dump" | "dumpSpoken">): Promise<string | null> {
  const text = d.dump.trim();
  return text ? capture({ kind: d.dumpSpoken ? "voice" : "text", text, bedtime: true }) : null;
}

// ---------- the evening nudge ----------
export const eveningNudge = (): EveningNudge => getKv<EveningNudge>("evening.nudge") ?? DEFAULT_NUDGE;

/** Modes on now or planned, kept so the nudge follows them with no signal. */
const modes = () => getKv<ModeSpan[]>("evening.modes") ?? [];

/** Ring over the next two weeks of evenings, leaving out a day already closed. Run on open and in the background task. */
export async function scheduleEvening(now = new Date()) {
  const want = new Map(nudgeTimes(now, eveningNudge(), closedDay(), 14, modes()).map((n) => [`evening:${n.day}`, n]));
  const have = await Notifications.getAllScheduledNotificationsAsync();
  for (const n of have) {
    if (n.identifier === "evening:later" && closedDay() !== closingDay(now)) continue;
    // rhythm:shutdown is the old daily one, at the season's day end.
    const old = n.identifier === "rhythm:shutdown" || n.identifier.startsWith("evening:");
    if (!old) continue;
    const keep = want.get(n.identifier);
    if (keep && (n.content.data as Record<string, unknown> | undefined)?.at === keep.at.toISOString() && isHoliday(n.content.body) === (modeOn(modes(), keep.day) === "away")) want.delete(n.identifier);
    else await Notifications.cancelScheduledNotificationAsync(n.identifier).catch(() => {});
  }
  for (const [id, n] of want) await ring(id, n.at);
  // The Sunday sweep is a weekly repeat, so a vacation or sick Sunday takes it off until that has passed.
  const sunday = new Date(now); sunday.setDate(now.getDate() + ((7 - now.getDay()) % 7 || (now.getHours() >= 18 ? 7 : 0)));
  await syncSweep(!["away", "sick", "low_mood"].includes(modeOn(modes(), closingDay(new Date(sunday.setHours(18, 0, 0, 0)))) ?? ""));
}

const ring = (identifier: string, at: Date) => Notifications.scheduleNotificationAsync({
  identifier,
  content: { title: "Close the day", body: nudgeText(at, modeOn(modes(), closingDay(at))), data: { url: "lifeos://close-day", at: at.toISOString() }, categoryIdentifier: CAT_EVENING },
  trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: CH.rhythm },
});

/** "In 30 min" on the nudge. */
export async function handleEveningAction(actionId: string): Promise<boolean> {
  if (actionId !== "evening_later") return false;
  await ring("evening:later", new Date(Date.now() + 30 * 60_000));
  return true;
}

export async function setEveningNudge(n: EveningNudge) {
  setKv("evening.nudge", n);
  setKv("evening.unsaved", true);
  emit("today");
  await scheduleEvening();
  await pushNudge().catch(() => {});
}
async function pushNudge() {
  await dayApi.setNudge(eveningNudge());
  setKv("evening.unsaved", false);
}

/** Bring this phone in step with the server (a new phone, or a day closed on another), then schedule. */
export async function syncEvening() {
  try {
    if (getKv<boolean>("evening.unsaved")) await pushNudge();
    else setKv("evening.nudge", await dayApi.nudge());
    const m = await api.activeMode();
    setKv("evening.modes", [m.mode, m.next ?? null].flatMap((x): ModeSpan[] => (x ? [{ kind: x.kind, from: x.starts_on, to: x.ends_on }] : [])));
    const day = closingDay(new Date());
    if ((await dayApi.review(day)).closed) setKv("day.closed", day);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
  }
  await scheduleEvening();
}
