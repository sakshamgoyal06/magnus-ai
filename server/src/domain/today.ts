import type { Db } from "../db/db.js";
import { currentSeason, goalGap, listGoals } from "./goals.js";
import { activeMode, MODE_RULES, modeDays, mvdStreak, nextMode } from "./modes.js";
import { zonedInstant } from "./comebacks.js";
import { pathViews } from "./path.js";
import { runResumeTriggers } from "./resume.js";
import { daysBetween } from "./time.js";
import type { Item } from "./types.js";

export type DayMode = "push" | "steady" | "recover";

export function dayModeFor(score: number): DayMode {
  return score >= 75 ? "push" : score >= 50 ? "steady" : "recover";
}

/** The three-tap fallback when no score came in. */
export const TAP_SCORES = { good: 80, okay: 62, low: 40 } as const;

/** Take back scores the health app gave for these days (its plan was paused). A score they tapped themselves stays. */
export async function clearHealthScores(db: Db, days: string[]) {
  if (!days.length) return;
  await db.query(
    `update day_log set health_score = null, score_source = null, day_mode = null, updated_at = now()
     where day = any($1::date[]) and score_source = 'health_app'`,
    [days],
  );
}

export async function setHealthScore(db: Db, day: string, score: number, source: "tap" | "health_app") {
  const mode = dayModeFor(score);
  const [row] = await db.query(
    `insert into day_log (day, health_score, score_source, day_mode) values ($1,$2,$3,$4)
     on conflict (user_id, day) do update set health_score = excluded.health_score, score_source = excluded.score_source,
       day_mode = excluded.day_mode, updated_at = now()
     returning *`,
    [day, score, source, mode],
  );
  return row;
}

/**
 * Everything the Today tab shows, in one call. Resume triggers run first so items that came back
 * from a pause show up. After 3+ days away only today is shown: nothing overdue is counted, and
 * open todos older than the gap move quietly to Someday for the Sunday review. Not when a mode covered the
 * gap: coming back from a vacation, nothing disappears.
 *
 * While a quiet mode is on (vacation, sick), what slipped is only counted, and shown again when it ends.
 */
export async function buildToday(db: Db, today: string, timeZone = "Asia/Kolkata", now?: Date) {
  const [resumed, [meta]] = await Promise.all([
    runResumeTriggers(db, today),
    db.query<{ value: { day: string } }>(`select value from app_meta where key = 'last_open'`),
  ]);
  const lastOpen = meta?.value.day ?? null;
  const daysAway = lastOpen ? daysBetween(lastOpen, today) : 0;
  const comingBack = daysAway >= 3 && !(await modeDays(db, lastOpen!, today, timeZone)).size;
  if (comingBack) {
    await db.query(
      `update items set someday = true, updated_at = now()
       where deleted_at is null and status = 'active' and type in ('todo','follow_up') and due_date < $1`,
      [today],
    );
  }
  // Once a day: writing it on every open made screens loading together wait for each other's lock.
  if (lastOpen !== today) {
    await db.query(
      `insert into app_meta (key, value) values ('last_open', $1::jsonb)
       on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify({ day: today })],
    );
  }

  // Goals that are locked in, each with the step for today. First, because it may give their items a new title.
  const paths = await pathViews(db, { tz: timeZone, now: now ?? zonedInstant(today, "12:00", timeZone) });

  // Everything below only reads, so it goes out together (one round trip to the database).
  const [[log], mode, next, season, goals, streak, dueToday, overdue, focusItems, resumedItems] = await Promise.all([
  db.query<{ health_score: number | null; day_mode: DayMode | null; approved_at: string | null; plan: unknown }>(
    `select health_score, day_mode, approved_at, plan from day_log where day = $1`, [today],
  ),
  activeMode(db, today),
  nextMode(db, today),
  currentSeason(db),
  listGoals(db),
  mvdStreak(db, today),
  db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and not someday
       and ((due_date is not null and due_date <= $1) or (remind_at is not null and (remind_at at time zone $2)::date = $1::date))
       and type <> 'event'
     order by coalesce(remind_at, due_date::timestamptz)`,
    [today, timeZone],
  ),
  // Slipped: past their day and still open. Reminders whose time was an earlier day count too
  // (they used to drop off Today once the day passed). Shown on Catch up, never as a pile on Today.
  db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and not someday and type <> 'event'
       and coalesce(due_date, (remind_at at time zone $2)::date) < $1::date
     order by coalesce(due_date, (remind_at at time zone $2)::date) limit 100`,
    [today, timeZone],
  ),
  db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and not someday
       and goal_id in (select id from goals where status = 'focus')
       -- A repeat done today is still active, but it isn't the next step until its next time.
       and not (completed_at is not null and (completed_at at time zone $2)::date = $1::date
         and (remind_at is null or (remind_at at time zone $2)::date > $1::date))
     order by status desc, created_at limit 12`,
    [today, timeZone],
  ),
  resumed.length ? db.query<Item>(`select * from items where id = any($1)`, [resumed]) : Promise.resolve([] as Item[]),
  ]);
  const quiet = !!mode && MODE_RULES[mode.kind].quiet;
  const slipped = new Set(overdue.map((i) => i.id));
  const focus = goals.filter((g) => g.status === "focus");

  return {
    today,
    comingBack,
    daysAway,
    healthScore: log?.health_score ?? null,
    dayMode: log?.day_mode ?? null,
    planApprovedAt: log?.approved_at ?? null,
    mode: mode ? { ...mode, label: MODE_RULES[mode.kind].label } : null,
    /** A mode planned for later ("Vacation from Friday"). */
    nextMode: next ? { ...next, label: MODE_RULES[next.kind].label } : null,
    /** Slipped things a quiet mode is keeping off the screen. */
    waiting: quiet && !comingBack ? overdue.length : 0,
    mvdStreak: streak,
    northStar: season?.north_star ?? null,
    pillarOrder: season?.pillar_order ?? ["wealth", "health", "wisdom", "joy"],
    paths,
    focus: focus.map((g) => ({ ...g, gap: goalGap(g, today) })),
    // Max 4 on screen: one per pillar.
    focusItems: pickOnePerPillar(focusItems),
    due: comingBack ? dueToday.filter((i) => i.due_date === today || i.remind_at) : quiet ? dueToday.filter((i) => !slipped.has(i.id)) : dueToday,
    // After 3+ days away these were just moved to Someday, so there's nothing to catch up on.
    overdue: comingBack || quiet ? [] : overdue,
    // Items back from a pause show once, at most 3 at a time.
    resumed: resumedItems.slice(0, 3),
    setupDone: !!season,
  };
}

function pickOnePerPillar(items: Item[]): Item[] {
  const seen = new Set<string>();
  const out: Item[] = [];
  for (const i of items) {
    const key = i.pillar ?? "none";
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(i);
    if (out.length === 4) break;
  }
  return out;
}
