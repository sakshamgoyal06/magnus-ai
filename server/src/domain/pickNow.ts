import { doneForToday } from "./comebacks.js";
import type { Db } from "../db/db.js";
import { activeMode } from "./modes.js";
import { currentSeason, goalGap, listGoals } from "./goals.js";
import { listItems, updateItem } from "./items.js";
import { todayMood } from "./journal.js";
import { partOfDay, type PartOfDay } from "./joy.js";
import { buildTaste, describeKey, strongestLeanings, type LogRow } from "./taste.js";
import { localDate } from "./time.js";
import type { Fit, Item, Need } from "./types.js";
import { recordUsage } from "./usage.js";
import { echoCounts, guessEnergy, whatNow, type Pick, type Situation } from "./whatNow.js";

/**
 * What now, with the context filled in from what LifeOS already knows: the phone's signals, today's
 * plans, the health score and mode, and what the person took or skipped before. Nothing is asked.
 * The pick is plain code; Haiku only writes the one-line why (and a first step for vague items).
 */

type Usage = { input: number; output: number; cacheRead?: number } | undefined;

export interface WhyInput {
  title: string;
  originalText: string | null;
  firstStep: string | null;
  vague: boolean;
  kind: "task" | "joy";
  minutes: number;
  reasons: string[];
  facts: string[];
  goal: string | null;
  profile: string[];
}
export interface TagInput { id: string; type: string; title: string; text: string | null; notes: string | null }
export interface TagOutput { id: string; minutes: number; energy: "low" | "medium" | "high"; needs: Need[]; vague: boolean; first_step: string | null }
export interface SummaryInput { name: string | null; facts: string[] }

/** The Claude side of What now (Haiku for why and tags, Sonnet for the weekly summary). */
export interface WhatNowWriter {
  why(input: WhyInput): Promise<{ out: { why: string; firstStep: string | null } | null; model: string; usage: Usage }>;
  tag(items: TagInput[]): Promise<{ out: TagOutput[] | null; model: string; usage: Usage }>;
  summarize(input: SummaryInput): Promise<{ out: string[] | null; model: string; usage: Usage }>;
}

export type FactKey = "place" | "free" | "energy" | "company";
/** A fact chip: what LifeOS assumed, and what a tap changes it to. Never a menu. */
export interface Fact { key: FactKey; label: string; value: string | number | null; next: string | number | null; from: string }

export interface Signals {
  place?: string | null;
  battery?: number | null;
  moving?: boolean | null;
  headphones?: boolean | null;
}
export interface Overrides {
  energy?: "low" | "medium" | "high";
  place?: string;
  minutesFree?: number;
  alone?: boolean;
}
export interface Flip { key: FactKey; from: string | number | null; to: string | number | null }

export interface WhatNowRequest {
  minutesFree: number | null;
  notNow: string[];
  signals?: Signals;
  overrides?: Overrides;
  /** The pick these flips corrected (it gets the flips too). */
  replaces?: string | null;
  flips?: Flip[];
}

export interface WhatNowResult {
  pick: Pick | null;
  logId: string | null;
  facts: Fact[];
  why: string | null;
  firstStep: string | null;
}

const ENERGY_NEXT = { low: "medium", medium: "high", high: "low" } as const;
const PLACE_NEXT: Record<string, string> = { home: "work", work: "out", out: "home" };
const ENERGY_LABEL = { low: "Low energy", medium: "Okay energy", high: "High energy" } as const;
const placeLabel = (p: string) => (p === "home" ? "Home" : p === "work" ? "At work" : p === "out" ? "Out" : p[0].toUpperCase() + p.slice(1));
const freeLabel = (m: number | null) => (m == null ? "Free all evening" : m >= 120 ? `${Math.floor(m / 60)}h free` : `${m} min free`);

function weekdayIn(now: Date, tz: string): number {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short" }).format(now));
}

function hourIn(now: Date, tz: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(now)) % 24;
}

