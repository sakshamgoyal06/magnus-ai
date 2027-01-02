import { ringFromPlan } from "./domain/planner.js";
import { createHash } from "node:crypto";
import type { Journaler } from "./ai/journal.js";
import { scopedDb, type Db } from "./db/db.js";
import { REVIEW_FROM_HOUR, REVIEW_UNTIL_HOUR, reviewDue, runGoalReview, type Reviewer } from "./domain/goalReview.js";
import { retryUnread } from "./domain/journal.js";
import { weekToWrite, writeWeek } from "./domain/weekBook.js";
import { nightlySweep, rollOver } from "./domain/comebacks.js";
import { runResumeTriggers } from "./domain/resume.js";
import { checkGmail, checkNewSpends } from "./domain/moneyAlerts.js";
import { syncGmailSpends, type SpendReader } from "./domain/spends.js";
import { localDate } from "./domain/time.js";
import { logsFromHealth } from "./domain/goalResults.js";
import { healthDue, healthToken, syncHealth, type FetchFn } from "./domain/health.js";
import { pruneLog, tagOpenItems, weeklyTasteSummary, type WhatNowWriter } from "./domain/pickNow.js";
import type { Google } from "./google/google.js";

/**
 * Background jobs, per user and in their own time zone. The server checks every 10 minutes;
 * job_runs keeps one row per user, job and day so each runs once. A failing user is logged and
 * skipped so they can't hold up anyone else.
 */
export interface JobDeps {
  journaler: Journaler; google: Google | null; mail: SpendReader | null;
  /** Goal check: every reviewEveryDays days (LIFEOS_REVIEW_EVERY_DAYS; 0 turns it off). */
  reviewer?: Reviewer | null; reviewEveryDays?: number;
  /** What now: hourly tags for untagged open tasks, a daily prune, the Sunday taste summary. */
  whatNow?: WhatNowWriter | null;
  /**
   * The Magnus Health link: each person's 7-day health summary, every 30 minutes, with their own token
   * (health_summaries.token). ownerToken (HEALTH_APP_TOKEN) is used for the owner when they have none.
   */
  health?: { url: string; ownerToken?: string | null; fetchFn?: FetchFn } | null;
}

export async function runAllJobs(root: Db, deps: JobDeps, now = new Date()) {
  const users = await root.query<{ id: string; time_zone: string; is_owner: boolean }>(
    `select id, time_zone, is_owner from users where status = 'active' order by created_at`,
  );
  for (const u of users) {
    try {
      await runUserJobs(root, u, deps, now);
    } catch (e) {
      console.error(`jobs failed for user ${u.id}`, e instanceof Error ? e.message : e);
    }
  }
}

