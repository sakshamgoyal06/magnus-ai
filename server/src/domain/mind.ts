import type { Db } from "../db/db.js";
import { addDays, localDate } from "./time.js";
import type { Item } from "./types.js";

/**
 * "On my mind": everything open that you'd otherwise have to remember, grouped by when it comes
 * back. If it's here, LifeOS holds it; if it has no way back, it says so, so you can give it one.
 * List entries (films, books, places) and kept things (memories, principles) aren't obligations,
 * so they stay on their lists unless you parked them for someday.
 */

export const MIND_TYPES = ["todo", "reminder", "event", "follow_up", "decision", "waiting_on", "question", "shopping", "idea"] as const;

export type MindGroupKey = "overdue" | "today" | "week" | "later" | "person" | "waiting" | "someday" | "no_way_back";

export const MIND_GROUPS: { key: MindGroupKey; title: string; line: string }[] = [
  { key: "overdue", title: "Slipped", line: "Past their day. Done, push or let go." },
  { key: "today", title: "Today", line: "" },
  { key: "week", title: "This week", line: "" },
  { key: "later", title: "Later", line: "" },
  { key: "person", title: "When you see them", line: "Comes back when you talk about them." },
  { key: "waiting", title: "Waiting on others", line: "Not yours to do right now." },
  { key: "someday", title: "Someday", line: "Parked on purpose." },
  { key: "no_way_back", title: "No way back yet", line: "These won't come back on their own. Give each a when." },
];

export interface MindItem extends Item {
  /** The day it comes back, if it has one. */
  back_on: string | null;
  /** The person it comes back with, for "when you see them". */
  back_with: string | null;
  group: MindGroupKey;
}

export interface MindView {
  today: string;
  total: number;
  groups: { key: MindGroupKey; title: string; line: string; items: MindItem[] }[];
}

/** Where one open item sits. Exported for tests. */
export function placeOnMind(i: Item, today: string, timeZone: string, now: Date): { group: MindGroupKey; back_on: string | null; back_with: string | null } | null {
  const day = (ts: string | null) => (ts ? localDate(new Date(ts), timeZone) : null);
  if (i.status === "paused" && i.resume_trigger) {
    const r = i.resume_trigger;
    if (r.kind === "date") return { group: bucket(r.on, today), back_on: r.on, back_with: null };
    if (r.kind === "person") return { group: "person", back_on: null, back_with: r.who };
    return { group: "later", back_on: null, back_with: null };
  }
  if (i.someday) return { group: "someday", back_on: null, back_with: null };
  if (i.type === "event" && i.event_start) {
    const end = i.event_end ?? i.event_start;
    // A finished event isn't on your mind any more.
    if (new Date(end) < now) return null;
  }
  const dates = [i.due_date, day(i.remind_at), day(i.event_start)].filter((d): d is string => !!d).sort();
  const back = dates[0] ?? null;
  if (back) return { group: bucket(back, today), back_on: back, back_with: null };
  if (i.type === "waiting_on" || i.pause_reason === "waiting_on_someone") return { group: "waiting", back_on: null, back_with: null };
  return { group: "no_way_back", back_on: null, back_with: null };
}

function bucket(day: string, today: string): MindGroupKey {
  if (day < today) return "overdue";
  if (day === today) return "today";
  if (day <= addDays(today, 7)) return "week";
  return "later";
}

export async function onMyMind(db: Db, opts: { today: string; timeZone: string; now: Date }): Promise<MindView> {
  const rows = await db.query<Item>(
    `select * from items
     where deleted_at is null and parent_id is null and status in ('active','doing','paused')
       and (type = any($1::text[]) or someday)
       and not (type = 'idea' and list is not null and not someday)
       and not (type = 'event' and coalesce(event_end, event_start) < $2::timestamptz - interval '1 day')
     order by coalesce(due_date::timestamptz, remind_at, event_start), created_at
     limit 400`,
    [[...MIND_TYPES], opts.now.toISOString()],
  );
  const placed: MindItem[] = [];
  for (const i of rows) {
    const p = placeOnMind(i, opts.today, opts.timeZone, opts.now);
    if (p) placed.push({ ...i, ...p });
  }
  const byDay = (a: MindItem, b: MindItem) => (a.back_on ?? "9999").localeCompare(b.back_on ?? "9999");
  const groups = MIND_GROUPS.map((g) => ({ ...g, items: placed.filter((i) => i.group === g.key).sort(byDay) })).filter((g) => g.items.length);
  return { today: opts.today, total: placed.length, groups };
}
