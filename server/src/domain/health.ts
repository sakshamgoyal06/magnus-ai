import type { Db } from "../db/db.js";
import { clearHealthScores, setHealthScore } from "./today.js";

/**
 * The health app link. Magnus Health (a separate app) serves a read-only 7-day summary at
 * GET /api/health/lifeos/summary for a `lifeos` token. Each person's token sits on their own
 * health_summaries row (HEALTH_APP_TOKEN is the owner's fallback). LifeOS fetches every 30 minutes, keeps
 * its own copy in health_summaries, gives Magnus a few lines of it in chat, and sets today's health
 * score from it. LifeOS never reads the health app's database and never writes to the health app.
 *
 * The shape is the health app's (src/healthApp/lifeosSummary.ts there); only what LifeOS reads is
 * typed here, and every field is treated as possibly missing.
 */
export const HEALTH_SUMMARY_VERSION = 1;
/** How old the copy may get before the jobs fetch a new one. */
export const HEALTH_REFRESH_MS = 30 * 60_000;
/** Older than this, Magnus is told the numbers may be out of date. */
const STALE_MS = 6 * 60 * 60_000;

export interface HealthDay {
  date: string;
  score?: number | null;
  onTrack?: boolean;
  flag?: "unlogged" | "partial" | "paused" | null;
  readings?: {
    steps?: number; walkMinutes?: number | null; activeKcal?: number | null; totalKcal?: number | null;
    sleepMinutes?: number | null; restingHr?: number | null; hrvMs?: number | null;
  };
  food?: { calories?: number; proteinG?: number; meals?: { slot: string; text: string; calories?: number; proteinG?: number }[] };
  checks?: { label: string; met: boolean; detail?: string }[];
  routine?: { label: string; state: string; detail?: string }[];
  workouts?: { title: string; durationMin?: number | null; prs?: number | null; exercises?: { name: string; sets?: number; top?: string | null }[] }[];
  activities?: { label: string; durationMin?: number; kcal?: number }[];
}

export interface HealthSummary {
  version: number;
  generatedAt?: string;
  today: string;
  status?: {
    score?: number; onTrack?: boolean; isTrainingDay?: boolean;
    week?: { onTrackDays?: number; goal?: number; mostMissed?: string | null };
    logging?: { lastLogDate?: string | null; daysSinceLog?: number | null } | null;
    pauses?: { scope: string; reason: string; note?: string | null; endDate: string }[];
    recentSkips?: { date: string; label: string; reason?: string | null }[];
  };
  targets?: { calories?: number | null; proteinG?: number | null; steps?: number; trainingDays?: number[] };
  routine?: { label: string; days: number[]; startTime?: string | null }[];
  body?: { latest?: { date: string; weightKg?: number | null; bodyFatPct?: number | null; waistCm?: number | null } | null; weights?: { date: string; weightKg: number }[] };
  goal?: { deadline: string; daysLeft: number; metrics?: { label: string; unit: string; latest?: number | null; target: number; pace: string }[] } | null;
  days?: HealthDay[];
}

export interface HealthLinkConfig {
  url: string;
  token: string;
}

