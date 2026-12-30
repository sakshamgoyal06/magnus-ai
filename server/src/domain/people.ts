import type { Db } from "../db/db.js";
import { learnReady } from "./trips.js";
import type { Item } from "./types.js";

export const PERSON_ROLES = ["with", "for", "about", "owed_by", "seen", "wants"] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

export interface Person {
  id: string;
  name: string;
  aliases: string[];
  relation: string | null;
  birthday: string | null;
  notes: string | null;
  tastes: string | null;
  /** Storage path of their photo. Missing until learn.sql has been run. */
  photo?: string | null;
  /** A signed link to it, added when the app is answered. Never stored. */
  photo_link?: string;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ItemPerson { item_id: string; person_id: string; role: PersonRole; name: string }

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/^(my|meri|mera|mere)\s+/, "").trim();

export async function listPeople(db: Db): Promise<Person[]> {
  return db.query<Person>(`select * from people where deleted_at is null order by lower(name)`);
}

export async function getPerson(db: Db, id: string): Promise<Person | null> {
  const [p] = await db.query<Person>(`select * from people where id = $1 and deleted_at is null`, [id]);
  return p ?? null;
}

/** Everyone whose name or alias is this word: "maa" finds Mom, "wife" finds her by relation too. */
export async function matchPeople(db: Db, said: string): Promise<Person[]> {
  const want = norm(said);
  if (!want) return [];
  const people = await listPeople(db);
  const exact = people.filter((p) => norm(p.name) === want || p.aliases.some((a) => norm(a) === want));
  if (exact.length) return exact;
  const byRelation = people.filter((p) => p.relation && norm(p.relation) === want);
  if (byRelation.length) return byRelation;
  // First name only: "Aman" finds "Aman Gupta".
  return people.filter((p) => norm(p.name).split(" ")[0] === want);
}

export interface NewPerson { name: string; aliases?: string[]; relation?: string | null; birthday?: string | null; notes?: string | null; tastes?: string | null }

export async function createPerson(db: Db, n: NewPerson): Promise<Person> {
  const [p] = await db.query<Person>(
    `insert into people (name, aliases, relation, birthday, notes, tastes) values ($1,$2,$3,$4,$5,$6) returning *`,
    [n.name.trim().slice(0, 80), cleanAliases(n.aliases ?? [], n.name), n.relation ?? null, n.birthday ?? null, n.notes ?? null, n.tastes ?? null],
  );
  return p;
}

function cleanAliases(list: string[], name: string): string[] {
  const seen = new Set([norm(name)]);
  const out: string[] = [];
  for (const a of list) {
    const k = norm(a);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(a.trim().slice(0, 60));
  }
  return out.slice(0, 20);
}

export interface PersonPatch { name?: string; aliases?: string[]; relation?: string | null; birthday?: string | null; notes?: string | null; tastes?: string | null }

export async function updatePerson(db: Db, id: string, p: PersonPatch): Promise<Person | null> {
  const before = await getPerson(db, id);
  if (!before) return null;
  const name = p.name?.trim() || before.name;
  const [row] = await db.query<Person>(
    `update people set name = $2, aliases = $3, relation = $4, birthday = $5, notes = $6, tastes = $7, updated_at = now()
     where id = $1 returning *`,
    [id, name, cleanAliases(p.aliases ?? before.aliases, name),
     "relation" in p ? p.relation ?? null : before.relation, "birthday" in p ? p.birthday ?? null : before.birthday,
     "notes" in p ? p.notes ?? null : before.notes, "tastes" in p ? p.tastes ?? null : before.tastes],
  );
  return row ?? null;
}

/**
 * Two rows that are one person ("Chiku" and "Chitrakshi"): everything linked to `from` moves to
 * `into`, from's name and nicknames become nicknames of into, and blanks on into are filled from
 * from. `from` is soft-deleted, so it can be brought back.
 */
export async function mergePeople(db: Db, fromId: string, intoId: string): Promise<Person | null> {
  if (fromId === intoId) return getPerson(db, intoId);
  const from = await getPerson(db, fromId);
  const into = await getPerson(db, intoId);
  if (!from || !into) return null;
  return db.transaction(async (tx) => {
    await tx.query(
      `insert into item_people (item_id, person_id, role)
       select item_id, $2, role from item_people where person_id = $1 on conflict do nothing`,
      [from.id, into.id],
    );
    await tx.query(`delete from item_people where person_id = $1`, [from.id]);
    await tx.query(`update people set deleted_at = now(), updated_at = now() where id = $1`, [from.id]);
    if (await learnReady(tx)) await tx.query(`update trips set people = array(select distinct unnest(array_replace(people, $1::uuid, $2::uuid))) where $1::uuid = any(people)`, [from.id, into.id]);
    const merged = await updatePerson(tx, into.id, {
      aliases: [...into.aliases, from.name, ...from.aliases],
      relation: into.relation ?? from.relation,
      birthday: into.birthday ?? from.birthday,
      notes: [into.notes, from.notes].filter(Boolean).join("\n") || null,
      tastes: [into.tastes, from.tastes].filter(Boolean).join("; ") || null,
    });
    if (from.photo && !into.photo) {
      const [withPhoto] = await tx.query<Person>(`update people set photo = $2 where id = $1 returning *`, [into.id, from.photo]);
      return withPhoto ?? merged;
    }
    return merged;
  });
}

