/** Telling Magnus more: trips still to come, and the card that asks about them and the people in a message. */

export interface PlannedTrip {
  id: string; place: string; starts_on: string | null; ends_on: string | null; month: string | null; note: string | null;
  people: { id: string; name: string }[]; items: { id: string; title: string; status: string }[];
}
export interface LikesAsk { personId: string; name: string; text: string; answer: "yes" | "no" | null }
export interface LearnCard {
  kind: "learn";
  trips: PlannedTrip[];
  people: { id: string; name: string; relation: string | null; isNew: boolean }[];
  likes: LikesAsk[];
}

const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = LONG.map((m) => m.slice(0, 3));
const parts = (day: string) => day.split("-").map(Number) as [number, number, number];
const short = (day: string) => { const [, m, d] = parts(day); return `${d} ${SHORT[m - 1]}`; };

/** "12 to 18 Feb", "from 12 Feb", "February" (with the year when it isn't this or the next few months). Null when nothing is known. */
export function tripWhen(t: Pick<PlannedTrip, "starts_on" | "ends_on" | "month">, today: string): string | null {
  if (t.starts_on) {
    if (!t.ends_on) return `from ${short(t.starts_on)}`;
    if (t.starts_on === t.ends_on) return short(t.starts_on);
    return t.starts_on.slice(0, 7) === t.ends_on.slice(0, 7) ? `${parts(t.starts_on)[2]} to ${short(t.ends_on)}` : `${short(t.starts_on)} to ${short(t.ends_on)}`;
  }
  if (!t.month) return null;
  const [y, m] = t.month.split("-").map(Number) as [number, number];
  const [ty, tm] = parts(today);
  return `${LONG[m - 1]}${(y - ty) * 12 + m - tm >= 11 ? ` ${y}` : ""}`;
}

/** The one thing to ask about a trip next, or null when Magnus knows enough. */
export function tripAsk(t: PlannedTrip): string | null {
  const days = !t.starts_on || !t.ends_on, who = !t.people.length;
  return days && who ? "Which days, and who's going?" : days ? "Which days?" : who ? "Who's going?" : !t.note ? "Any plans yet?" : null;
}

/** What to ask about someone Magnus only knows by name. */
export const personAsk = (p: { relation: string | null }) => (p.relation ? "Add a photo and birthday" : "Who are they? Add a photo too");

/** What someone likes, one thing each. Kept as one line on the server. */
export const likesOf = (tastes: string | null) => (tastes ?? "").split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);

/** Birthdays said without a year are kept in 1904. */
const NO_YEAR = "1904";

/** "19 December, in 12 days", or with the age they turn when the year is known. */
export function birthdayLine(birthday: string, today: string): string {
  const [y, m, d] = parts(birthday), [ty] = parts(today);
  const on = (year: number) => Date.UTC(year, m - 1, d);
  const now = Date.parse(`${today}T00:00:00Z`);
  const year = on(ty) >= now ? ty : ty + 1;
  const days = Math.round((on(year) - now) / 86_400_000);
  const age = birthday.startsWith(NO_YEAR) ? null : year - y;
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : days <= 60 ? `in ${days} days` : null;
  return [`${d} ${LONG[m - 1]}`, age && age > 0 && when ? `turns ${age} ${when}` : when].filter(Boolean).join(", ");
}
