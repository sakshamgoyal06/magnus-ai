import type { Db } from "../db/db.js";
import { LISTS, type Pillar } from "./types.js";

export const LIST_TEMPLATES = ["media", "place", "shopping", "checklist", "notes"] as const;
export type ListTemplate = (typeof LIST_TEMPLATES)[number];

export interface List {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  template: ListTemplate;
  icon: string | null;
  pillar: Pillar | null;
  starter: boolean;
  goal_id: string | null;
  event_item_id: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

/** The nine lists everyone starts with. The description is what the router reads. */
export const STARTERS: Record<(typeof LISTS)[number], { name: string; description: string; template: ListTemplate; icon: string; pillar: Pillar }> = {
  watch: { name: "Watch", description: "Films, series, shows and videos to watch", template: "media", icon: "🎬", pillar: "joy" },
  songs: { name: "Songs", description: "Songs and music to listen to or learn", template: "media", icon: "🎵", pillar: "joy" },
  read: { name: "Read", description: "Books and articles to read", template: "media", icon: "📚", pillar: "wisdom" },
  ideas: { name: "Ideas", description: "Business, product and life ideas to grow", template: "notes", icon: "💡", pillar: "wealth" },
  poetry: { name: "Poetry", description: "Poem lines and seeds, in their own words", template: "notes", icon: "🪶", pillar: "joy" },
  stories: { name: "Stories", description: "Stories to write or tell", template: "notes", icon: "📖", pillar: "joy" },
  travel: { name: "Travel", description: "Places to go and trips to plan", template: "place", icon: "🧭", pillar: "joy" },
  food: { name: "Food", description: "Dishes to try and restaurants to visit", template: "place", icon: "🍜", pillar: "joy" },
  wishlist: { name: "Wishlist", description: "Things to buy someday", template: "shopping", icon: "🎁", pillar: "joy" },
};

/** Make sure the starter lists exist as rows for this person (cheap: one insert that skips existing). */
export async function ensureStarterLists(db: Db): Promise<void> {
  const rows = LISTS.map((slug) => ({ slug, ...STARTERS[slug] }));
  await db.query(
    `insert into lists (slug, name, description, template, icon, pillar, starter)
     select s->>'slug', s->>'name', s->>'description', s->>'template', s->>'icon', s->>'pillar', true
     from jsonb_array_elements($1::jsonb) s
     on conflict (user_id, slug) do nothing`,
    [JSON.stringify(rows)],
  );
}

export async function listLists(db: Db, opts: { includeArchived?: boolean } = {}): Promise<List[]> {
  const read = () => db.query<List>(
    `select * from lists order by starter desc, array_position($1::text[], slug), created_at`, [[...LISTS]],
  );
  let all = await read();
  // The starter lists are made once; after that this is a single read.
  if (LISTS.some((slug) => !all.some((l) => l.slug === slug))) {
    await ensureStarterLists(db);
    all = await read();
  }
  return opts.includeArchived ? all : all.filter((l) => !l.archived_at);
}

/** Lists with how many open, in progress and done this year, for the Lists tab. */
export async function listSummaries(db: Db, year: string): Promise<(List & { want: number; doing: number; done_this_year: number; done: number })[]> {
  const [lists, counts] = await Promise.all([listLists(db), db.query<{ list: string; want: number; doing: number; done_this_year: number; done: number }>(
    `select list,
       count(*) filter (where status = 'active')::int as want,
       count(*) filter (where status = 'doing')::int as doing,
       count(*) filter (where status = 'done' and to_char(completed_at, 'YYYY') = $1)::int as done_this_year,
       count(*) filter (where status = 'done')::int as done
     from items where list is not null and parent_id is null and deleted_at is null group by list`,
    [year],
  )]);
  const by = new Map(counts.map((c) => [c.list, c]));
  return lists.map((l) => ({ ...l, want: by.get(l.slug)?.want ?? 0, doing: by.get(l.slug)?.doing ?? 0, done_this_year: by.get(l.slug)?.done_this_year ?? 0, done: by.get(l.slug)?.done ?? 0 }));
}

export function slugify(name: string): string {
  const s = name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return s || "list";
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(my|the|list|lists)\b/g, " ").replace(/\s+/g, " ").trim();

/** A list by slug or by name as said ("gift ideas", "my Goa list"), archived ones excluded. */
export async function findList(db: Db, nameOrSlug: string): Promise<List | null> {
  const lists = await listLists(db);
  const want = norm(nameOrSlug);
  if (!want) return null;
  return lists.find((l) => l.slug === nameOrSlug)
    ?? lists.find((l) => norm(l.name) === want || norm(l.slug.replace(/-/g, " ")) === want)
    // "watchlist", "movies" and the like still land on the starter list
    ?? lists.find((l) => l.starter && STARTER_WORDS[want] === l.slug)
    ?? null;
}

const STARTER_WORDS: Record<string, string> = {
  watchlist: "watch", movies: "watch", movie: "watch", films: "watch", shows: "watch", series: "watch",
  books: "read", reading: "read", music: "songs", song: "songs", idea: "ideas", poems: "poetry", poem: "poetry",
  trips: "travel", places: "travel", restaurants: "food", "wish": "wishlist",
};

export interface NewList {
  name: string;
  description?: string | null;
  template?: ListTemplate | null;
  icon?: string | null;
  pillar?: Pillar | null;
  goalId?: string | null;
  eventItemId?: string | null;
}

export async function createList(db: Db, n: NewList): Promise<List> {
  await ensureStarterLists(db);
  const name = n.name.trim().slice(0, 60);
  const base = slugify(name);
  const taken = new Set((await db.query<{ slug: string }>(`select slug from lists`)).map((r) => r.slug));
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base.slice(0, 36)}-${i}`;
  const [row] = await db.query<List>(
    `insert into lists (slug, name, description, template, icon, pillar, goal_id, event_item_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [slug, name, n.description ?? null, n.template ?? "notes", n.icon ?? null, n.pillar ?? null, n.goalId ?? null, n.eventItemId ?? null],
  );
  return row;
}

