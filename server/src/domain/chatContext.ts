import type { Db } from "../db/db.js";
import { claimsSave, NOTHING_SAVED, readReply } from "../ai/receipts.js";
import { latestReview } from "./goalReview.js";
import { openBringUps } from "./comebacks.js";
import { describeProfile, listProfile, type ProfileNote } from "./profile.js";
import { describeHealth, readHealthSummary } from "./health.js";
import { describePath, pathViews } from "./path.js";
import { addDays, localDate } from "./time.js";

/**
 * What Magnus knows about the person when he talks to them: the last few chat turns, recent
 * journal entries, what is weighing on them, what is coming up, and their goals. Kept small
 * (a few hundred tokens) so an everyday message stays a cheap Haiku call.
 */
export interface ChatTurn {
  /** What the person said (typed, spoken or shared). */
  said: string;
  /** What Magnus answered, in his words only. Empty when the answer was just the cards. */
  answered: string;
  /** What the message really saved, from its cards. */
  saved?: string[];
  /** The reply said it filed something, but nothing was saved. */
  unsaved?: boolean;
}

export interface ChatContext {
  turns: ChatTurn[];
  journal: { day: string; summary: string; mood: number | null }[];
  /** Moments they kept in the last week, in their words. */
  moments?: { day: string; text: string; photos: number }[];
  threads: { title: string; kind: string; status: string; days: number }[];
  upcoming: { when: string; type: string; title: string }[];
  /** The phone's calendar for the coming days as lines (phoneCalendar.ts), when the app sent it. */
  phone?: string[];
  goals: {
    id?: string; pillar: string; title: string; status: string; why?: string | null; measure?: string | null;
    /** Open items linked to the goal. Empty means it has no next step. */
    steps?: string[];
    /** Locked in with a path: where it stands, in a line. */
    path?: string | null;
  }[];
  /** The last goal check, if it was in the last few days, so a reply to it makes sense. */
  review?: { run_on: string; text: string } | null;
  northStar: string | null;
  /** Their own answers from onboarding/Profile: about them, and per pillar where they are and what matters. */
  profile: ProfileNote[];
  name?: string | null;
  /** "Next time I see X" things still open, so Magnus can mention them when X comes up. */
  bringUps?: { person: string; title: string }[];
  /** Their Magnus Health app's last 7 days as a few lines (health.ts), when the link is set up. */
  health?: string | null;
}

const TURN_HOURS = 24;
const MAX_TURNS = 8;

