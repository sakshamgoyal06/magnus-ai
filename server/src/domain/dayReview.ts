import type { Db } from "../db/db.js";
import { doneAs } from "./path.js";
import { WEEKDAYS, zonedInstant } from "./comebacks.js";
import { modeDays } from "./modes.js";
import { readHealthSummary, type HealthDay } from "./health.js";
import { unknownIds } from "./sortUnknowns.js";
import { counts, share, SPEND_COLS, type Spend, type SpendCategory } from "./spends.js";
import { addDays, localDate } from "./time.js";
import type { Item, Pillar } from "./types.js";

/**
 * One day, looked back on: what got done, what the health app saw, what was spent, what was already
 * written. All by code from what LifeOS holds; Magnus only gets it as a few lines. Used by Close the
 * day, and by every journal entry so the answer fits the day being talked about.
 */

/** A day runs until 4 in the morning, so closing it at half past midnight still closes the right one. */
export const DAY_TURNS = "04:00";

export function closingDay(now: Date, tz: string): string {
  const today = localDate(now, tz);
  return now.getTime() < zonedInstant(today, DAY_TURNS, tz).getTime() ? addDays(today, -1) : today;
}

export interface DayFacts {
  day: string;
  done: { id: string; title: string; pillar: Pillar | null }[];
  focus: { minutes: number; rounds: number };
  events: string[];
  health: {
    score: number | null; onTrack: boolean; steps: number | null; stepsTarget: number | null; sleepMinutes: number | null;
    calories: number | null; proteinG: number | null; trained: string[]; missed: string[];
    /** Food not logged, or the health plan paused, so gaps aren't read as failures. */
    flag: HealthDay["flag"]; asOf: string | null;
  } | null;
  money: {
    spent: number; count: number; top: { id: string; merchant: string | null; amount: number; category: SpendCategory }[];
    /** A middle day of the last four weeks. Null until there are enough days to say. */
    usualDay: number | null; needsLook: number;
  } | null;
  moments: string[];
  entries: { id: string; kind: string; summary: string | null; mood: number | null }[];
  tomorrow: { title: string; at: string | null }[];
}

/**
 * What's still open on the day being closed, which after midnight is not today: things for that day, and
 * routines not ticked for it, even when their reminder has already moved on to the next day.
 */
export async function openOn(db: Db, day: string, tz: string): Promise<Item[]> {
  const off = await modeDays(db, day, day, tz);
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
  return db.query<Item>(
    `select i.* from items i left join routines r on r.item_id = i.id and r.status = 'active' and r.kind = 'routine'
     where i.deleted_at is null and i.status in ('active', 'doing') and not i.someday and i.type <> 'event'
       and case when r.id is null then coalesce((i.remind_at at time zone $2)::date, i.due_date) = $1::date
           and (i.completed_at is null or (i.completed_at at time zone $2)::date <> $1::date)
         else not $3 and r.link is distinct from 'journal' and $4 = any(r.days) and (r.created_at at time zone $2)::date <= $1::date
           and not exists (select 1 from routine_log l where l.routine_id = r.id and l.day = $1::date) end
     order by coalesce(i.remind_at, i.due_date::timestamptz) limit 40`, [day, tz, off.has(day), weekday]);
}

