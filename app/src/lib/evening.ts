/**
 * Rules for the evening: which day is being closed, when the nudge rings, and how the journal is going.
 * No app imports, so they test in plain Node.
 */

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The day runs until 4 in the morning (the server's rule too), so closing at half past midnight closes the right one. */
export function closingDay(now: Date): string {
  const d = new Date(now);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  return ymd(d);
}

/** When something added to a day's page happened: now while that day still runs, else when its entry was written, else noon that day. */
export function timeOnDay(day: string, now: Date, written: Date): Date {
  if (closingDay(now) === day) return now;
  return closingDay(written) === day ? written : new Date(`${day}T12:00:00`);
}

/**
 * A tick for `day`: when it counts as done, and whether the thing already waits for a later day. Then it's a
 * repeat whose reminder has moved on, and today's must stay open.
 */
export function doneOn(day: string | undefined, remindAt: string | null, now: Date): { at: string; ahead: boolean } {
  if (!day || day >= ymd(now)) return { at: now.toISOString(), ahead: false };
  return { at: new Date(`${day}T23:59:00`).toISOString(), ahead: !!remindAt && ymd(new Date(remindAt)) > day };
}

export interface EveningNudge { on: boolean; time: string }
export const DEFAULT_NUDGE: EveningNudge = { on: true, time: "22:00" };

/**
 * When the nudge rings over the next `days` evenings. A closed day doesn't ring. Set one by one rather than
 * as a daily repeat, so tonight's can be left out; opening the app tops them up. A time after midnight
 * belongs to the night before. Sick days are left alone.
 */
export function nudgeTimes(now: Date, n: EveningNudge, closed: string | null, days = 14, modes: ModeSpan[] = []): { day: string; at: Date }[] {
  if (!n.on) return [];
  const [h, m] = n.time.split(":").map(Number);
  const out: { day: string; at: Date }[] = [];
  for (let i = 0; i <= days && out.length < days; i++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h ?? 22, m ?? 0);
    const day = closingDay(at);
    if (at.getTime() > now.getTime() + 5_000 && day !== closed && modeOn(modes, day) !== "sick") out.push({ day, at });
  }
  return out;
}

const NUDGES = [
  "How was today? Look back, say a few words, put it down.",
  "Three minutes to look back at today, then sleep.",
  "What was today about? Tell Magnus, then rest.",
];
const HOLIDAY = ["One good thing from today? A line or a photo is enough.", "What will you remember from today?"];
export const nudgeText = (at: Date, mode: string | null = null) => { const xs = mode === "away" ? HOLIDAY : NUDGES; return xs[at.getDate() % xs.length]!; };

export const isHoliday = (body: string | null | undefined) => HOLIDAY.includes(body ?? "");

/** A mode's days, as far as the evening nudge cares. */
export interface ModeSpan { kind: string; from: string; to: string }
/** The mode on a day; a later start wins, like on the server. */
export const modeOn = (modes: ModeSpan[], day: string): string | null =>
  modes.filter((m) => m.from <= day && m.to >= day).sort((a, b) => b.from.localeCompare(a.from))[0]?.kind ?? null;

/** From two hours before the nudge (8 pm at the latest), Today puts closing the day up top. Until 4 in the morning. */
export function isEvening(now: Date, n: Pick<EveningNudge, "time">): boolean {
  const h = Number(n.time.split(":")[0]);
  const from = Math.min(20, Math.max(17, h < 4 ? 20 : h - 2));
  return now.getHours() >= from || now.getHours() < 4;
}

/** "22:00" as the phone says it: "10 pm", "10:30 pm". */
export function clockLabel(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ""} ${h < 12 ? "am" : "pm"}`;
}

export interface MoodDay { day: string; mood: number | null; entries: number }

/** How the journal is going, in plain words: how often, and whether lately feels lighter or heavier. */
export function howItsGoing(days: MoodDay[], now: Date): { count: number; line: string } {
  const back = (n: number) => { const d = new Date(now); d.setDate(d.getDate() - n); return ymd(d); };
  const from14 = back(13), from7 = back(6);
  const recent = days.filter((d) => d.day >= from14 && d.entries > 0);
  const count = recent.length;
  const mean = (xs: MoodDay[]) => xs.reduce((a, d) => a + d.mood!, 0) / xs.length;
  const rated = recent.filter((d) => d.mood != null);
  const a = rated.filter((d) => d.day >= from7), b = rated.filter((d) => d.day < from7);
  if (a.length >= 3 && b.length >= 3) {
    const diff = mean(a) - mean(b);
    return { count, line: diff >= 0.5 ? "This week feels lighter than the one before." : diff <= -0.5 ? "This week feels heavier than the one before." : "This week feels about the same as the one before." };
  }
  if (rated.length >= 3) {
    const m = mean(rated);
    return { count, line: m >= 0.5 ? "Mostly good days." : m <= -0.5 ? "It's been a heavy stretch." : "A mix of days." };
  }
  return { count, line: count ? "A few more days and you'll see how they compare." : "A few words a day is enough." };
}

export interface DayDigest { done: number; focusMinutes: number; steps: number | null; trained: boolean; spent: number | null }

/** A closed day in one line. `money` formats rupees. */
export function digestLine(d: DayDigest, money: (n: number) => string): string {
  return [
    d.done ? `${d.done} done` : null,
    d.focusMinutes ? `${d.focusMinutes} min focus` : null,
    d.trained ? "trained" : null,
    d.steps ? `${d.steps.toLocaleString("en-IN")} steps` : null,
    d.spent ? `${money(d.spent)} spent` : null,
  ].filter(Boolean).join(" · ");
}

/** The first line of the look back. Nothing ticked is still a day. */
export function reviewLine(done: number): string {
  if (!done) return "Nothing ticked off today, and that's fine. Not everything that counts is on a list.";
  return done === 1 ? "thing done today." : "things done today.";
}
