// Pure helpers with no React Native imports, so they run under `node --test`.

/** Offline queue: retry soon, then back off to at most 5 minutes while the app is open. */
export function backoffMs(attempts: number): number {
  const steps = [3_000, 10_000, 30_000, 60_000, 120_000, 300_000];
  return steps[Math.min(Math.max(attempts, 1) - 1, steps.length - 1)];
}

/**
 * Why a request didn't go through, worked out after the fact so the bubble says the real reason
 * instead of a blanket "No connection".
 * - phone_offline: Android says there's no internet.
 * - server_down: the phone is online but Magnus's server didn't answer a health check.
 * - background: the app was put in the background while the request was on its way (Android cuts it).
 * - timeout: the server took too long.
 * - dropped: phone and server are both fine; this one request failed on the way (e.g. a photo upload).
 */
export type FailCause = "phone_offline" | "server_down" | "background" | "timeout" | "dropped";

export function failCause(f: { timedOut: boolean; wentBackground: boolean; phoneOnline: boolean | null; serverUp: boolean | null }): FailCause {
  if (f.wentBackground) return "background";
  if (f.phoneOnline === false) return "phone_offline";
  if (f.timedOut) return "timeout";
  if (f.serverUp === false) return "server_down";
  return "dropped";
}

export function failMessage(cause: FailCause, what: "message" | "photo" | "voice" = "message", detail?: string | null): string {
  switch (cause) {
    case "phone_offline": return "Your phone has no internet · sends when it's back";
    case "server_down": return "Magnus's server isn't answering · trying again";
    case "background": return "Cut off when you left the app · sending again";
    case "timeout": return "The server took too long · trying again";
    case "dropped": {
      const thing = what === "photo" ? "The photo upload" : what === "voice" ? "The voice upload" : "Sending";
      return `${thing} failed on the way${detail ? ` (${detail})` : ""} · trying again`;
    }
  }
}

/** Only these mean every other message would fail too, so the queue waits instead of trying the rest. */
export function blocksQueue(cause: FailCause) {
  return cause === "phone_offline" || cause === "server_down";
}

/**
 * How many things are really waiting on this phone. Everything passes through the send queue, so a message
 * Magnus is still answering is in it too: that isn't waiting. Only once a send has failed does anything
 * count, along with whatever is held up behind it.
 */
export function waitingToSend(queue: { id: string; attempts: number }[], sending: ReadonlySet<string>): number {
  if (!queue.some((r) => r.attempts > 0)) return 0;
  return queue.filter((r) => r.attempts > 0 || !sending.has(r.id)).length;
}

// ---------- Pomodoro: 25/5, long break (15) after every 4th focus round ----------
export type RoundKind = "focus" | "short_break" | "long_break";
export const POMODORO = { focus: 25, short_break: 5, long_break: 15, roundsBeforeLong: 4 };

export function nextRound(current: RoundKind, focusDone: number): { kind: RoundKind; minutes: number } {
  if (current === "focus") {
    const long = focusDone > 0 && focusDone % POMODORO.roundsBeforeLong === 0;
    const kind: RoundKind = long ? "long_break" : "short_break";
    return { kind, minutes: POMODORO[kind] };
  }
  return { kind: "focus", minutes: POMODORO.focus };
}

export function mmss(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// ---------- Time helpers (local time of the phone) ----------
export function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
export function atTime(base: Date, time: string, addDays = 0): Date {
  const [h, m] = time.split(":").map(Number);
  const d = new Date(base);
  d.setDate(d.getDate() + addDays);
  d.setHours(h ?? 0, m ?? 0, 0, 0);
  return d;
}
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function addDaysYmd(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d! + n);
  return ymd(dt);
}

/**
 * Push something that slipped to another day: the due day moves, and a reminder keeps its time of
 * day on the new day (a 9 am reminder from last Tuesday becomes 9 am tomorrow).
 */
export function pushToDay(item: { due_date: string | null; remind_at: string | null }, day: string): { dueDate: string; remindAt?: string } {
  if (!item.remind_at) return { dueDate: day };
  const was = new Date(item.remind_at);
  const [y, m, d] = day.split("-").map(Number);
  const at = new Date(y!, m! - 1, d!, was.getHours(), was.getMinutes(), 0, 0);
  return { dueDate: day, remindAt: at.toISOString() };
}

/** Snooze choices on a reminder: 1 hour, tonight (20:00, or +1h if it's already evening), tomorrow at the brief time. */
export function snoozeTime(choice: "hour" | "tonight" | "tomorrow", now: Date, briefTime = "08:00"): Date {
  if (choice === "hour") return new Date(now.getTime() + 60 * 60_000);
  if (choice === "tonight") {
    const t = atTime(now, "20:00");
    return t.getTime() - now.getTime() > 15 * 60_000 ? t : new Date(now.getTime() + 60 * 60_000);
  }
  return atTime(now, briefTime, 1);
}

