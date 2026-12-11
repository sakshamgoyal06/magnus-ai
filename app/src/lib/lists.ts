import { getKv, setKv } from "./db";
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

const STARTER_ICON: Record<StarterList, string> = { watch: "🎬", songs: "🎵", read: "📚", ideas: "💡", poetry: "🪶", stories: "📖", travel: "🧭", food: "🍜", wishlist: "🎁" };

/** Name, pillar, verb and icon for any list slug: a starter list, one you made, or one not fetched yet. */
export function listMeta(slug: string): { label: string; pillar: Pillar; verb: string; icon: string; unit?: string; template: List["template"] } {
  const starter = (LIST_META as Record<string, (typeof LIST_META)[StarterList] | undefined>)[slug];
  const mine = loaded().find((l) => l.slug === slug);
  return {
    label: mine?.name ?? starter?.label ?? slug.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
    pillar: mine?.pillar ?? starter?.pillar ?? "joy",
    verb: starter?.verb ?? "Doing",
    unit: starter?.unit,
    icon: mine?.icon ?? STARTER_ICON[slug as StarterList] ?? "🗂️",
    template: mine?.template ?? (slug === "watch" || slug === "songs" || slug === "read" ? "media" : "notes"),
  };
}

export const listLabel = (slug: string) => listMeta(slug).label;
