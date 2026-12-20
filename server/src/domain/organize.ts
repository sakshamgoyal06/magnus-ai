import type { OrganizeContext } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { getItem } from "./items.js";
import { describeLesson, recentLessons, recordLesson } from "./lessons.js";
import { createList, findList, listLists, type List } from "./lists.js";
import { listPeople, peopleFor, resolvePerson, tagPerson, untagPerson, type Person, type PersonRole } from "./people.js";
import { searchItems } from "./search.js";
import { ITEM_TYPES, LIST_PILLAR, type Item, type ItemType } from "./types.js";

/** Below this, Magnus couldn't tell where something goes: it waits in the Unsorted tray. */
export const SORT_BELOW = 0.5;
/** Below this, it's filed but marked as a guess with the alternatives one tap away. */
export const GUESS_BELOW = 0.8;

/** Everything the router reads to file well: lists, people, recent fixes, and stored things matching the words. */
export async function organizeContext(db: Db, words: string | null, opts: { canCreateLists: boolean }): Promise<OrganizeContext> {
  const [lists, people, lessons, related] = await Promise.all([
    listLists(db),
    listPeople(db),
    recentLessons(db, 30),
    words ? searchItems(db, words, 12) : Promise.resolve([]),
  ]);
  const tags = await peopleFor(db, related.map((r) => r.id));
  return {
    lists: lists.map((l) => ({ slug: l.slug, name: l.name, description: l.description })),
    canCreateLists: opts.canCreateLists,
    people: people.slice(0, 60).map((p) => ({ name: p.name, aliases: p.aliases, relation: p.relation, tastes: p.tastes })),
    lessons: lessons.map(describeLesson),
    related: related.map((r) => ({
      id: r.id, type: r.type, list: r.list, status: r.status, title: r.title,
      text: r.original_text && r.original_text !== r.title ? r.original_text : r.notes,
      people: (tags.get(r.id) ?? []).map((t) => `${t.name} (${t.role})`),
    })),
  };
}

/**
 * Where a thing goes, from what the model said: a known list (by slug or name), a new list it was
 * allowed to make, or none. Returns the list made, if any, so Undo can archive it.
 */
export async function placeOnList(
  db: Db,
  said: { list: string | null; newList?: { name: string; description?: string | null; template?: List["template"] | null } | null },
  opts: { canCreateLists: boolean },
): Promise<{ slug: string | null; created: List | null }> {
  if (said.list) {
    const found = await findList(db, said.list);
    if (found) return { slug: found.slug, created: null };
  }
  const name = said.newList?.name ?? null;
  if (name) {
    const found = await findList(db, name);
    if (found) return { slug: found.slug, created: null };
    if (opts.canCreateLists) {
      const made = await createList(db, { name, description: said.newList?.description ?? null, template: said.newList?.template ?? null });
      return { slug: made.slug, created: made };
    }
  }
  return { slug: null, created: null };
}

export interface PeopleChange {
  personId: string;
  name: string;
  role: PersonRole;
  /** true: the link was added (Undo removes it); false: it was removed (Undo adds it back) */
  added: boolean;
  /** the person was made by this capture (Undo removes them) */
  createdPerson: boolean;
}

/** Link the named people to an item, making anyone new. Returns what changed, for the card and Undo. */
export async function applyPeople(
  db: Db, item: Item, people: { name: string; role: PersonRole; remove?: boolean | null }[],
): Promise<PeopleChange[]> {
  const out: PeopleChange[] = [];
  for (const p of people) {
    const r = await resolvePerson(db, p.name);
    if (p.remove) {
      await untagPerson(db, item.id, r.person.id, p.role);
      out.push({ personId: r.person.id, name: r.person.name, role: p.role, added: false, createdPerson: r.created });
      continue;
    }
    const added = await tagPerson(db, item.id, r.person.id, p.role);
    if (added || r.created) out.push({ personId: r.person.id, name: r.person.name, role: p.role, added, createdPerson: r.created });
  }
  // Keep the old single "person" field filled for screens that show it (waiting on, follow ups).
  const main = out.find((c) => c.added && ["with", "for", "owed_by", "about"].includes(c.role));
  if (main && !item.person) await db.query(`update items set person = $2 where id = $1`, [item.id, main.name]);
  return out;
}

export interface MoveResult { before: Item; item: Item; createdList: List | null }

/**
 * Move a filed thing to another list or kind: from the move sheet, the Unsorted tray, or "no, that's
 * for X" in chat. The fix is saved as a lesson and the item counts as placed by you.
 */
export async function moveItem(
  db: Db, id: string, to: { list?: string | null; type?: ItemType | null; newListName?: string | null },
  opts: { canCreateLists: boolean },
): Promise<MoveResult | null> {
  const before = await getItem(db, id);
  if (!before) return null;
  let list = before.list;
  let createdList: List | null = null;
  if (to.list !== undefined || to.newListName) {
    if (to.list === null && !to.newListName) list = null;
    else {
      const placed = await placeOnList(db, { list: to.list ?? null, newList: to.newListName ? { name: to.newListName } : null }, opts);
      if (!placed.slug) return null;
      list = placed.slug;
      createdList = placed.created;
    }
  }
  let type: ItemType = to.type && (ITEM_TYPES as readonly string[]).includes(to.type) ? to.type : before.type;
  // Onto a list means a list entry (ideas stay ideas); off every list, a list entry becomes a note-like todo.
  if (list && !to.type && !["list_item", "idea", "shopping"].includes(type)) type = list === "ideas" ? "idea" : "list_item";
  if (!list && type === "list_item") type = "todo";
  const pillar = before.pillar ?? (list ? LIST_PILLAR[list] ?? null : null);
  const [item] = await db.query<Item>(
    `update items set list = $2, type = $3, pillar = $4, routed_by = 'you', needs_sort = false, confidence = 1, updated_at = now()
     where id = $1 returning *`,
    [id, list, type, pillar],
  );
  await recordLesson(db, {
    words: before.original_text ?? before.title, fromType: before.type, fromList: before.needs_sort ? null : before.list,
    toType: type, toList: list,
  });
  return { before, item: item!, createdList };
}