export async function deletePerson(db: Db, id: string): Promise<boolean> {
  const rows = await db.query(`update people set deleted_at = now(), updated_at = now() where id = $1 and deleted_at is null returning id`, [id]);
  return rows.length > 0;
}

/**
 * The person a capture means, made if they're new. One clear match is used; several (two Amans)
 * picks the most recently updated and says so, so the card can offer the other.
 */
export async function resolvePerson(
  db: Db, said: string, extra: { relation?: string | null; aliases?: string[] } = {},
): Promise<{ person: Person; created: boolean; ambiguous: Person[] }> {
  const found = await matchPeople(db, said);
  if (found.length) {
    const sorted = [...found].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return { person: sorted[0]!, created: false, ambiguous: sorted.length > 1 ? sorted.slice(1) : [] };
  }
  const person = await createPerson(db, {
    name: titleCase(said), relation: extra.relation ?? RELATION_WORDS[norm(said)] ?? null, aliases: extra.aliases ?? [],
  });
  return { person, created: true, ambiguous: [] };
}

/** Words that name a relation rather than a person: the person made from them gets that relation. */
const RELATION_WORDS: Record<string, string> = {
  wife: "wife", biwi: "wife", husband: "husband", pati: "husband", mom: "mother", mother: "mother", maa: "mother", mummy: "mother",
  mumma: "mother", dad: "father", father: "father", papa: "father", brother: "brother", bhai: "brother", bhaiya: "brother",
  sister: "sister", didi: "sister", behen: "sister", son: "son", beta: "son", daughter: "daughter", beti: "daughter",
  girlfriend: "partner", boyfriend: "partner", partner: "partner", boss: "manager", manager: "manager",
};

const titleCase = (s: string) => s.trim().replace(/^(my|meri|mera|mere)\s+/i, "").replace(/\b\p{L}/gu, (c) => c.toUpperCase());

/** Link a person to an item in a role. Returns false when the link was already there. */
export async function tagPerson(db: Db, itemId: string, personId: string, role: PersonRole): Promise<boolean> {
  const rows = await db.query(
    `insert into item_people (item_id, person_id, role) values ($1,$2,$3) on conflict do nothing returning item_id`,
    [itemId, personId, role],
  );
  // Seen means no longer just wanted.
  if (role === "seen") await db.query(`delete from item_people where item_id = $1 and person_id = $2 and role = 'wants'`, [itemId, personId]);
  return rows.length > 0;
}

export async function untagPerson(db: Db, itemId: string, personId: string, role: PersonRole): Promise<void> {
  await db.query(`delete from item_people where item_id = $1 and person_id = $2 and role = $3`, [itemId, personId, role]);
}

/** Who each item is linked to, for cards and list rows. */
export async function peopleFor(db: Db, itemIds: string[]): Promise<Map<string, ItemPerson[]>> {
  const out = new Map<string, ItemPerson[]>();
  if (!itemIds.length) return out;
  const rows = await db.query<ItemPerson>(
    `select ip.item_id, ip.person_id, ip.role, p.name from item_people ip join people p on p.id = ip.person_id
     where ip.item_id = any($1) and p.deleted_at is null order by ip.created_at`,
    [itemIds],
  );
  for (const r of rows) out.set(r.item_id, [...(out.get(r.item_id) ?? []), r]);
  return out;
}

export type ListView = "mine" | "together" | "recommend";

/**
 * One list seen with someone:
 *   mine      what you want and haven't done (the list as it always was)
 *   together  neither of you has seen it; things they want come first
 *   recommend things you loved or liked that they haven't seen
 */
export async function listView(db: Db, list: string, view: ListView, personId: string | null): Promise<(Item & { people: ItemPerson[] })[]> {
  const params: unknown[] = [list];
  let where = `list = $1 and parent_id is null and deleted_at is null`;
  let order = `updated_at desc`;
  if (view === "mine" || !personId) {
    where += ` and status in ('active','doing')`;
  } else if (view === "together") {
    params.push(personId);
    where += ` and status in ('active','doing')
      and not exists (select 1 from item_people s where s.item_id = items.id and s.person_id = $2 and s.role = 'seen')`;
    order = `(exists (select 1 from item_people w where w.item_id = items.id and w.person_id = $2 and w.role = 'wants')) desc, updated_at desc`;
  } else {
    params.push(personId);
    where += ` and status = 'done' and coalesce(rating, 'fine') <> 'not_for_me'
      and not exists (select 1 from item_people s where s.item_id = items.id and s.person_id = $2 and s.role = 'seen')`;
    order = `(rating = 'loved') desc nulls last, completed_at desc nulls last`;
  }
  const items = await db.query<Item>(`select * from items where ${where} order by ${order} limit 300`, params);
  const people = await peopleFor(db, items.map((i) => i.id));
  return items.map((i) => ({ ...i, people: people.get(i.id) ?? [] }));
}