export async function runUserJobs(root: Db, u: { id: string; time_zone: string; is_owner?: boolean }, deps: JobDeps, now: Date) {
  const db = scopedDb(root, u.id);
  const tz = u.time_zone || "Asia/Kolkata";
  const today = localDate(now, tz);
  const claim = async (job: string) =>
    (await db.query(`insert into job_runs (job, run_on) values ($1, $2) on conflict do nothing returning job`, [job, today])).length > 0;

  if (await claim("resume_triggers")) await runResumeTriggers(db, today);

  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(now));
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short" }).format(now);
  // Journal entries Claude couldn't read at the time, hourly, a few at a go.
  if (await claim(`journal_unread_${hour}`)) await retryUnread({ db, journaler: deps.journaler, transcriber: null, timeZone: tz, now: () => now });

  // The week's page, once Sunday is closed, or on Monday when it wasn't. After the unread entries, so their
  // words are in it. If Claude can't be reached it tries again in a few hours.
  try {
    const sunday = await weekToWrite(db, now, tz);
    if (sunday && (await claim(`journal_week_${Math.floor(hour / 3)}`))) await writeWeek(db, deps.journaler, sunday, { tz, now });
  } catch (e) {
    console.error("week page", e instanceof Error ? e.message : e);
  }

  // Goal check every few days, in the day (9:00–21:00 their time). Claimed per day, so a failed
  // model call isn't retried every 10 minutes; it tries again tomorrow.
  const every = deps.reviewEveryDays ?? 0;
  if (deps.reviewer && every > 0 && hour >= REVIEW_FROM_HOUR && hour < REVIEW_UNTIL_HOUR
    && (await reviewDue(db, today, every)) && (await claim("goal_review"))) {
    await runGoalReview(db, deps.reviewer, { today, timeZone: tz, windowDays: every });
  }

  // What now. Tags for open tasks that have no size or needs yet (new installs backfill this way, 30 an
  // hour); old pick log rows go after 90 days; Sunday evening, the week's taps in plain words.
  if (await claim("whatnow_prune")) await pruneLog(db);
  if (deps.whatNow) {
    if (hour >= 6 && (await claim(`whatnow_tag_${hour}`))) await tagOpenItems(db, deps.whatNow, today);
    if (weekday === "Sun" && hour >= 19 && (await claim("whatnow_profile"))) await weeklyTasteSummary(db, deps.whatNow, today);
  }

  // Repeats from late last night that nobody ticked move on to their next time.
  if (hour >= ROLL_OVER_HOUR && hour < COMEBACK_SWEEP_HOUR && (await claim("comeback_rollover"))) {
    await rollOver(db, today, tz);
    // A day they locked in last night: its routines ring when the plan says.
    await ringFromPlan(db, today, { tz, now });
  }

  // Comebacks: late evening, repeats that went by move on, untapped pings count as missed, and
  // tomorrow's pings and brief are planned (the phone picks them up on its next sync).
  if (hour >= COMEBACK_SWEEP_HOUR && (await claim("comeback_sweep"))) await nightlySweep(db, today, tz, now);

  // Spends from bank emails, hourly for people who allowed Gmail. Each user gets their own minute
  // in the hour, so a hundred people don't all hit Gmail at once.
  // Code only (no Claude, no AI cost): emails the code can't read wait for "Let Claude read these".
  // Right after, new big or unusual spends become alerts the phone picks up. Gmail's own health (a
  // sign-in Google ended, or no bank email for 2 days) is checked every hour too, so a stop is never silent.
  const g = deps.google?.withDb(db);
  if (g && now.getUTCMinutes() >= minuteFor(u.id) && (await claim(`gmail_health_${hour}`))) {
    await checkGmail(db, g, now).catch((e) => console.error("gmail health", e instanceof Error ? e.message : e));
  }
  if (g && now.getUTCMinutes() >= minuteFor(u.id) && (await g.status()).features.gmail
    && (await g.resource("gmail.spends.mode")) !== "tap" && (await claim(`gmail_spends_${hour}`))) {
    const r = await syncGmailSpends(db, g, null);
    await checkNewSpends(db, r.newIds ?? []);
  }

  // Magnus Health: the person's 7-day summary (training, food, readings, score), read-only, every 30
  // minutes, with their own token; people without one are skipped. Last, and on its own catch, so a
  // health app outage (or the SQL not run yet) never stops the jobs above.
  if (deps.health) {
    try {
      const token = (await healthToken(db)) ?? (u.is_owner ? deps.health.ownerToken ?? null : null);
      if (token && (await healthDue(db, now))) {
        const summary = await syncHealth(db, { url: deps.health.url, token }, today, deps.health.fetchFn);
        // Weigh-ins and workouts move the goals that are measured by them.
        await logsFromHealth(db, summary, { tz, now });
      }
    } catch (e) {
      console.error("health sync", e instanceof Error ? e.message : e);
    }
  }
}

export const COMEBACK_SWEEP_HOUR = 22;
/** Before this, ticking last night's routine still counts for last night. */
export const ROLL_OVER_HOUR = 4;

/** 0–49: the latest a 10-minute tick can start inside the hour and still run. */
export function minuteFor(userId: string) {
  return createHash("sha256").update(userId).digest()[0] % 50;
}
