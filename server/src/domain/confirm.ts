import type { Card } from "./captures.js";

/**
 * The app's own words for what a message changed, made only from the cards of things that are really stored.
 * Magnus never says it himself: on 2 January 2027 he wrote "Added to Read" for seventeen books and saved none.
 */
const KIND: Record<string, [one: string, many: string]> = {
  todo: ["to-do", "to-dos"], reminder: ["reminder", "reminders"], event: ["event", "events"], moment: ["moment", "moments"],
  shopping: ["thing to buy", "things to buy"], list_item: ["list item", "list items"], idea: ["idea", "ideas"],
  follow_up: ["follow-up", "follow-ups"], decision: ["decision", "decisions"], waiting_on: ["thing you're waiting on", "things you're waiting on"],
  memory: ["note", "notes"], principle: ["principle", "principles"], question: ["open question", "open questions"],
};
const UPDATED: Record<string, string> = { done: "Marked done", start: "Started", pause: "Paused", resume: "Resumed", drop: "Dropped", progress: "Progress updated", reschedule: "Moved to the new time" };

const and = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/** "Added 7 to Read. Marked done." Null when nothing stored needs saying. */
export function confirmation(cards: Card[], listName: (slug: string) => string | null): string | null {
  const count = new Map<string, { n: number; say: (n: number) => string }>();
  const add = (key: string, say: (n: number) => string) => count.set(key, { n: (count.get(key)?.n ?? 0) + 1, say });
  const rest = new Set<string>();
  let again = 0;
  for (const c of cards) {
    if (c.kind === "saved" || c.kind === "moment_fallback") {
      const list = c.item.list ? listName(c.item.list) : null;
      if (list) add(`list:${list}`, (n) => `${n === 1 ? "one thing" : `${n} things`} to ${list}`);
      else {
        const [one, many] = KIND[c.item.type] ?? ["thing", "things"];
        add(c.item.type, (n) => (n === 1 ? `1 ${one}` : `${n} ${many}`));
      }
    } else if (c.kind === "duplicate") again++;
    else if (c.kind === "updated") rest.add(UPDATED[c.action] ?? "Updated");
    else if (c.kind === "moved") rest.add("Moved");
    else if (c.kind === "people") rest.add("Updated");
    else if (c.kind === "person") rest.add(`${c.created ? "Added" : "Updated"} ${c.person.name}`);
    else if (c.kind === "spend") rest.add({ added: "Spend added", merged: "Matched to the bank's entry", possible_duplicate: "Spend added, but it may be a repeat", edited: "Spend updated", deleted: "Spend removed" }[c.outcome]);
    else if (c.kind === "routine") rest.add(`Routine ${c.action}`);
    else if (c.kind === "journal") rest.add("Kept in your journal");
    else if (c.kind === "place") rest.add("Place saved");
    else if (c.kind === "goal") rest.add("Logged for your goal");
    else if (c.kind === "mode") rest.add(c.ended ? `${c.mode.label} is off` : `${c.mode.label} is set`);
  }
  const all = [...count.entries()];
  const only = all.length === 1 && all[0]![1].n === 1 && all[0]![0].startsWith("list:") ? all[0]![0].slice(5) : null;
  const added = only ? [`to ${only}`] : all.map(([, x]) => x.say(x.n));
  const lines = [
    ...(added.length ? [`Added ${and(added)}`] : []),
    ...rest,
    ...(again ? [again === 1 ? "Already saved, so not added again" : `${again} were already saved, so not added again`] : []),
  ];
  return lines.length ? `${lines.map((l) => l.replace(/\.$/, "")).join(". ")}.` : null;
}
