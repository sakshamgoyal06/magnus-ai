import type { Db } from "../db/db.js";
import type { Repeat, Weekday } from "./comebacks.js";
import { daysOf, type Part } from "./rhythm.js";
import { createRoutine } from "./routines.js";
import { closeGoal, currentSeason, listGoals, saveSeason, setFocus, upsertGoal, type Goal } from "./goals.js";
import { createItem } from "./items.js";
import { pathViews } from "./path.js";
import { addDays } from "./time.js";
import { PILLARS, type Pillar } from "./types.js";

/**
 * The New Year journey. Between 15 December and 31 January the app offers, once, to close out the
 * year and set up the next one: a look back (the year in numbers, wins, lessons, what to leave), a
 * decision on each open goal (keep going, level up, done, let go), a word for the year, one goal per
 * pillar broken down so it holds (quarter milestones, a steady action that repeats, a minimum for bad
 * days, an if-then fail-safe), pictures on the Board and a letter to open next December.
 * Finishing writes it all at once: goals, repeating items, a fresh season and the year's review.
 */

export interface LookBack { rating?: number | null; wins?: string[]; lessons?: string[]; leave?: string[]; proud?: string | null }

export interface YearReview {
  id: string; year: number; status: "started" | "done" | "skipped"; snoozed_until: string | null;
  word: string | null; north_star: string | null; look_back: LookBack; letter: string | null; letter_open_on: string | null;
  stats: Record<string, unknown>; finish_key: string | null; result: FinishResult | null; finished_at: string | null;
  created_at: string; updated_at: string;
}

export interface Habit { action: string; every: "day" | "weekday" | "week"; on?: Weekday[] | null; time?: string | null; part?: Part | null; item_id?: string | null }
export interface FailSafe { if: string; then: string }

export interface YearStats {
  year: number;
  captures: number; daysCaptured: number; itemsDone: number; journal: number; goalsDone: number; goalsDropped: number;
  cameTrue: number; people: number; listsAdded: number; bestMonth: { month: number; captures: number } | null;
  longestStreak: number;
}

/** The window the journey is offered in: 15 Dec to 31 Jan. Returns the year being planned, or null. */
export function journeyYear(today: string): number | null {
  const y = Number(today.slice(0, 4));
  const md = today.slice(5);
  if (md >= "12-15") return y + 1;
  if (md <= "01-31") return y;
  return null;
}

/** The longest run of consecutive days in a sorted list of YYYY-MM-DD. */
export function longestRun(days: string[]): number {
  let best = 0, run = 0, prev: string | null = null;
  for (const d of days) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn(); } catch { return fallback; }
}

/** The closing year in numbers, from what's already in LifeOS. Each count stands alone, so one missing table costs one number. */
export async function yearStats(db: Db, year: number, timeZone: string): Promise<YearStats> {
  const from = `${year}-01-01`, to = `${year + 1}-01-01`;
  const count = (sql: string) => safe(async () => (await db.query<{ n: number }>(sql, [from, to]))[0]?.n ?? 0, 0);
  const day = `(created_at at time zone '${timeZone.replace(/'/g, "")}')::date`;
  const [days, months, captures, itemsDone, journal, goalsDone, goalsDropped, cameTrue, people, listsAdded] = await Promise.all([
  safe(async () => (await db.query<{ d: string }>(
    `select distinct ${day}::text as d from captures where created_at >= $1::date and created_at < $2::date order by 1`, [from, to],
  )).map((r) => r.d), [] as string[]),
  safe(() => db.query<{ month: number; captures: number }>(
    `select extract(month from ${day})::int as month, count(*)::int as captures from captures
     where created_at >= $1::date and created_at < $2::date group by 1 order by 2 desc, 1 limit 1`, [from, to],
  ), [] as { month: number; captures: number }[]),
  count(`select count(*)::int as n from captures where created_at >= $1::date and created_at < $2::date`),
  count(`select count(*)::int as n from items where status = 'done' and completed_at >= $1::date and completed_at < $2::date`),
  count(`select count(*)::int as n from journal_entries where entry_date >= $1::date and entry_date < $2::date`),
  count(`select count(*)::int as n from goals where status = 'done' and updated_at >= $1::date and updated_at < $2::date`),
  count(`select count(*)::int as n from goals where status = 'dropped' and updated_at >= $1::date and updated_at < $2::date`),
  count(`select count(*)::int as n from board_cards where state = 'came_true' and came_true_at >= $1::date and came_true_at < $2::date`),
  count(`select count(*)::int as n from people where created_at < $2::date and $1::date is not null`),
  count(`select count(*)::int as n from items where list is not null and created_at >= $1::date and created_at < $2::date`),
  ]);
  return {
    year, captures, daysCaptured: days.length, itemsDone, journal, goalsDone, goalsDropped, cameTrue, people, listsAdded,
    bestMonth: months[0] ?? null,
    longestStreak: longestRun(days),
  };
}

