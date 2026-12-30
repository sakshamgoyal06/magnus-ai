import type { Db } from "../db/db.js";
import { getPerson, updatePerson, type Person } from "./people.js";
import type { TripView } from "./trips.js";

/**
 * What a message told Magnus besides the thing they asked for, and the little he'd like to know more about.
 * "Remind me to look for blue pottery for Dad when I go to Jaipur in February" says two things outright (a trip,
 * and Dad) and hints at a third (he likes blue pottery). Said things are kept at once. A hint is only a
 * question until they say yes. Everything goes on one card, each question is asked once, and all of it can
 * be ignored.
 */
export interface LikesAsk { personId: string; name: string; text: string; answer: "yes" | "no" | null }
export interface LearnCard {
  kind: "learn";
  trips: TripView[];
  people: { id: string; name: string; relation: string | null; isNew: boolean }[];
  likes: LikesAsk[];
}

const fold = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const parts = (tastes: string | null) => (tastes ?? "").split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
const has = (tastes: string | null, text: string) => ` ${fold(tastes ?? "")} `.includes(` ${fold(text)} `);

/** Was this already asked in chat, whatever they answered? */
async function askedBefore(db: Db, inside: object): Promise<boolean> {
  const rows = await db.query(`select 1 from captures where result -> 'cards' @> $1::jsonb limit 1`, [JSON.stringify([{ kind: "learn", ...inside }])]);
  return rows.length > 0;
}

/** A hint worth asking about: someone they know, something not known yet, not asked before. */
export async function likesAsk(db: Db, person: Person, text: string): Promise<LikesAsk | null> {
  const t = text.trim().replace(/[.;]+$/, "").slice(0, 80);
  if (!t || has(person.tastes, t)) return null;
  if (await askedBefore(db, { likes: [{ personId: person.id, text: t }] })) return null;
  return { personId: person.id, name: person.name, text: t, answer: null };
}

/** The one person in this message Magnus knows nothing about beyond a name, if he hasn't asked before. */
export async function personToAsk(db: Db, ids: string[], createdNow: Set<string>): Promise<LearnCard["people"]> {
  for (const id of [...new Set(ids)]) {
    const p = await getPerson(db, id);
    if (!p || p.photo || p.birthday || p.notes) continue;
    if (await askedBefore(db, { people: [{ id }] })) continue;
    return [{ id: p.id, name: p.name, relation: p.relation, isNew: createdNow.has(id) }];
  }
  return [];
}

export async function addLike(db: Db, personId: string, text: string): Promise<Person | null> {
  const p = await getPerson(db, personId);
  if (!p || has(p.tastes, text)) return p;
  return updatePerson(db, personId, { tastes: [...parts(p.tastes), text.trim()].join("; ") });
}
export async function removeLike(db: Db, personId: string, text: string): Promise<Person | null> {
  const p = await getPerson(db, personId);
  if (!p) return null;
  return updatePerson(db, personId, { tastes: parts(p.tastes).filter((x) => fold(x) !== fold(text)).join("; ") || null });
}

/** Yes, no, or null to take an answer back. Returns the card as it is now, or null when it isn't there. */
export async function answerLike(db: Db, captureId: string, a: { personId: string; text: string; answer: "yes" | "no" | null }): Promise<LearnCard | null> {
  return db.transaction(async (tx) => {
    const [cap] = await tx.query<{ cards: { kind: string }[] | null; undone_at: string | null }>(
      `select result -> 'cards' as cards, undone_at from captures where id = $1 for update`, [captureId],
    );
    const cards = cap?.cards ?? [];
    const card = cards.find((c): c is LearnCard => c.kind === "learn");
    const ask = card?.likes.find((l) => l.personId === a.personId && l.text === a.text);
    if (!card || !ask || cap!.undone_at || !(await getPerson(tx, a.personId))) return null;
    if (a.answer === "yes" && ask.answer !== "yes") await addLike(tx, a.personId, a.text);
    if (a.answer !== "yes" && ask.answer === "yes") await removeLike(tx, a.personId, a.text);
    ask.answer = a.answer;
    await tx.query(`update captures set result = jsonb_set(result, '{cards}', $2::jsonb) where id = $1`, [captureId, JSON.stringify(cards)]);
    return card;
  });
}

