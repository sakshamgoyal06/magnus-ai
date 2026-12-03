import { createHash } from "node:crypto";
import type { Journaler } from "./ai/journal.js";
import { scopedDb, type Db } from "./db/db.js";
import { weeklyReflection } from "./domain/journal.js";
import { runResumeTriggers } from "./domain/resume.js";
import { syncGmailSpends, type SpendReader } from "./domain/spends.js";
import { localDate } from "./domain/time.js";
import type { Google } from "./google/google.js";

/**
 * Background jobs, per user and in their own time zone. The server checks every 10 minutes;
 * job_runs keeps one row per user, job and day so each runs once. A failing user is logged and
 * skipped so they can't hold up anyone else.
 */
export interface JobDeps { journaler: Journaler; google: Google | null; mail: SpendReader | null }

export async function runAllJobs(root: Db, deps: JobDeps, now = new Date()) {
  const users = await root.query<{ id: string; time_zone: string }>(
    `select id, time_zone from users where status = 'active' order by created_at`,
  );
  for (const u of users) {
    try {
      await runUserJobs(root, u, deps, now);
    } catch (e) {
      console.error(`jobs failed for user ${u.id}`, e instanceof Error ? e.message : e);
    }
  }
}

export async function runUserJobs(root: Db, u: { id: string; time_zone: string }, deps: JobDeps, now: Date) {
  const db = scopedDb(root, u.id);
  const tz = u.time_zone || "Asia/Kolkata";
  const today = localDate(now, tz);
  const claim = async (job: string) =>
    (await db.query(`insert into job_runs (job, run_on) values ($1, $2) on conflict do nothing returning job`, [job, today])).length > 0;

  if (await claim("resume_triggers")) await runResumeTriggers(db, today);

  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(now));
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short" }).format(now);
  // Sunday evening (after 18:00 their time), once: a short note on the week's journal.
  if (weekday === "Sun" && hour >= 18 && (await claim("journal_weekly"))) await weeklyReflection(db, deps.journaler, today);

  // Spends from bank emails, hourly for people who allowed Gmail. Each user gets their own minute
  // in the hour, so a hundred people don't all hit Gmail at once.
  const g = deps.google?.withDb(db);
  if (g && now.getUTCMinutes() >= minuteFor(u.id) && (await g.status()).features.gmail && (await claim(`gmail_spends_${hour}`))) {
    await syncGmailSpends(db, g, deps.mail);
  }
}

/** 0–49: the latest a 10-minute tick can start inside the hour and still run. */
export function minuteFor(userId: string) {
  return createHash("sha256").update(userId).digest()[0] % 50;
}