// ---------- Calendar ----------
export interface Span { id: string; title: string; start: Date; end: Date; allDay?: boolean }

/** Pairs of timed events that overlap. All-day events never conflict. */
export function conflicts(events: Span[]): [Span, Span][] {
  const timed = events.filter((e) => !e.allDay).sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: [Span, Span][] = [];
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      if (timed[j]!.start >= timed[i]!.end) break;
      out.push([timed[i]!, timed[j]!]);
    }
  }
  return out;
}

/** Minutes free from now until the next timed event starts (capped at the end of the day). */
export function minutesFree(events: Span[], now: Date, dayEnd: Date): number {
  const timed = events.filter((e) => !e.allDay);
  if (timed.some((e) => e.start <= now && e.end > now)) return 0;
  const next = timed.filter((e) => e.start > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  const until = next ? next.start : dayEnd;
  return Math.max(0, Math.round((until.getTime() - now.getTime()) / 60_000));
}

export function greeting(now: Date): string {
  const h = now.getHours();
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** Short relative label for a due date or reminder, in the phone's time. */
export function whenLabel(item: { due_date: string | null; remind_at: string | null; event_start: string | null }, now: Date): string | null {
  const today = ymd(now);
  const at = item.event_start ?? item.remind_at;
  if (at) {
    const d = new Date(at);
    const day = ymd(d);
    const t = hhmm(d);
    if (day === today) return t;
    if (day === addDaysYmd(today, 1)) return `Tomorrow ${t}`;
    return `${d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })} ${t}`;
  }
  if (item.due_date) {
    if (item.due_date < today) return "Overdue";
    if (item.due_date === today) return "Today";
    if (item.due_date === addDaysYmd(today, 1)) return "Tomorrow";
    const [y, m, d] = item.due_date.split("-").map(Number);
    return new Date(y!, m! - 1, d!).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  }
  return null;
}

/**
 * A repeating thing already done today: it stays open with completed_at set and its reminder on a later
 * day. Same rule as the server's doneForToday.
 */
export function doneForToday(item: { status: string; completed_at: string | null; remind_at: string | null }, now: Date): boolean {
  if ((item.status !== "active" && item.status !== "doing") || !item.completed_at) return false;
  const today = ymd(now);
  return ymd(new Date(item.completed_at)) === today && (!item.remind_at || ymd(new Date(item.remind_at)) > today);
}

/** What each "check" reason on a receipt means, in a few words. */
export const CHECK_LABEL: Record<string, string> = {
  close_call: "could go elsewhere", new_person: "new person", new_list: "new list", date: "date picked for you",
};

/**
 * The receipt's when line: when it comes back, saying so when Magnus picked the date, and why the
 * filing is worth a look. Null when there is nothing to say.
 */
export function receiptLine(
  item: { due_date: string | null; remind_at: string | null; event_start: string | null; person?: string | null; place?: string | null; type?: string },
  now: Date, opts: { whenGuessed?: boolean } = {},
): string | null {
  const when = whenLabel(item, now);
  const back = when ? (item.type === "event" ? when : `Comes back ${when === "Today" || when === "Tomorrow" ? when.toLowerCase() : when}`) : null;
  const bits = [back ? `${back}${opts.whenGuessed ? " (picked for you)" : ""}` : null, item.person ?? null, item.place ? `@ ${item.place}` : null];
  const line = bits.filter(Boolean).join(" · ");
  return line || null;
}

/** Find a URL in shared text (Share to LifeOS from YouTube, Spotify, Instagram...). */
export function extractUrl(text: string | null | undefined): string | null {
  const m = text?.match(/https?:\/\/[^\s<>"']+/);
  return m ? m[0].replace(/[).,;!?]+$/, "") : null;
}

/** Guess the app a share came from by its link. */
export function sharedAppFromUrl(url: string | null): string | null {
  if (!url) return null;
  const host = url.replace(/^https?:\/\//, "").split("/")[0]!.replace(/^www\.|^m\./, "");
  const known: Record<string, string> = {
    "youtube.com": "YouTube", "youtu.be": "YouTube", "music.youtube.com": "YouTube Music", "open.spotify.com": "Spotify",
    "instagram.com": "Instagram", "netflix.com": "Netflix", "primevideo.com": "Prime Video", "hotstar.com": "Hotstar",
    "amazon.in": "Amazon", "amzn.in": "Amazon", "amzn.to": "Amazon", "flipkart.com": "Flipkart", "goodreads.com": "Goodreads",
    "imdb.com": "IMDb", "letterboxd.com": "Letterboxd", "zomato.com": "Zomato", "swiggy.com": "Swiggy",
    "maps.app.goo.gl": "Google Maps", "google.com": "Google", "x.com": "X", "twitter.com": "X", "reddit.com": "Reddit",
  };
  return known[host] ?? host;
}

/** Day mode copy, from the health score. */
export function dayModeCopy(mode: "push" | "steady" | "recover" | null): { label: string; line: string } | null {
  if (!mode) return null;
  return {
    push: { label: "Push", line: "Good energy. Take on the hard thing first." },
    steady: { label: "Steady", line: "Normal day. Focus items, then the tank." },
    recover: { label: "Recover", line: "Go easy. Small wins and rest count." },
  }[mode];
}

/** Distance in metres between two lat/lng points (for place reminders). */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371e3, toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** "journal: …" or "dear diary …" typed in the capture bar goes to the journal. Returns the words after the prefix. */
export function journalPrefix(text: string): string | null {
  const m = /^\s*(journal|dear diary|diary)\s*[:,\-–]?\s+([\s\S]+)$/i.exec(text);
  return m ? m[2].trim() : null;
}

// ---------- YouTube / YouTube Music links ----------
/** Video id from a youtube.com / youtu.be / music.youtube.com link, or null. */
export function youtubeId(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/);
  return m && /(^|\.)youtu(\.be|be\.com)/.test(url.replace(/^https?:\/\//, "").split("/")[0] ?? "") ? m[1]! : null;
}

/** Where "Play" goes: Watch opens YouTube, Songs open YouTube Music. Video id, then the item's own link, then a search. */
export function playUrl(item: { list: string | null; title: string; url?: string | null; youtube_video_id?: string | null }): string {
  const music = item.list === "songs";
  const id = item.youtube_video_id || youtubeId(item.url);
  if (id) return music ? `https://music.youtube.com/watch?v=${id}` : `https://www.youtube.com/watch?v=${id}`;
  if (item.url) return item.url;
  const q = encodeURIComponent(item.title.trim());
  return music ? `https://music.youtube.com/search?q=${q}` : `https://www.youtube.com/results?search_query=${q}`;
}

// ---------- multipart upload, built by hand ----------
export type MultipartPart =
  | { name: string; value: string }
  | { name: string; filename: string; type: string; bytes: Uint8Array };

/**
 * One multipart/form-data body as bytes. Photos and voice notes go up this way through expo/fetch
 * instead of React Native's FormData { uri } parts, which failed on the phone before reaching the server.
 */
export function multipartBody(parts: MultipartPart[], boundary: string): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const p of parts) {
    let head = `--${boundary}\r\ncontent-disposition: form-data; name="${p.name}"`;
    if ("bytes" in p) head += `; filename="${p.filename.replace(/["\r\n]/g, "_")}"\r\ncontent-type: ${p.type}`;
    chunks.push(enc.encode(`${head}\r\n\r\n`));
    chunks.push("bytes" in p ? p.bytes : enc.encode(p.value));
    chunks.push(enc.encode("\r\n"));
  }
  chunks.push(enc.encode(`--${boundary}--\r\n`));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** The calendar event happening now, or the next one today. All-day events are skipped: they'd always win. */
export function nextEvent<T extends Span>(events: T[], now: Date): T | null {
  return events.filter((e) => !e.allDay && e.end > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0] ?? null;
}

/** What the home-screen "One thing" widget (widget name "Today") shows. Built from the phone's cache plus whatever was fetched fresh. */
export interface WidgetData {
  /**
   * The one thing to do now: today's What now pick, else the first focus item. `logId` is the pick's
   * What now log row (for Do it / Not now); missing when it's a focus item or data from 0.5.0.
   */
  next: { title: string; why: string; pillar: string | null; firstStep?: string | null; itemId?: string | null; logId?: string | null } | null;
  due: { title: string; when: string | null }[];
  /** The calendar event on now or next today, e.g. { when: "Now", title: "Standup" }. Missing on data from 0.4.0. */
  event?: { title: string; when: string } | null;
  /** Things waiting in the Unsorted tray. Missing on data from 0.4.0. */
  unsorted?: number;
  /** Past their day and still open. Missing on data from 0.5.0. */
  overdue?: number;
  queued: number;
  updatedAt: string;
}

type WidgetItem = { id?: string; title: string; pillar: string | null; due_date: string | null; remind_at: string | null; event_start: string | null };
export function widgetData(input: {
  today: { focusItems: WidgetItem[]; due: WidgetItem[]; overdue?: unknown[] } | null;
  /** The last "What now?" pick, only if it was made today. */
  pick: { item: { id?: string; title: string; pillar: string | null }; why: string; firstStep?: string | null } | null;
  logId?: string | null;
  events: Span[]; unsorted: number; queued: number; now: Date;
}): WidgetData {
  const { today, pick, now } = input;
  const focus = today?.focusItems[0];
  const ev = nextEvent(input.events, now);
  return {
    next: pick ? { title: pick.item.title, why: pick.why, pillar: pick.item.pillar, firstStep: pick.firstStep ?? null, itemId: pick.item.id ?? null, logId: input.logId ?? null }
      : focus ? { title: focus.title, why: "focus", pillar: focus.pillar, firstStep: null, itemId: focus.id ?? null, logId: null } : null,
    due: (today?.due ?? []).slice(0, 3).map((i) => ({ title: i.title, when: whenLabel(i, now) })),
    event: ev ? { title: ev.title, when: ev.start <= now ? "Now" : hhmm(ev.start) } : null,
    unsorted: input.unsorted,
    overdue: today?.overdue?.length ?? 0,
    queued: input.queued,
    updatedAt: now.toISOString(),
  };
}

/** From this hour the One thing widget leads with Close the day (the same hour as Today's evening link). */
export const WIDGET_EVENING = 20;

/**
 * Should the widget ask the server for a new What now pick? Yes when there is none from today, or it is
 * over 3 hours old (the same rest a Not now gets). Otherwise the pick stays put, so the home screen doesn't
 * shuffle every half hour and the What now log isn't filled with picks nobody saw.
 */
export function pickIsStale(savedAt: string | null, now: Date): boolean {
  if (!savedAt) return true;
  const t = Date.parse(savedAt);
  if (Number.isNaN(t)) return true;
  return ymd(new Date(t)) !== ymd(now) || now.getTime() - t > 3 * 3_600_000 || t > now.getTime() + 60_000;
}

/** "Catch up" count on the widget: what slipped plus what Magnus wasn't sure where to file. */
export const catchUpCount = (d: Pick<WidgetData, "overdue" | "unsorted"> | null) => (d?.overdue ?? 0) + (d?.unsorted ?? 0);

/** Free minutes for a pick made from the widget: until the next event, or open-ended (null) past 4 hours. */
export function widgetMinutesFree(events: Span[], now: Date): number | null {
  const end = new Date(now); end.setHours(22, 0, 0, 0);
  const m = minutesFree(events, now, end > now ? end : new Date(now.getTime() + 60 * 60_000));
  return m >= 240 ? null : Math.max(10, m);
}

/**
 * What a home-screen widget shows once a capture made from it has gone (or not): Magnus's reply, else what
 * he filed, else why it's waiting. `me` is the person's chat row, `answer` Magnus's reply row.
 */
export function widgetFlash(
  said: string | null,
  me: { state: string; reply: string | null } | null,
  answer: { reply: string | null; cards: { kind: string; item?: { id: string; title: string } }[] } | null,
): { state: "reply" | "queued" | "failed"; said: string | null; reply: string; itemId?: string | null } {
  if (answer) {
    const filed = answer.cards.flatMap((c) => (c.item && (c.kind === "saved" || c.kind === "moved" || c.kind === "updated") ? [c.item] : []));
    const reply = answer.reply?.trim() || (filed.length ? `Filed: ${filed.map((i) => i.title).join(", ")}` : "Got it.");
    // One thing filed: the widget's Edit opens it. Several: Edit opens Chat, where each has its card.
    return { state: "reply", said, reply, itemId: filed.length === 1 ? filed[0].id : null };
  }
  if (me?.state === "failed") return { state: "failed", said, reply: me.reply ?? "Open LifeOS to see why." };
  if (me?.state === "queued") return { state: "queued", said, reply: "It sends when you're back online. It's in Chat." };
  return { state: "reply", said, reply: "Sent. Magnus's answer will be in Chat." };
}

/** What QuickCaptureActivity hands back to the widget (app/plugins/quick-capture/QuickCaptureActivity.java). */
export interface QuickCapture { kind: "voice" | "text" | "photo"; text?: string | null; imageUri?: string | null }

export function parseQuick(data: Record<string, unknown> | undefined): QuickCapture | null {
  const kind = data?.kind;
  if (kind !== "voice" && kind !== "text" && kind !== "photo") return null;
  const text = typeof data?.text === "string" && data.text.trim() ? data.text.trim() : null;
  const imageUri = typeof data?.imageUri === "string" && data.imageUri.startsWith("file://") ? data.imageUri : null;
  if (!text && !imageUri) return null;
  return { kind, text, imageUri };
}