export async function chatContext(db: Db, opts: { today: string; timeZone: string; excludeCaptureId?: string; now?: Date }): Promise<ChatContext> {
  // Every read here is independent, so they go out together: on the server they share one
  // connection and are pipelined, which costs one round trip to the database instead of a dozen.
  const [caps, journal, moments, threads, rows, goalRows, last, seasons, mes, bringUpRows, profile] = await Promise.all([
  db.query<{ text: string | null; transcript: string | null; shared_url: string | null; reply: string | null; app_said?: string | null; cards: { kind: string; item?: { type: string; title: string }; spend?: { amount: number; merchant: string | null }; outcome?: string }[] | null }>(
    `select text, transcript, shared_url, reply, result -> 'cards' as cards, result ->> 'appSaid' as app_said from captures
     where status = 'processed' and undone_at is null and captured_at > now() - ($1 || ' hours')::interval
       and ($2::uuid is null or id <> $2::uuid)
     order by captured_at desc limit $3`,
    [String(TURN_HOURS), opts.excludeCaptureId ?? null, MAX_TURNS],
  ),
  db.query<{ day: string; summary: string; mood: number | null }>(
    `select entry_date::text as day, coalesce(summary, left(coalesce(original_text, transcript), 240)) as summary, mood
     from journal_entries where entry_date >= $1::date and kind <> 'mood'
       and coalesce(summary, original_text, transcript) is not null
     order by captured_at desc limit 6`,
    [addDays(opts.today, -7)],
  ),
  db.query<{ created_at: string; text: string; photos: number }>(
    `select i.created_at, left(coalesce(nullif(i.original_text, ''), i.title), 200) as text, coalesce(jsonb_array_length(nullif(to_jsonb(i) -> 'photos', 'null'::jsonb)), 0) as photos
     from items i where i.deleted_at is null and i.type = 'moment' and i.created_at > $1::date
       -- Words that are in the journal too are already above.
       and not exists (select 1 from journal_entries e where e.created_at > $1::date - 1 and i.original_text <> '' and position(lower(i.original_text) in lower(coalesce(e.original_text, e.transcript, ''))) > 0)
     order by i.created_at desc limit 8`,
    [addDays(opts.today, -7)],
  ),
  db.query<{ title: string; kind: string; status: string; days: number }>(
    `select title, kind, status, ($1::date - first_seen)::int as days from journal_threads
     where merged_into is null and status <> 'solved' order by last_seen desc limit 6`,
    [opts.today],
  ),
  db.query<{ at: string | null; due_date: string | null; type: string; title: string }>(
    `select coalesce(event_start, remind_at) as at, due_date, type, title
     from items where deleted_at is null and status in ('active','doing')
       and (coalesce(event_start, remind_at) between $1::date - interval '1 day' and $2::date + interval '1 day'
            or due_date between $1::date and $2::date)
     order by coalesce(event_start, remind_at, due_date::timestamptz) limit 20`,
    [opts.today, addDays(opts.today, 7)],
  ),
  db.query<{ id: string; pillar: string; title: string; status: string; why: string | null; measure: string | null }>(
    `select id, pillar, title, status, why, measure from goals where status in ('focus','waiting') order by (status = 'focus') desc, updated_at desc limit 8`,
  ),
  latestReview(db),
  db.query<{ north_star: string | null }>(`select north_star from seasons order by created_at desc limit 1`),
  db.query<{ name: string | null }>(`select name from users where id = lifeos_uid()`),
  openBringUps(db),
  listProfile(db),
  ]);
  const turns = caps.reverse().map((c) => {
    const said = [c.text, c.transcript, c.shared_url].filter(Boolean).join("\n") || "(a photo)";
    const filed = (c.cards ?? []).map((k) =>
      k.item ? `${k.item.type} "${k.item.title}"` : k.spend ? `spend ${k.outcome ?? ""} ₹${k.spend.amount} ${k.spend.merchant ?? ""}`.trim() : null,
    ).filter((f): f is string => !!f);
    // The app's own "nothing was saved" line is told as an app note too, never as his words.
    const reply = readReply(c.reply?.replace(NOTHING_SAVED, "").replace(c.app_said ?? "", "").trim() || null);
    return {
      said: said.slice(0, 1500), answered: (reply.text ?? "").slice(0, 1500),
      ...(filed.length ? { saved: filed.slice(0, 30) } : !c.cards?.length && (reply.written || claimsSave(reply.text)) ? { unsaved: true } : {}),
    };
  });

  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: opts.timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  const upcoming = rows
    .filter((r) => !r.at || (localDate(new Date(r.at), opts.timeZone) >= opts.today && localDate(new Date(r.at), opts.timeZone) <= addDays(opts.today, 7)))
    .slice(0, 15)
    .map((r) => ({ when: r.at ? fmt.format(new Date(r.at)) : `${r.due_date} (due)`, type: r.type, title: r.title }));

  const stepRows = goalRows.length
    ? await db.query<{ goal_id: string; title: string; due_date: string | null }>(
        `select goal_id, title, due_date::text from items where deleted_at is null and status in ('active','doing')
           and goal_id = any($1::uuid[]) order by due_date nulls last, created_at limit 40`,
        [goalRows.map((g) => g.id)],
      )
    : [];
  const paths = goalRows.length ? await pathViews(db, { tz: opts.timeZone, now: opts.now ?? new Date() }, { sync: false }).catch(() => []) : [];
  const pathOf = (id: string) => { const v = paths.find((p) => p.goal.id === id); return v ? describePath(v) : null; };
  const goals = goalRows.map((g) => ({
    ...g, path: pathOf(g.id),
    steps: stepRows.filter((s) => s.goal_id === g.id).slice(0, 4).map((s) => `${s.title}${s.due_date ? ` (due ${s.due_date})` : ""}`),
  }));
  const review = last && last.run_on >= addDays(opts.today, -4) ? { run_on: last.run_on, text: last.text.slice(0, 2000) } : null;
  const [season] = seasons;
  const [me] = mes;
  const bringUps = bringUpRows.map((b) => ({ person: b.person, title: b.title }));
  // health_link.sql not run yet, or no copy: just no health lines.
  const h = await readHealthSummary(db).catch(() => null);
  const health = h ? describeHealth(h.summary, h.fetchedAt) : null;
  return { name: me?.name ?? null, bringUps, health, turns, journal, moments: moments.map((m) => ({ day: localDate(new Date(m.created_at), opts.timeZone), text: m.text, photos: m.photos })), threads, upcoming, goals, review, northStar: season?.north_star ?? null, profile };
}

/** The context as plain lines for the system prompt. Empty sections are left out. */
export function describeContext(c: ChatContext): string {
  const out: string[] = [];
  const profile = describeProfile(c.profile ?? []);
  if (profile) out.push(profile);
  if (c.northStar) out.push(`Their north star this season: ${c.northStar}`);
  if (c.goals.length) {
    out.push("Goals (id in brackets, for save_item goal_id):");
    for (const g of c.goals) {
      out.push(`- ${g.pillar}: ${g.title}${g.status === "focus" ? " (focus)" : ""}${g.why ? `, because ${g.why}` : ""}${g.measure ? `, measured by ${g.measure}` : ""}${g.id ? ` [${g.id}]` : ""}`);
      if (g.path) out.push(`  ${g.path}`);
      if (g.steps) out.push(`  next steps: ${g.steps.length ? g.steps.join("; ") : "NONE YET"}`);
    }
  }
  if (c.review) out.push(`Your last goal check (${c.review.run_on}), which they may be replying to:`, c.review.text);
  if (c.bringUps?.length) {
    out.push("To bring up next time they see or talk to someone (if they mention that person, remind them in a line):",
      ...c.bringUps.slice(0, 12).map((b) => `- ${b.person}: ${b.title}`));
  }
  if (c.health) out.push(c.health);
  if (c.upcoming.length) out.push("Coming up (next 7 days):", ...c.upcoming.map((u) => `- ${u.when} · ${u.type} · ${u.title}`));
  if (c.phone?.length) out.push(...c.phone);
  if (c.threads.length) {
    out.push("On their mind (from the journal):", ...c.threads.map((t) => `- ${t.title} (${t.kind}, ${t.status}, ${t.days} days)`));
  }
  if (c.journal.length) {
    out.push("Recent journal entries:", ...c.journal.map((j) => `- ${j.day}${j.mood != null ? ` (mood ${j.mood})` : ""}: ${j.summary}`));
  }
  if (c.moments?.length) {
    out.push("Moments they kept this week (their words):", ...c.moments.map((m) => `- ${m.day}: ${m.text}${m.photos ? ` [${m.photos} photo${m.photos === 1 ? "" : "s"}]` : ""}`));
  }
  return out.join("\n");
}