/**
 * An edit that changes where something lives (its list or kind) is a fix to Magnus's filing too:
 * it is saved as a lesson and the item counts as placed by you, the same as Move.
 */
export async function lessonFromEdit(db: Db, before: Item, after: Item): Promise<Item> {
  if (before.list === after.list && before.type === after.type) return after;
  if (before.routed_by === "you" || before.source === "app") return after;
  await recordLesson(db, {
    words: before.original_text ?? before.title, fromType: before.type, fromList: before.needs_sort ? null : before.list,
    toType: after.type, toList: after.list,
  });
  const [row] = await db.query<Item>(
    `update items set routed_by = 'you', needs_sort = false, confidence = 1 where id = $1 returning *`, [after.id],
  );
  return row ?? after;
}

/** Put a moved item back as it was (Undo). */
export async function restorePlacement(db: Db, s: Pick<Item, "id" | "list" | "type" | "pillar" | "routed_by" | "needs_sort" | "confidence">): Promise<void> {
  await db.query(
    `update items set list = $2, type = $3, pillar = $4, routed_by = $5, needs_sort = $6, confidence = $7, updated_at = now() where id = $1`,
    [s.id, s.list, s.type, s.pillar, s.routed_by ?? null, s.needs_sort ?? false, s.confidence ?? null],
  );
}

/** "My wife is Riya, I call her Ri": add or update a person. Returns the state before, for Undo. */
export async function rememberPerson(
  db: Db, p: { name: string; aliases: string[] | null; relation: string | null; birthday: string | null; tastes: string | null },
): Promise<{ person: Person; before: Person | null }> {
  const r = await resolvePerson(db, p.name, { relation: p.relation, aliases: p.aliases ?? [] });
  // Also find them by relation: "my wife is Riya" when "Wife" was made earlier from "she wants it too".
  let target = r.person;
  let before: Person | null = r.created ? null : r.person;
  if (r.created && p.relation) {
    const [byRelation] = await db.query<Person>(
      `select * from people where deleted_at is null and id <> $1 and (lower(relation) = lower($2) or lower(name) = lower($2)) order by updated_at desc limit 1`,
      [r.person.id, p.relation],
    );
    if (byRelation) {
      // Fold the new row into the one that already had links.
      await db.query(`delete from people where id = $1`, [r.person.id]);
      target = byRelation;
      before = byRelation;
    }
  }
  // A person first known only as "Wife" or "Maa" takes their real name; the old word stays an alias.
  const placeholder = norm(target.name) === norm(p.relation ?? "") || norm(target.name) === norm(target.relation ?? "");
  const rename = placeholder && norm(target.name) !== norm(p.name);
  const name = rename ? p.name.trim() : target.name;
  const aliases = dedupe([...target.aliases, ...(p.aliases ?? []), ...(rename ? [target.name] : []), p.name])
    .filter((a) => norm(a) !== norm(name));
  const [person] = await db.query<Person>(
    `update people set name = $2, aliases = $3, relation = coalesce($4, relation), birthday = coalesce($5, birthday),
       tastes = coalesce($6, tastes), updated_at = now() where id = $1 returning *`,
    [target.id, name, aliases, p.relation, p.birthday, p.tastes],
  );
  return { person: person!, before };
}

const norm = (s: string) => s.toLowerCase().trim();
const dedupe = (a: string[]) => [...new Map(a.filter(Boolean).map((x) => [norm(x), x.trim()])).values()].slice(0, 20);

/** Things waiting in the Unsorted tray, oldest first. */
export async function unsorted(db: Db): Promise<Item[]> {
  return db.query<Item>(`select * from items where needs_sort and deleted_at is null and status in ('active','doing') order by created_at limit 50`);
}

export interface JournalCandidateView { captureId: string; index: number; text: string; at: string }

/**
 * Feelings Magnus noticed in chat over the last two days, waiting for a keep-or-skip in the evening.
 * Nothing reaches the journal without that tap.
 */
export async function journalCandidates(db: Db): Promise<JournalCandidateView[]> {
  const rows = await db.query<{ id: string; created_at: string; journal_candidates: { text: string; state: string }[] }>(
    `select id, created_at, journal_candidates from captures
     where journal_candidates is not null and created_at > now() - interval '2 days' order by created_at`,
  );
  return rows.flatMap((r) => r.journal_candidates
    .map((c, index) => ({ captureId: r.id, index, text: c.text, at: String(r.created_at), state: c.state }))
    .filter((c) => c.state === "pending")
    .map(({ state: _s, ...c }) => c));
}

/** Marks one candidate kept or skipped. Returns its text, or null if it was already decided or doesn't exist. */
export async function decideCandidate(db: Db, captureId: string, index: number, state: "kept" | "skipped"): Promise<string | null> {
  const [row] = await db.query<{ journal_candidates: { text: string; state: string }[] | null }>(
    `select journal_candidates from captures where id = $1 for update`, [captureId],
  );
  const list = row?.journal_candidates;
  const c = list?.[index];
  if (!list || !c || c.state !== "pending") return null;
  list[index] = { ...c, state };
  await db.query(`update captures set journal_candidates = $2::jsonb where id = $1`, [captureId, JSON.stringify(list)]);
  return c.text;
}