export async function dayFacts(db: Db, day: string, tz: string): Promise<DayFacts> {
  const from = zonedInstant(day, DAY_TURNS, tz).toISOString();
  const to = zonedInstant(addDays(day, 1), DAY_TURNS, tz).toISOString();
  const next = addDays(day, 1);
  const [doneItems, focus, events, spends, moments, entries, tomorrow, health, waiting] = await Promise.all([
    // A repeat done today is still active; its completed_at is what says so. A routine keeps a line for each
    // day it was ticked for, and that decides: ticked again since, or for another day, it's still only that day's.
    db.query<{ id: string; title: string; pillar: Pillar | null }>(
      `select i.id, i.title, i.pillar from items i left join routines r on r.item_id = i.id and r.status = 'active'
         left join routine_log l on l.routine_id = r.id and l.day = $3::date and l.state = 'done'
       where i.deleted_at is null and i.status in ('done', 'active', 'doing') and i.type not in ('event', 'moment')
         and case when r.id is not null then l.routine_id is not null else i.completed_at >= $1 and i.completed_at < $2 end
       order by coalesce(l.created_at, i.completed_at) limit 60`, [from, to, day],
    ),
    db.query<{ minutes: number; rounds: number }>(
      `select coalesce(sum(actual_minutes), 0)::float8 as minutes, count(*) filter (where completed)::int as rounds
       from focus_sessions where kind = 'focus' and started_at >= $1 and started_at < $2`, [from, to],
    ),
    db.query<{ title: string }>(
      `select title from items where deleted_at is null and status <> 'dropped' and event_start >= $1 and event_start < $2 order by event_start limit 10`, [from, to],
    ),
    db.query<Spend>(
      `select ${SPEND_COLS} from spends where deleted_at is null and spent_at >= $1 and spent_at < $2 order by spent_at`,
      [zonedInstant(addDays(day, -28), DAY_TURNS, tz).toISOString(), to],
    ),
    db.query<{ title: string }>(
      `select title from items where deleted_at is null and type = 'moment' and created_at >= $1 and created_at < $2 order by created_at limit 5`, [from, to],
    ),
    db.query<DayFacts["entries"][number]>(
      `select id, kind, coalesce(summary, left(coalesce(original_text, transcript), 240)) as summary, mood
       from journal_entries where entry_date = $1 order by captured_at limit 10`, [day],
    ),
    db.query<{ title: string; at: string | null }>(
      `select title, coalesce(event_start, remind_at) as at from items
       where deleted_at is null and status in ('active', 'doing') and not someday
         and ((coalesce(event_start, remind_at) >= $1 and coalesce(event_start, remind_at) < $2)
           or (event_start is null and remind_at is null and due_date = $3::date))
       order by coalesce(event_start, remind_at) nulls last, created_at limit 3`,
      [zonedInstant(next, DAY_TURNS, tz).toISOString(), zonedInstant(addDays(next, 1), "00:00", tz).toISOString(), next],
    ),
    readHealthSummary(db),
    unknownIds(db),
  ]);
  // A goal's daily step is already named after the next one: say what was done, not what's coming.
  const as = await doneAs(db, day);
  const done = doneItems.map((i) => ({ ...i, title: as.get(i.id)?.[0]?.title ?? i.title }));

  const h = health?.summary?.days?.find((d) => d.date === day) ?? null;
  const r = h?.readings ?? {};
  const seen = !!h && (h.score != null || !!r.steps || !!h.workouts?.length || !!h.food?.calories);
  return {
    day, done, events: events.map((e) => e.title), moments: moments.map((m) => m.title), entries,
    focus: { minutes: Math.round(focus[0]?.minutes ?? 0), rounds: focus[0]?.rounds ?? 0 },
    tomorrow,
    health: h && seen ? {
      score: h.score ?? null, onTrack: !!h.onTrack, steps: r.steps || null, stepsTarget: health?.summary?.targets?.steps ?? null,
      sleepMinutes: r.sleepMinutes ?? null, calories: h.food?.calories || null, proteinG: h.food?.proteinG || null,
      trained: [...(h.workouts ?? []).map((w) => `${w.title}${w.durationMin ? `, ${w.durationMin} min` : ""}`),
        ...(h.activities ?? []).map((a) => `${a.label}${a.durationMin ? `, ${a.durationMin} min` : ""}`)].slice(0, 5),
      missed: h.flag === "paused" || h.flag === "unlogged" ? [] : (h.checks ?? []).filter((c) => !c.met).map((c) => c.label),
      flag: h.flag ?? null, asOf: health?.fetchedAt ?? null,
    } : null,
    money: moneyOf(spends, waiting, from, day, tz),
  };
}

function moneyOf(spends: Spend[], waiting: Set<string>, from: string, day: string, tz: string): DayFacts["money"] {
  if (!spends.length) return null;
  const at = (s: Spend) => new Date(s.spent_at).getTime();
  const start = Date.parse(from);
  const counted = spends.filter((s) => counts(s));
  const today = counted.filter((s) => at(s) >= start);
  const byDay = new Map<string, number>();
  for (const s of counted) {
    if (at(s) >= start) continue;
    const d = closingDay(new Date(s.spent_at), tz);
    byDay.set(d, (byDay.get(d) ?? 0) + share(s));
  }
  // The middle one of the last 28 days, quiet days counted as zero, so one rent day doesn't move it.
  const days = Array.from({ length: 28 }, (_, i) => byDay.get(addDays(day, -1 - i)) ?? 0).sort((a, b) => a - b);
  const usual = Math.round((days[13]! + days[14]!) / 2);
  return {
    spent: Math.round(today.reduce((a, s) => a + share(s), 0)), count: today.length,
    top: [...today].sort((a, b) => share(b) - share(a)).slice(0, 4)
      .map((s) => ({ id: s.id, merchant: s.merchant, amount: Math.round(share(s)), category: s.category })),
    usualDay: byDay.size >= 14 && usual > 0 ? usual : null,
    needsLook: today.filter((s) => waiting.has(s.id) || s.status === "possible_duplicate").length,
  };
}