export async function getReview(db: Db, year: number): Promise<YearReview | null> {
  const [r] = await db.query<YearReview>(`select * from year_reviews where year = $1`, [year]);
  return r ?? null;
}

/** Whether the pop-up should show today: in the window, not finished or skipped, not snoozed past today. */
export function shouldOffer(review: YearReview | null, today: string): boolean {
  if (!journeyYear(today)) return false;
  if (!review) return true;
  if (review.status !== "started") return false;
  return !review.snoozed_until || review.snoozed_until <= today;
}

export interface JourneyState {
  year: number | null; closing: number | null; offer: boolean; review: YearReview | null;
  stats: YearStats | null; goals: Goal[]; doneThisYear: { id: string; title: string; pillar: Pillar }[];
  cameTrue: { id: string; title: string; pillar: Pillar }[];
  /** Last year's letter, once its day has come. */
  letter: { text: string; written: string; year: number } | null;
  northStar: string | null;
}

export async function journeyState(db: Db, today: string, timeZone: string, opts: { force?: boolean } = {}): Promise<JourneyState> {
  // Outside the window the journey still opens from Goals ("Plan your year"), for the current year.
  const year = journeyYear(today) ?? (opts.force ? Number(today.slice(0, 4)) : null);
  if (!year) return { year: null, closing: null, offer: false, review: null, stats: null, goals: [], doneThisYear: [], cameTrue: [], letter: null, northStar: null };
  const closing = year - 1;
  const from = `${closing}-01-01`, to = `${year}-01-01`;
  const [review, doneThisYear, cameTrue, last, stats, goals, season] = await Promise.all([
    safe(() => getReview(db, year), null),
    safe(() => db.query<{ id: string; title: string; pillar: Pillar }>(
      `select id, title, pillar from goals where status = 'done' and updated_at >= $1::date and updated_at < $2::date order by updated_at desc limit 12`, [from, to],
    ), []),
    safe(() => db.query<{ id: string; title: string; pillar: Pillar }>(
      `select id, title, pillar from board_cards where state = 'came_true' and came_true_at >= $1::date and came_true_at < $2::date order by came_true_at desc limit 12`, [from, to],
    ), []),
    safe(() => getReview(db, closing), null),
    yearStats(db, closing, timeZone),
    listGoals(db),
    safe(() => currentSeason(db), null),
  ]);
  const letter = last?.letter && (!last.letter_open_on || last.letter_open_on <= today)
    ? { text: last.letter, written: (last.finished_at ?? last.created_at).slice(0, 10), year: closing } : null;
  return {
    year, closing, offer: shouldOffer(review, today), review, stats, goals, doneThisYear, cameTrue, letter,
    northStar: season?.north_star ?? null,
  };
}

/** "Later" hides the pop-up until tomorrow; "skip" stops it for this year (the journey still opens from Goals). */
export async function snoozeJourney(db: Db, year: number, kind: "later" | "skip", today: string): Promise<YearReview> {
  const [row] = await db.query<YearReview>(
    `insert into year_reviews (year, status, snoozed_until) values ($1, $2, $3)
     on conflict (user_id, year) do update set
       status = case when year_reviews.status = 'done' then 'done' else excluded.status end,
       snoozed_until = excluded.snoozed_until, updated_at = now()
     returning *`,
    [year, kind === "skip" ? "skipped" : "started", kind === "later" ? addDays(today, 1) : null],
  );
  return row!;
}

