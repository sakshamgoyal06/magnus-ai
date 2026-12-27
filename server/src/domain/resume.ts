import type { Db } from "../db/db.js";
import { rollModes } from "./modes.js";

/**
 * Bring paused items back when their trigger fires: a date reached, or a mode ended. A mode planned for today begins.
 * Person triggers ("when Aman replies") fire from chat, via resumeForPerson.
 * Runs every morning before the brief and whenever the app asks for Today.
 */
export async function runResumeTriggers(db: Db, today: string): Promise<string[]> {
  const [fromModes, rows] = await Promise.all([rollModes(db, today), db.query<{ id: string }>(
    `update items set status = case when progress is null then 'active' else 'doing' end,
       pause_reason = null, pause_note = null, resume_trigger = null, paused_at = null, updated_at = now()
     where status = 'paused' and deleted_at is null
       and resume_trigger->>'kind' = 'date' and (resume_trigger->>'on')::date <= $1::date
     returning id`,
    [today],
  )]);
  return [...fromModes, ...rows.map((r) => r.id)];
}

export async function resumeForPerson(db: Db, who: string): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `update items set status = case when progress is null then 'active' else 'doing' end,
       pause_reason = null, pause_note = null, resume_trigger = null, paused_at = null, updated_at = now()
     where status = 'paused' and deleted_at is null
       and resume_trigger->>'kind' = 'person' and lower(resume_trigger->>'who') = lower($1)
     returning id`,
    [who],
  );
  return rows.map((r) => r.id);
}