export interface ListPatch { name?: string; description?: string | null; template?: ListTemplate; icon?: string | null; pillar?: Pillar | null }

export async function updateList(db: Db, slug: string, p: ListPatch): Promise<List | null> {
  const [row] = await db.query<List>(
    `update lists set name = coalesce($2, name),
       description = case when $3::boolean then $4 else description end,
       template = coalesce($5, template),
       icon = case when $6::boolean then $7 else icon end,
       pillar = case when $8::boolean then $9 else pillar end,
       updated_at = now()
     where slug = $1 returning *`,
    [slug, p.name?.trim() || null, "description" in p, p.description ?? null, p.template ?? null,
     "icon" in p, p.icon ?? null, "pillar" in p, p.pillar ?? null],
  );
  return row ?? null;
}

/** Archive a list you made (starter lists stay). Its entries keep their slug and stay searchable. */
export async function archiveList(db: Db, slug: string): Promise<boolean> {
  const rows = await db.query(`update lists set archived_at = now(), updated_at = now() where slug = $1 and not starter returning id`, [slug]);
  return rows.length > 0;
}

/** Move every entry of one list into another and archive the first: the fix for a list made by accident. */
export async function mergeList(db: Db, from: string, into: string): Promise<{ moved: number } | null> {
  const [a] = await db.query<List>(`select * from lists where slug = $1`, [from]);
  const [b] = await db.query<List>(`select * from lists where slug = $1 and archived_at is null`, [into]);
  if (!a || !b || a.slug === b.slug || a.starter) return null;
  const moved = await db.query(`update items set list = $2, updated_at = now() where list = $1 returning id`, [from, into]);
  await db.query(`update lists set archived_at = now(), updated_at = now() where slug = $1`, [from]);
  return { moved: moved.length };
}