export interface FinishGoal {
  /** An open goal they kept or levelled up: the same goal carries on (keep) or a new one grows from it (level up). */
  id?: string | null; builtOn?: string | null;
  pillar: Pillar; title: string; why?: string | null; measure?: string | null;
  milestones?: string[]; habit?: Habit | null; minimum?: string | null; failSafe?: FailSafe | null;
}

export interface FinishBody {
  finishKey: string; year: number;
  word?: string | null; northStar?: string | null; lookBack?: LookBack; letter?: string | null;
  /** What happens to each open goal that isn't carried on as a year goal. */
  closeGoals?: { id: string; status: "done" | "dropped" }[];
  goals: FinishGoal[];
}

export interface FinishResult {
  goals: { id: string; title: string; pillar: Pillar; habitItemId: string | null }[];
  closed: string[]; seasonId: string | null;
}

/** "Run 3 km" every Mon/Wed/Fri at 07:00 becomes a comeback rule. */
export function habitRepeat(h: Habit): Partial<Repeat> & { every: Repeat["every"] } {
  const on = h.every === "week" ? (h.on?.length ? h.on : (["mon", "wed", "fri"] as Weekday[])) : null;
  return { every: h.every, on, time: h.time ?? undefined, day_of_month: null };
}

/** Save the journey: closes and keeps goals, makes the year's goals with their plans and repeating actions, a new season and the review. */
export async function finishJourney(db: Db, b: FinishBody, ctx: { today: string; timeZone: string; now: Date }): Promise<FinishResult> {
  const existing = await getReview(db, b.year);
  if (existing?.status === "done" && existing.finish_key === b.finishKey && existing.result) return existing.result;

  const closed: string[] = [];
  for (const c of b.closeGoals ?? []) {
    try {
      await closeGoal(db, c.id, c.status, c.status === "dropped" ? `Let go in the ${b.year} reset` : undefined);
      closed.push(c.id);
    } catch { /* already gone */ }
  }

  const made: FinishResult["goals"] = [];
  const focused = new Set<Pillar>();
  const locked = new Map((await pathViews(db, { tz: ctx.timeZone, now: ctx.now })).map((p) => [p.goal.id, p.goal.due_date]));
  for (const g of b.goals.slice(0, 8)) {
    const title = g.title.trim();
    if (!title) continue;
    let goal = await upsertGoal(db, { id: g.id ?? undefined, pillar: g.pillar, title, why: g.why?.trim() || null, measure: g.measure?.trim() || null, due_date: (g.id && locked.get(g.id)) || `${b.year}-12-31` } as never);
    if (g.builtOn && g.builtOn !== goal.id) {
      try { await closeGoal(db, g.builtOn, "done"); closed.push(g.builtOn); } catch { /* already closed */ }
    }
    // The steady action is a real item that repeats, so it rings, shows on Today and can be ticked off.
    let habitItemId: string | null = null;
    // A goal that is already locked in has its daily step; a second repeating action would only double it.
    const habit = g.habit?.action?.trim() && !locked.has(goal.id) ? g.habit : null;
    if (habit) {
      const note = [g.minimum?.trim() ? `Bad day? Minimum: ${g.minimum.trim()}` : null, g.failSafe?.if && g.failSafe?.then ? `If ${g.failSafe.if}, then ${g.failSafe.then}.` : null].filter(Boolean).join("\n");
      // Placed around their other routines and work, in the part of the day they picked; never all at nine.
      const routine = await createRoutine(db, {
        title: habit.action, pillar: g.pillar, goalId: goal.id, notes: note || null, days: daysOf(habitRepeat(habit)),
        at: habit.time ?? null, part: habit.part ?? null, askWhen: true,
      }, { tz: ctx.timeZone, now: ctx.now });
      habitItemId = routine.item_id;
    }
    // Locked in: its milestones, small version and if-then are the promise, and only its own page changes them.
    const [row] = locked.has(goal.id) ? await db.query<Goal>(`update goals set year = $2, built_on = $3, updated_at = now() where id = $1 returning *`, [goal.id, b.year, g.builtOn ?? null]) : await db.query<Goal>(
      `update goals set year = $2, milestones = $3::jsonb, habit = $4::jsonb, minimum = $5, fail_safe = $6::jsonb, built_on = $7, updated_at = now()
       where id = $1 returning *`,
      [
        goal.id, b.year, JSON.stringify((g.milestones ?? []).map((m) => m.trim()).filter(Boolean).slice(0, 4)),
        habit ? JSON.stringify({ ...habit, action: habit.action.trim(), item_id: habitItemId }) : null,
        g.minimum?.trim() || null, g.failSafe?.if?.trim() && g.failSafe?.then?.trim() ? JSON.stringify({ if: g.failSafe.if.trim(), then: g.failSafe.then.trim() }) : null,
        g.builtOn ?? null,
      ],
    );
    goal = row ?? goal;
    // One focus per pillar: the first year goal in each pillar leads.
    if (!focused.has(g.pillar)) { await setFocus(db, goal.id); focused.add(g.pillar); }
    made.push({ id: goal.id, title: goal.title, pillar: goal.pillar, habitItemId });
  }

  // A fresh season: the year's line on top, pillars in the order they set goals, minimums as the bad-day floor.
  const prev = await currentSeason(db);
  const order = [...new Set([...b.goals.map((g) => g.pillar), ...(prev?.pillar_order ?? []), ...PILLARS])].slice(0, 4) as Pillar[];
  const minimums = b.goals.filter((g) => g.minimum?.trim()).slice(0, 3).map((g) => ({ title: g.minimum!.trim(), when: "daily", pillar: g.pillar }));
  const northStar = b.northStar?.trim() || (b.word?.trim() ? `${b.year}: ${b.word.trim()}` : null);
  const season = await saveSeason(db, {
    north_star: northStar ?? prev?.north_star ?? null, pillar_order: order,
    non_negotiables: minimums.length ? minimums : prev?.non_negotiables ?? [],
    set_on: ctx.today, review_on: addDays(ctx.today, 91),
  });

  const result: FinishResult = { goals: made, closed, seasonId: season?.id ?? null };
  await db.query(
    `insert into year_reviews (year, status, word, north_star, look_back, letter, letter_open_on, stats, finish_key, result, finished_at)
     values ($1, 'done', $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8, $9::jsonb, now())
     on conflict (user_id, year) do update set status = 'done', word = excluded.word, north_star = excluded.north_star,
       look_back = excluded.look_back, letter = excluded.letter, letter_open_on = excluded.letter_open_on, stats = excluded.stats,
       finish_key = excluded.finish_key, result = excluded.result, finished_at = now(), snoozed_until = null, updated_at = now()`,
    [
      b.year, b.word?.trim() || null, northStar, JSON.stringify(cleanLookBack(b.lookBack)), b.letter?.trim() || null,
      b.letter?.trim() ? `${b.year}-12-15` : null, JSON.stringify(await yearStats(db, b.year - 1, ctx.timeZone)),
      b.finishKey, JSON.stringify(result),
    ],
  );
  return result;
}

