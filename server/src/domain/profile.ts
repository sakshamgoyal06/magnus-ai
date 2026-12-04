import type { Db } from "../db/db.js";

export const PROFILE_TOPICS = ["about", "health", "wealth", "wisdom", "joy"] as const;
export type ProfileTopic = (typeof PROFILE_TOPICS)[number];

/** One answer set: "about" uses know only; a pillar uses all three. */
export interface ProfileNote {
  topic: ProfileTopic;
  now_text: string | null;
  matters: string | null;
  know: string | null;
  updated_at: string;
}

const MAX = 1500;
const clip = (s: string | null | undefined) => {
  const v = s?.trim();
  return v ? v.slice(0, MAX) : null;
};

export async function listProfile(db: Db): Promise<ProfileNote[]> {
  // Before the profile migration is applied, Magnus still works, just without these notes. (A failed
  // query would abort the request's transaction, so check first rather than catch.)
  const [t] = await db.query<{ ok: boolean }>(`select to_regclass('public.profile_notes') is not null as ok`);
  if (!t?.ok) return [];
  return db.query<ProfileNote>(`select topic, now_text, matters, know, updated_at from profile_notes order by topic`);
}

export async function saveProfile(
  db: Db, notes: { topic: ProfileTopic; now_text?: string | null; matters?: string | null; know?: string | null }[],
): Promise<ProfileNote[]> {
  for (const n of notes) {
    await db.query(
      `insert into profile_notes (topic, now_text, matters, know, updated_at) values ($1,$2,$3,$4, now())
       on conflict (user_id, topic) do update set now_text = excluded.now_text, matters = excluded.matters,
         know = excluded.know, updated_at = now()`,
      [n.topic, clip(n.now_text), clip(n.matters), clip(n.know)],
    );
  }
  return listProfile(db);
}

const LABEL: Record<ProfileTopic, string> = { about: "About them", health: "Health", wealth: "Wealth", wisdom: "Wisdom", joy: "Joy" };

/** The profile as prompt lines, in their own words. */
export function describeProfile(notes: ProfileNote[]): string {
  const out: string[] = [];
  for (const n of notes) {
    const bits = [
      n.now_text ? `now: ${n.now_text}` : null,
      n.matters ? `what matters: ${n.matters}` : null,
      n.know ? (n.topic === "about" ? n.know : `also: ${n.know}`) : null,
    ].filter(Boolean);
    if (bits.length) out.push(`- ${LABEL[n.topic]}: ${bits.join(" | ")}`);
  }
  return out.length ? ["What they told you about themselves (their words):", ...out].join("\n") : "";
}
