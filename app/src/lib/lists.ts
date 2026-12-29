import { getKv, setKv } from "./db";
import type { IconName } from "./icons/glyphs";
import { listIcon } from "./icons/pick";
import type { Tone } from "./theme";
import { LIST_META, type List, type ListSummary, type Pillar, type StarterList } from "./types";

/** Your lists as last fetched, so any screen can name a list by its slug, offline too. */
let known: List[] | null = null;
const loaded = (): List[] => (known ??= getKv<List[]>("lists.known") ?? []);

export function rememberLists(lists: (List | ListSummary)[]) {
  known = lists.map(({ id, slug, name, description, template, icon, pillar, starter, archived_at }) =>
    ({ id, slug, name, description, template, icon, pillar, starter, archived_at }));
  setKv("lists.known", known);
}

export function knownLists(): List[] { return loaded(); }

/** What kind each starter list is, for a phone that hasn't fetched them yet. Anything else is notes. */
const STARTER_TEMPLATE: Partial<Record<string, List["template"]>> = {
  watch: "media", songs: "media", read: "media", travel: "place", food: "place", wishlist: "shopping",
};
/** The colour each kind of list wears, on the Lists tab and on its own page. */
export const TEMPLATE_TONE: Record<List["template"], Tone> = { media: "joy", place: "time", shopping: "wealth", checklist: "health", notes: "wisdom" };

/** Name, pillar, verb and icon for any list slug: a starter list, one you made, or one not fetched yet. */
export function listMeta(slug: string): { label: string; pillar: Pillar; verb: string; icon: IconName; unit?: string; template: List["template"] } {
  const starter = (LIST_META as Record<string, (typeof LIST_META)[StarterList] | undefined>)[slug];
  const mine = loaded().find((l) => l.slug === slug);
  return {
    label: mine?.name ?? starter?.label ?? slug.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
    pillar: mine?.pillar ?? starter?.pillar ?? "joy",
    verb: starter?.verb ?? "Doing",
    unit: starter?.unit,
    icon: listIcon(slug, mine?.name, mine?.icon, mine?.template),
    template: mine?.template ?? STARTER_TEMPLATE[slug] ?? "notes",
  };
}

export const listLabel = (slug: string) => listMeta(slug).label;