export function cleanLookBack(l: LookBack | undefined): LookBack {
  const list = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 6);
  return {
    rating: l?.rating != null ? Math.max(1, Math.min(10, Math.round(l.rating))) : null,
    wins: list(l?.wins), lessons: list(l?.lessons), leave: list(l?.leave), proud: l?.proud?.trim() || null,
  };
}

/** What happened with a goal they're carrying on, for Magnus to say what worked and what didn't. */
export interface GoalHistory {
  title: string; why: string | null; measure: string | null; progress: string | null; daysOpen: number;
  done: number; open: number; dropped: number; slipped: number; lastDoneOn: string | null;
  doneTitles: string[]; slippedTitles: string[];
  boardPlan: string | null; lastStep: string | null; checkLines: string[];
}

export async function goalHistory(db: Db, goalId: string, today: string): Promise<GoalHistory | null> {
  const [g] = await safe(() => db.query<Goal>(`select * from goals where id = $1`, [goalId]), [] as Goal[]);
  if (!g) return null;
  const counts = (await safe(() => db.query<{ done: number; open: number; dropped: number; slipped: number; last_done: string | null }>(
    `select count(*) filter (where status = 'done')::int as done,
            count(*) filter (where status in ('active','doing','paused'))::int as open,
            count(*) filter (where status = 'dropped')::int as dropped,
            count(*) filter (where status in ('active','doing','paused') and due_date < $2::date)::int as slipped,
            max(completed_at)::date::text as last_done
     from items where goal_id = $1`, [goalId, today]), []))[0];
  const titles = (sql: string) => safe(async () => (await db.query<{ title: string }>(sql, [goalId, today])).map((r) => r.title.slice(0, 100)), [] as string[]);
  const doneTitles = await titles(`select title from items where goal_id = $1 and status = 'done' and $2::date is not null order by completed_at desc nulls last limit 5`);
  const slippedTitles = await titles(`select title from items where goal_id = $1 and (status = 'dropped' or (status in ('active','doing','paused') and due_date < $2::date)) order by updated_at desc limit 5`);
  const [card] = await safe(() => db.query<{ woop: { obstacle?: string; plan?: string } | null; last_step: string | null }>(
    `select woop, last_step from board_cards where goal_id = $1 order by created_at desc limit 1`, [goalId]), []);
  const words = g.title.split(/\s+/).filter((w) => w.length > 3).slice(0, 3);
  const where = words.map((_, i) => "text ilike $" + String(i + 1)).join(" or ");
  const checkLines = words.length ? await safe(async () => (await db.query<{ text: string }>(
    `select text from goal_reviews where ${where} order by created_at desc limit 2`, words.map((w) => `%${w}%`),
  )).map((r) => r.text.slice(0, 400)), [] as string[]) : [];
  const progress = g.target != null && g.current != null ? `${g.current} of ${g.target}${g.unit ? ` ${g.unit}` : ""}` : null;
  return {
    title: g.title, why: g.why, measure: g.measure, progress,
    daysOpen: Math.max(0, Math.round((Date.parse(today) - Date.parse(g.created_at.slice(0, 10))) / 86_400_000)),
    done: counts?.done ?? 0, open: counts?.open ?? 0, dropped: counts?.dropped ?? 0, slipped: counts?.slipped ?? 0, lastDoneOn: counts?.last_done ?? null,
    doneTitles, slippedTitles,
    boardPlan: card?.woop?.plan ? `if ${card.woop.obstacle ?? "it slips"}, then ${card.woop.plan}` : null, lastStep: card?.last_step ?? null,
    checkLines,
  };
}

/** The history as lines for Magnus. */
export function describeHistory(h: GoalHistory): string[] {
  const out = [
    `last time the goal was: ${h.title}${h.measure ? ` (measure: ${h.measure})` : ""}, open ${h.daysOpen} days${h.progress ? `, progress ${h.progress}` : ""}`,
    `linked tasks: ${h.done} done, ${h.open} still open (${h.slipped} past their day), ${h.dropped} dropped${h.lastDoneOn ? `, last one done ${h.lastDoneOn}` : ""}`,
  ];
  if (h.doneTitles.length) out.push(`done: ${h.doneTitles.join("; ")}`);
  if (h.slippedTitles.length) out.push(`slipped or dropped: ${h.slippedTitles.join("; ")}`);
  if (h.boardPlan) out.push(`their if-then plan was: ${h.boardPlan}`);
  if (h.lastStep) out.push(`last step they logged: ${h.lastStep}`);
  for (const c of h.checkLines) out.push(`a goal check said: ${c}`);
  return out;
}
