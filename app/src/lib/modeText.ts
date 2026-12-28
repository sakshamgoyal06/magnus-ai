import type { Mode, ModeKind } from "./types";

/** Words and dates for modes. No app imports, so they test in plain Node. */

const dayOf = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y!, m! - 1, d!); };
/** "Fri 2 Jan". */
export function shortDay(ymd: string): string {
  const d = dayOf(ymd);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}`;
}

type Dated = Pick<Mode, "label" | "ends_on"> & { starts_on?: string; kind?: ModeKind };
/** "Vacation until Mon 4 Jan", or "Vacation, Fri 1 Jan to Mon 4 Jan" while it's still to come. */
export function modeTitle(m: Dated, today: string): string {
  if (m.starts_on && m.starts_on > today) return m.starts_on === m.ends_on ? `${m.label} on ${shortDay(m.starts_on)}` : `${m.label}, ${shortDay(m.starts_on)} to ${shortDay(m.ends_on)}`;
  return m.kind === "mvd" ? m.label : m.ends_on === today ? `${m.label}, last day` : `${m.label} until ${shortDay(m.ends_on)}`;
}

/** The line under it on Today. `waiting`: slipped things kept off the screen until it ends. */
export function modeLine(kind: ModeKind, waiting: number): string {
  const base = {
    away: "Routines, chores and work are paused. Enjoy it.",
    sick: "Routines and work are paused. Rest is the plan.",
    crunch: "Wisdom and Joy are paused. They come back on their own.",
    low_mood: "Nothing far off will nag you. Go easy.",
    mvd: "Just the non-negotiables and three things.",
  }[kind];
  return waiting ? `${base} ${waiting === 1 ? "1 older thing waits" : `${waiting} older things wait`} until it ends.` : base;
}