/** Everything What now knows right now, gathered in one place. */
async function gather(db: Db, today: string, now: Date, tz: string) {
  const pod = partOfDay(now, tz);
  const [log] = await db.query<{ day_mode: string | null }>(`select day_mode from day_log where day = $1`, [today]);
  const mode = await activeMode(db, today);
  const season = await currentSeason(db);
  const goals = await listGoals(db);
  const items = (await listItems(db, { status: ["active", "doing"], someday: false, limit: 2000 })).filter((i) => !doneForToday(i, now, tz));
  const mood = await todayMood(db, today).catch(() => null);
  const rows = await db.query<LogRow & { item_id: string | null; acted_at: string | null; shown_at: string; flips: Flip[] }>(
    `select item_id, kind, item_type, list, pillar, size, effort, part_of_day, situation, action, finished, flips, shown_at, acted_at
     from whatnow_log where shown_at > now() - interval '90 days' order by shown_at desc limit 2000`,
  );
  const company = await db.query<{ name: string }>(
    `select distinct p.name from item_people ip join people p on p.id = ip.person_id join items i on i.id = ip.item_id
     where ip.role = 'with' and i.deleted_at is null and i.event_start is not null
       and i.event_start between now() - interval '3 hours' and now() + interval '1 hour'`,
  ).catch(() => []);
  const recent = await db.query<{ t: string | null }>(
    `select coalesce(text, transcript) as t from captures where created_at > now() - interval '14 days' and undone_at is null`,
  );
  const profile = await db.query<{ summary: string[] }>(`select summary from whatnow_profile`);
  return { pod, dayMode: log?.day_mode ?? null, mode, season, goals, items, mood, rows, company: company.map((c) => c.name), recent, profile: profile[0]?.summary ?? [] };
}

/** +1 when they keep tapping energy up at this time of day, -1 when down. */
function energyCorrection(rows: { part_of_day: PartOfDay; flips: Flip[]; shown_at: string }[], pod: PartOfDay): number {
  const order = { low: 0, medium: 1, high: 2 } as Record<string, number>;
  const monthAgo = Date.now() - 30 * 86_400_000;
  let net = 0;
  for (const r of rows) {
    if (r.part_of_day !== pod || Date.parse(r.shown_at) < monthAgo) continue;
    for (const f of r.flips ?? []) {
      if (f.key !== "energy" || f.from == null || f.to == null) continue;
      net += Math.sign(order[String(f.to)] - order[String(f.from)]);
    }
  }
  return net >= 2 ? 1 : net <= -2 ? -1 : 0;
}

