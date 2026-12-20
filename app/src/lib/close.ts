/**
 * Small rules for the weekly close screens (On my mind, the Sunday sweep). No app imports, so they
 * test in plain Node.
 */

function addDaysYmd(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d! + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

export type WhenChoice = "tomorrow" | "weekend" | "next_week" | "someday";

export const WHEN_LABEL: Record<WhenChoice, string> = {
  tomorrow: "Tomorrow", weekend: "Weekend", next_week: "Next week", someday: "Someday",
};

/**
 * The day a "give it a when" tap means. Weekend is the coming Saturday (next week's if today is
 * Saturday or Sunday already). Next week is next Monday. Someday has no day.
 */
export function whenDay(choice: WhenChoice, today: string): string | null {
  const [y, m, d] = today.split("-").map(Number);
  const dow = new Date(y!, m! - 1, d!).getDay(); // 0 Sunday … 6 Saturday
  if (choice === "tomorrow") return addDaysYmd(today, 1);
  if (choice === "weekend") return addDaysYmd(today, dow === 6 ? 7 : dow === 0 ? 6 : 6 - dow);
  if (choice === "next_week") return addDaysYmd(today, ((8 - dow) % 7) || 7);
  return null;
}

/** "Sun 21 Dec" style label for a back-on day, or "Tomorrow" / "Today". */
export function backLabel(day: string | null, today: string, withPerson?: string | null): string | null {
  if (withPerson) return `When you see ${withPerson}`;
  if (!day) return null;
  if (day === today) return "Today";
  if (day === addDaysYmd(today, 1)) return "Tomorrow";
  if (day === addDaysYmd(today, -1)) return "Yesterday";
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}

/** One line on the week for the top of the sweep. */
export function weekLine(w: { captures: number; daysCaptured: number; done: number }): string {
  if (!w.captures && !w.done) return "A quiet week. Nothing came in.";
  const bits = [
    `${w.captures} thing${w.captures === 1 ? "" : "s"} captured on ${w.daysCaptured} of 7 days`,
    w.done ? `${w.done} done` : null,
  ].filter(Boolean);
  return bits.join(", ") + ".";
}

export const MIND_CLEAR = [
  { n: 1, label: "Swirling" }, { n: 2, label: "Busy" }, { n: 3, label: "Okay" }, { n: 4, label: "Mostly clear" }, { n: 5, label: "Clear" },
] as const;