export type FetchFn = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** One GET to the health app. Throws a short reason on any failure. */
export async function fetchHealthSummary(cfg: HealthLinkConfig, fetchFn: FetchFn = fetch, timeoutMs = 20_000): Promise<HealthSummary> {
  const base = cfg.url.replace(/\/+$/, "");
  const res = await fetchFn(`${base}/api/health/lifeos/summary`, {
    headers: { authorization: `Bearer ${cfg.token}`, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 401 || res.status === 403) throw new Error(`health app refused the token (${res.status})`);
  if (!res.ok) throw new Error(`health app answered ${res.status}`);
  const body = (await res.json()) as Partial<HealthSummary> | null;
  if (!body || typeof body !== "object" || typeof body.today !== "string" || typeof body.version !== "number") {
    throw new Error("health app sent something that isn't a summary");
  }
  if (body.version > HEALTH_SUMMARY_VERSION) {
    // Newer fields are fine; a removed or renamed one would be a new major version.
    console.warn(`health summary version ${body.version} is newer than ${HEALTH_SUMMARY_VERSION}`);
  }
  return body as HealthSummary;
}

/**
 * While the plan is paused the health app still sends a score, and it is 0. That means "not scored",
 * not "a bad day": read as 0 it made LifeOS plan low-energy days for as long as the pause lasted. So a
 * paused day has no score anywhere in LifeOS. Its steps, sleep and training stay.
 */
export function withoutPausedScores(s: HealthSummary): HealthSummary {
  const paused = new Set(pausedDays(s));
  if (!paused.size) return s;
  return {
    ...s,
    status: s.status && paused.has(s.today) ? { ...s.status, score: undefined, onTrack: undefined } : s.status,
    days: s.days?.map((d) => (paused.has(d.date) ? { ...d, score: null, onTrack: false } : d)),
  };
}

const pausedDays = (s: HealthSummary): string[] => (s.days ?? []).filter((d) => d.flag === "paused").map((d) => d.date);

/**
 * The kept copy, or null. Checks the table exists first: a request runs in one transaction, and a
 * failed select (health_link.sql not run yet) would abort the whole chat reply.
 */
export async function readHealthSummary(db: Db): Promise<{ summary: HealthSummary | null; fetchedAt: string | null; error: string | null } | null> {
  const [t] = await db.query<{ ok: boolean }>(`select to_regclass('public.health_summaries') is not null as ok`);
  if (!t?.ok) return null;
  const [row] = await db.query<{ summary: HealthSummary | null; fetched_at: string | null; error: string | null }>(
    `select summary, fetched_at::text, error from health_summaries`,
  );
  return row ? { summary: row.summary && withoutPausedScores(row.summary), fetchedAt: row.fetched_at, error: row.error } : null;
}

/**
 * The person's own health app token (health_summaries.token), or null. The table may not exist yet
 * (health_link.sql not run), so it is checked first.
 */
export async function healthToken(db: Db): Promise<string | null> {
  const [t] = await db.query<{ ok: boolean }>(
    `select exists (select 1 from information_schema.columns where table_name = 'health_summaries' and column_name = 'token') as ok`,
  );
  if (!t?.ok) return null;
  const [row] = await db.query<{ token: string | null }>(`select token from health_summaries`);
  return row?.token?.trim() || null;
}

/** Whether the copy is older than HEALTH_REFRESH_MS (or missing). */
export async function healthDue(db: Db, now = new Date()): Promise<boolean> {
  const [row] = await db.query<{ fetched_at: string | null; error_at: string | null }>(
    `select fetched_at::text, error_at::text from health_summaries`,
  );
  if (!row) return true;
  // After a failure, wait the same 30 minutes before trying again.
  const last = Math.max(row.fetched_at ? Date.parse(row.fetched_at) : 0, row.error_at ? Date.parse(row.error_at) : 0);
  return now.getTime() - last >= HEALTH_REFRESH_MS;
}

/**
 * Fetch, keep the copy, and set today's health score when the summary is for today. A failure is
 * kept (the old copy stays) and rethrown so the job logs it.
 */
export async function syncHealth(db: Db, cfg: HealthLinkConfig, today: string, fetchFn: FetchFn = fetch): Promise<HealthSummary> {
  let summary: HealthSummary;
  try {
    summary = await fetchHealthSummary(cfg, fetchFn);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await db.query(
      `insert into health_summaries (error, error_at) values ($1, now())
       on conflict (user_id) do update set error = excluded.error, error_at = now(), updated_at = now()`,
      [msg],
    );
    throw e;
  }
  await db.query(
    `insert into health_summaries (summary, fetched_at) values ($1::jsonb, now())
     on conflict (user_id) do update set summary = excluded.summary, fetched_at = now(), error = null, error_at = null, updated_at = now()`,
    // JSON text, like every jsonb parameter (db.ts).
    [JSON.stringify(summary)],
  );
  // A score saved before the pause was noticed goes too, so the day stops counting as a low one.
  await clearHealthScores(db, pausedDays(summary));
  const score = withoutPausedScores(summary).status?.score;
  if (summary.today === today && typeof score === "number" && Number.isFinite(score)) {
    await setHealthScore(db, today, Math.max(0, Math.min(100, Math.round(score))), "health_app");
  }
  return summary;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function hm(minutes: number): string {
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

function dayLine(d: HealthDay, isToday: boolean): string {
  const parts: string[] = [];
  const r = d.readings ?? {};
  if (d.score != null && d.flag !== "paused") parts.push(`score ${d.score}${d.onTrack ? " (on track)" : ""}`);
  if (r.steps) parts.push(`${r.steps.toLocaleString("en-IN")} steps`);
  if (r.sleepMinutes) parts.push(`slept ${hm(r.sleepMinutes)}`);
  if (r.restingHr) parts.push(`resting HR ${r.restingHr}`);
  if (r.hrvMs) parts.push(`HRV ${r.hrvMs} ms`);
  if (d.flag === "paused") parts.push("plan paused");
  else if (d.flag === "unlogged") parts.push("no food logged");
  else if (d.food?.calories) parts.push(`${d.food.calories} kcal, ${d.food.proteinG ?? 0} g protein${d.flag === "partial" ? " (partly logged)" : ""}`);
  const meals = (d.food?.meals ?? []).map((m) => `${m.slot}: ${m.text}`).join("; ");
  if (meals && isToday) parts.push(`ate ${meals}`.slice(0, 400));
  for (const w of d.workouts ?? []) {
    const ex = (w.exercises ?? []).map((e) => (e.top ? `${e.name} ${e.top}` : e.name)).slice(0, 6).join(", ");
    parts.push(`trained "${w.title}"${w.durationMin ? ` ${w.durationMin} min` : ""}${w.prs ? `, ${w.prs} PR` : ""}${ex ? ` (${ex})` : ""}`);
  }
  for (const a of d.activities ?? []) parts.push(`${a.label}${a.durationMin ? ` ${a.durationMin} min` : ""}`);
  const missed = (d.checks ?? []).filter((c) => !c.met).map((c) => c.label);
  if (missed.length && d.flag !== "unlogged" && d.flag !== "paused") parts.push(`missed ${missed.join(", ")}`);
  return parts.join(", ") || "nothing recorded";
}

/**
 * A few lines for Magnus: today in detail, the week in one line a day, body and goal. Kept short so
 * an everyday message stays cheap. Null when there is no copy yet.
 */
export function describeHealth(s: HealthSummary | null, fetchedAt: string | null, now = new Date()): string | null {
  if (!s) return null;
  const out: string[] = [];
  const age = fetchedAt ? now.getTime() - Date.parse(fetchedAt) : Infinity;
  out.push(`From their Magnus Health app (read-only${age > STALE_MS ? `, last synced ${fetchedAt?.slice(0, 16).replace("T", " ")} UTC, may be out of date` : ""}). Use it when they ask about health, training or food, or to plan their day; don't recite it unprompted. Never give diet, training or medical advice; that's the health app's coach.`);
  const st = s.status ?? {};
  const paused = s.days?.some((d) => d.date === s.today && d.flag === "paused") ?? false;
  const head: string[] = [];
  if (paused) head.push("their health plan is paused, so there is no score today (not a low one)");
  else if (typeof st.score === "number") head.push(`today's health score ${st.score}/100${st.onTrack ? ", on track" : ""}`);
  if (st.isTrainingDay != null) head.push(st.isTrainingDay ? "a training day" : "a rest day");
  if (st.week?.onTrackDays != null) head.push(`${st.week.onTrackDays} of ${st.week.goal ?? 7} on-track days this week${st.week.mostMissed ? ` (most missed: ${st.week.mostMissed})` : ""}`);
  if (st.logging?.daysSinceLog && !paused) head.push(`no food logged for ${st.logging.daysSinceLog} day${st.logging.daysSinceLog === 1 ? "" : "s"} (last ${st.logging.lastLogDate})`);
  if (head.length) out.push(`Status: ${head.join("; ")}.`);
  const t = s.targets;
  if (t) {
    const tt = [t.calories ? `${t.calories} kcal` : null, t.proteinG ? `${t.proteinG} g protein` : null, t.steps ? `${t.steps} steps` : null].filter(Boolean);
    if (tt.length) out.push(`Daily targets: ${tt.join(", ")}.`);
  }
  if (s.routine?.length) {
    out.push(`Weekly routine: ${s.routine.map((i) => `${i.label} ${i.days.map((d) => WEEKDAYS[d]).join("/")}${i.startTime ? ` ${i.startTime}` : ""}`).join("; ")}.`);
  }
  for (const p of st.pauses ?? []) out.push(`Paused (${p.scope}): ${p.reason}${p.note ? `, ${p.note}` : ""} until ${p.endDate}.`);
  const days = s.days ?? [];
  if (days.length) {
    out.push("Last 7 days (oldest first):");
    for (const d of days) out.push(`- ${d.date}${d.date === s.today ? " (today)" : ""}: ${dayLine(d, d.date === s.today)}`);
  }
  const today = days.find((d) => d.date === s.today);
  const routineToday = (today?.routine ?? []).map((i) => `${i.label} ${i.state}${i.detail ? ` (${i.detail})` : ""}`);
  if (routineToday.length) out.push(`Today's routine: ${routineToday.join("; ")}.`);
  const skips = (st.recentSkips ?? []).slice(0, 4).map((k) => `${k.date} ${k.label}${k.reason ? ` (${k.reason})` : ""}`);
  if (skips.length) out.push(`Skipped this week: ${skips.join("; ")}.`);
  const b = s.body?.latest;
  if (b?.weightKg != null) {
    const first = s.body?.weights?.[0];
    out.push(`Weight ${b.weightKg} kg on ${b.date}${first && first.date !== b.date ? ` (was ${first.weightKg} kg on ${first.date})` : ""}${b.bodyFatPct != null ? `, body fat ${b.bodyFatPct}%` : ""}.`);
  }
  if (s.goal) {
    const m = (s.goal.metrics ?? []).map((x) => `${x.label} ${x.latest ?? "?"} → ${x.target} ${x.unit} (${x.pace.replace(/_/g, " ")})`).join("; ");
    out.push(`Health goal by ${s.goal.deadline} (${s.goal.daysLeft} days left)${m ? `: ${m}` : ""}.`);
  }
  return out.join("\n");
}