const rs = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const hm = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);

/** The day as plain lines for Magnus. Null when LifeOS knows nothing about it. */
export function describeFacts(f: DayFacts, calendar: string[] = []): string | null {
  const out: string[] = [];
  if (f.done.length) out.push(`Got done (${f.done.length}): ${f.done.slice(0, 15).map((d) => d.title).join("; ")}`);
  if (f.focus.minutes) out.push(`Focused work: ${hm(f.focus.minutes)}`);
  const events = [...new Set([...f.events, ...calendar])].slice(0, 10);
  if (events.length) out.push(`On the calendar: ${events.join("; ")}`);
  const h = f.health;
  if (h) {
    const bits = [
      h.score != null ? `health score so far ${h.score}/100${h.onTrack ? ", on track" : ""}` : null,
      h.steps ? `${h.steps} steps${h.stepsTarget ? ` of ${h.stepsTarget}` : ""}` : null,
      h.sleepMinutes ? `slept ${hm(h.sleepMinutes)}` : null,
      h.trained.length ? `trained: ${h.trained.join("; ")}` : null,
      h.flag === "unlogged" ? "no food logged" : h.calories ? `ate ${h.calories} kcal${h.proteinG ? `, ${h.proteinG} g protein` : ""}${h.flag === "partial" ? " (partly logged)" : ""}` : null,
      h.flag === "paused" ? "health plan paused" : null,
    ].filter(Boolean);
    if (bits.length) out.push(`From the health app: ${bits.join(", ")}`);
  }
  if (f.money) {
    out.push(f.money.spent
      ? `Spent ${rs(f.money.spent)}: ${f.money.top.map((s) => `${s.merchant ?? s.category} ${rs(s.amount)}`).join("; ")}${f.money.usualDay ? ` (a usual day is about ${rs(f.money.usualDay)})` : ""}`
      : "No spends recorded");
  }
  if (f.moments.length) out.push(`Noted: ${f.moments.join("; ")}`);
  return out.length ? out.join("\n") : null;
}

/** The numbers kept with a closed day, for its line in the journal. */
export interface DayDigest { done: number; focusMinutes: number; steps: number | null; trained: boolean; spent: number | null }
export const digestOf = (f: DayFacts): DayDigest => ({
  done: f.done.length, focusMinutes: f.focus.minutes, steps: f.health?.steps ?? null, trained: !!f.health?.trained.length, spent: f.money?.spent ?? null,
});

/** One question to start from, about something that happened, instead of a blank box. */
export function askAbout(f: DayFacts, calendar: string[] = []): string {
  const event = [...f.events, ...calendar][0];
  if (f.health?.trained.length) return "You trained today. How did the rest of the day feel?";
  if (event) return `How was “${event}”? And the rest of the day?`;
  if (f.done.length >= 3) return `You got ${f.done.length} things done. Which one mattered?`;
  if (f.done.length) return `You finished “${f.done[f.done.length - 1]!.title}”. What else was today about?`;
  return "What was today about?";
}

/** When Magnus can't be reached: the day in its own numbers. */
export function plainReview(f: DayFacts): string {
  const bits = [
    f.done.length ? `${plural(f.done.length, "thing")} done` : null,
    f.focus.minutes ? `${hm(f.focus.minutes)} of focus` : null,
    f.health?.trained.length ? "you trained" : f.health?.steps ? `${f.health.steps.toLocaleString("en-IN")} steps` : null,
    f.money?.spent ? `${rs(f.money.spent)} spent` : null,
  ].filter(Boolean);
  return bits.length ? `Today: ${bits.join(", ")}. The rest can wait for tomorrow.` : "A quiet day, and that's fine. The rest can wait for tomorrow.";
}