export async function runWhatNow(
  db: Db, req: WhatNowRequest,
  opts: { now: Date; timeZone: string; writer?: WhatNowWriter | null; aiAllowed?: () => Promise<boolean>; random?: () => number; whyTimeoutMs?: number },
): Promise<WhatNowResult> {
  const { now, timeZone: tz } = opts;
  const today = localDate(now, tz);
  const g = await gather(db, today, now, tz);
  const hour = hourIn(now, tz);

  // Corrections from the last pick are saved on it, so the same guess is less likely next time.
  if (req.replaces && req.flips?.length) {
    await db.query(`update whatnow_log set flips = flips || $2::jsonb where id = $1`, [req.replaces, JSON.stringify(req.flips)]);
  }

  const todayRows = g.rows.filter((r) => localDate(new Date(r.shown_at), tz) === today);
  const notNowsToday = todayRows.filter((r) => r.action === "not_now").length;
  const guessed = guessEnergy({
    dayMode: g.dayMode, mode: g.mode?.kind ?? null, hour, notNowsToday, mood: g.mood,
    correction: energyCorrection(g.rows, g.pod),
  });
  const energy = req.overrides?.energy ?? guessed.energy;
  const sig = req.signals ?? {};
  const place = req.overrides?.place ?? sig.place ?? null;
  const company = req.overrides?.alone ? [] : g.company;
  const minutesFree = req.overrides?.minutesFree ?? req.minutesFree;
  const situation: Situation = {
    place, company, moving: sig.moving ?? null, battery: sig.battery ?? null, headphones: sig.headphones ?? null,
  };
  // A Not now rests an item for 3 hours, even after the sheet is closed.
  const threeHours = Date.now() - 3 * 3_600_000;
  const cooldown = g.rows.filter((r) => r.action === "not_now" && r.item_id && r.acted_at && Date.parse(r.acted_at) > threeHours).map((r) => r.item_id!);

  const pick = whatNow(g.items, {
    today, minutesFree,
    pillarOrder: g.season?.pillar_order ?? ["wealth", "health", "wisdom", "joy"],
    focusGoalIds: g.goals.filter((x) => x.status === "focus").map((x) => x.id),
    goalGap: Object.fromEntries(g.goals.map((x) => [x.id, goalGap(x, today)])),
    energy, mode: g.mode?.kind ?? null, notNow: req.notNow,
    partOfDay: g.pod, situation, taste: buildTaste(g.rows), cooldown,
    echo: echoCounts(g.items, g.recent.map((r) => r.t ?? "").filter(Boolean)),
    explore: (opts.random ?? Math.random)(),
  });

  const facts: Fact[] = [];
  if (place) facts.push({ key: "place", label: placeLabel(place), value: place, next: PLACE_NEXT[place] ?? "home", from: req.overrides?.place ? "you" : "your phone" });
  facts.push({
    key: "free", label: freeLabel(minutesFree), value: minutesFree,
    next: minutesFree == null ? 60 : minutesFree > 10 ? Math.max(10, Math.round(minutesFree / 2 / 5) * 5) : null,
    from: req.overrides?.minutesFree != null ? "you" : "your calendar",
  });
  facts.push({ key: "energy", label: ENERGY_LABEL[energy], value: energy, next: ENERGY_NEXT[energy], from: req.overrides?.energy ? "you" : guessed.from });
  if (company.length) facts.push({ key: "company", label: `With ${company.join(", ")}`, value: company.join(", "), next: null, from: "today's plans" });

  if (!pick) return { pick: null, logId: null, facts, why: null, firstStep: null };

  const sitKey = [pick.item.id, energy, place ?? "-", minutesFree == null ? "all" : minutesFree <= 20 ? "short" : minutesFree <= 60 ? "hour" : "long", company.length ? "with" : "alone"].join("|");
  let why = pick.why;
  let firstStep = pick.firstStep;
  let wrote = false;
  // Same pick in the same situation today: reuse the line, no new call.
  const [same] = await db.query<{ why: string | null; first_step: string | null }>(
    `select why, first_step from whatnow_log where sit_key = $1 and why is not null and shown_at > now() - interval '18 hours' order by shown_at desc limit 1`,
    [sitKey],
  );
  if (same?.why) { why = same.why; firstStep = same.first_step ?? firstStep; wrote = true; }
  else if (opts.writer && (await (opts.aiAllowed?.() ?? Promise.resolve(true)))) {
    const goal = pick.item.goal_id ? g.goals.find((x) => x.id === pick.item.goal_id)?.title ?? null : null;
    try {
      const res = await withTimeout(opts.writer.why({
        title: pick.item.title, originalText: pick.item.original_text, firstStep: pick.firstStep, vague: !!pick.item.fit?.vague,
        kind: pick.kind, minutes: pick.minutes, reasons: pick.reasons, goal,
        facts: facts.map((f) => f.label), profile: g.profile.slice(0, 4),
      }), opts.whyTimeoutMs ?? 4000);
      await recordUsage(db, "what_now", res.model, res.usage, today);
      if (res.out) {
        why = res.out.why; wrote = true;
        if (res.out.firstStep && pick.item.fit?.vague && !pick.item.fit.first_step) {
          firstStep = res.out.firstStep;
          await saveFit(db, pick.item, { first_step: firstStep });
        }
      }
    } catch { /* too slow or failed: the code's reasons stand */ }
  }

  const [row] = await db.query<{ id: string }>(
    `insert into whatnow_log (item_id, kind, item_type, list, pillar, size, effort, part_of_day, weekday, situation, sit_key, explore, why, first_step)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [pick.item.id, pick.kind, pick.item.type, pick.item.list, pick.item.pillar, pick.features.size, pick.features.effort, g.pod,
      weekdayIn(now, tz), JSON.stringify({ ...situation, energy, minutesFree }), sitKey, pick.explore, wrote ? why : null, firstStep],
  );
  if (!wrote) why = pick.why;
  return { pick: { ...pick, why, firstStep }, logId: row.id, facts, why, firstStep };
}

/** What the person did with a pick. */
export async function actOnPick(db: Db, id: string, action: "do" | "not_now" | "done" | "closed") {
  // "closed" never overwrites a real tap.
  const rows = await db.query(
    `update whatnow_log set action = $2, acted_at = now() where id = $1 and ($2 <> 'closed' or action is null) returning id`,
    [id, action],
  );
  return rows.length > 0;
}

/** A Pomodoro on a picked item ended: was it finished? */
export async function notePomodoro(db: Db, itemId: string, completed: boolean) {
  await db.query(
    `update whatnow_log set finished = $2 where id = (
       select id from whatnow_log where item_id = $1 and action = 'do' and acted_at > now() - interval '4 hours'
       order by acted_at desc limit 1)`,
    [itemId, completed],
  );
}

async function saveFit(db: Db, item: Item, add: Partial<Fit>) {
  const fit = { ...(item.fit ?? {}), ...Object.fromEntries(Object.entries(add).filter(([, v]) => v != null)) } as Fit;
  await updateItem(db, item.id, { fit });
}

/**
 * Fill in size, effort, needs and a first step on open tasks that don't have them yet (older items,
 * and anything added by hand). Haiku, a batch at a time.
 */
export async function tagOpenItems(db: Db, writer: WhatNowWriter, today: string, batch = 30): Promise<number> {
  const items = (await listItems(db, { status: ["active", "doing"], someday: false, limit: 2000 }))
    .filter((i) => ["todo", "follow_up", "waiting_on"].includes(i.type) && (!i.fit?.minutes || !i.fit?.needs))
    .slice(0, batch);
  if (!items.length) return 0;
  const res = await writer.tag(items.map((i) => ({ id: i.id, type: i.type, title: i.title, text: i.original_text, notes: i.notes })));
  await recordUsage(db, "tag", res.model, res.usage, today);
  if (!res.out) return 0;
  let n = 0;
  for (const t of res.out) {
    const item = items.find((i) => i.id === t.id);
    if (!item) continue;
    await saveFit(db, item, {
      minutes: item.fit?.minutes ?? t.minutes, energy: item.fit?.energy ?? t.energy, needs: t.needs,
      vague: t.vague || undefined, first_step: item.fit?.first_step ?? t.first_step ?? undefined,
    });
    n++;
  }
  return n;
}

/** Pick log rows older than 90 days are dropped (their effect lives on in the weekly summary). */
export async function pruneLog(db: Db) {
  await db.query(`delete from whatnow_log where shown_at < now() - interval '90 days'`);
}

export async function pickStats(db: Db) {
  const [s] = await db.query<{ shown: number; taken: number; skipped: number; finished: number; flips: number }>(
    `select count(*)::int as shown,
            count(*) filter (where action = 'do')::int as taken,
            count(*) filter (where action = 'not_now')::int as skipped,
            count(*) filter (where finished)::int as finished,
            coalesce(sum(jsonb_array_length(flips)), 0)::int as flips
     from whatnow_log where shown_at > now() - interval '90 days'`,
  );
  return s;
}

/** Sunday: the week's taps in plain words, for "What LifeOS knows about me". Sonnet, once a week. */
export async function weeklyTasteSummary(db: Db, writer: WhatNowWriter, today: string, name: string | null = null): Promise<boolean> {
  const rows = await db.query<LogRow & { flips: Flip[]; part_of_day: PartOfDay; shown_at: string }>(
    `select kind, item_type, list, pillar, size, effort, part_of_day, situation, action, finished, flips, shown_at
     from whatnow_log where shown_at > now() - interval '90 days'`,
  );
  const stats = await pickStats(db);
  if (stats.shown < 5) return false;
  const taste = buildTaste(rows);
  const leanings = strongestLeanings(taste, 8);
  const facts = [
    `In the last 90 days What now showed ${stats.shown} picks: ${stats.taken} started, ${stats.skipped} Not now, ${stats.finished} Pomodoros finished.`,
    ...leanings.map((l) => `${l.text}: started ${l.yes.toFixed(1)}, skipped ${l.no.toFixed(1)}`),
  ];
  const corr: Record<string, number> = {};
  for (const r of rows) for (const f of r.flips ?? []) corr[`${f.key} ${f.from}→${f.to} in the ${r.part_of_day}`] = (corr[`${f.key} ${f.from}→${f.to} in the ${r.part_of_day}`] ?? 0) + 1;
  for (const [k, v] of Object.entries(corr).sort((a, b) => b[1] - a[1]).slice(0, 5)) facts.push(`They corrected ${k} ${v} times.`);
  const res = await writer.summarize({ name, facts });
  await recordUsage(db, "what_now_profile", res.model, res.usage, today);
  if (!res.out?.length) return false;
  await db.query(
    `insert into whatnow_profile (summary, stats, updated_at) values ($1, $2, now())
     on conflict (user_id) do update set summary = excluded.summary, stats = excluded.stats, updated_at = now()`,
    [res.out, JSON.stringify({ ...stats, leanings: leanings.map((l) => describeKey(l.key)) })],
  );
  return true;
}

export async function whatNowProfile(db: Db) {
  const [p] = await db.query<{ summary: string[]; updated_at: string }>(`select summary, updated_at from whatnow_profile`);
  const rows = await db.query<LogRow>(
    `select kind, item_type, list, pillar, size, effort, part_of_day, situation, action, finished from whatnow_log
     where shown_at > now() - interval '90 days'`,
  );
  const leanings = strongestLeanings(buildTaste(rows), 6).map((l) => ({ text: l.text, likes: l.lean > 0 }));
  return { summary: p?.summary ?? [], updatedAt: p?.updated_at ?? null, stats: await pickStats(db), leanings };
}

export async function forgetWhatNow(db: Db) {
  await db.query(`delete from whatnow_log`);
  await db.query(`delete from whatnow_profile`);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
