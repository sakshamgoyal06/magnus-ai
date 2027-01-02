import { request } from "./api";
import { emit } from "./bus";
import { eventsBetween } from "./calendar";
import { useCached } from "./hooks";
import type { DayPlan, PlanChange, PlanChanged, PlanUndo } from "./plan";
import { refreshItems } from "./sync";

/** The phone's calendar for that day goes along, and is never stored. */
async function calendar(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  const events = await eventsBetween(new Date(y!, m! - 1, d!), new Date(y!, m! - 1, d! + 1)).catch(() => []);
  return events.slice(0, 50).map((e) => ({ title: e.title.slice(0, 300), start: e.start.toISOString(), end: e.end.toISOString(), allDay: !!e.allDay, location: e.location?.slice(0, 300) ?? null }));
}
const send = async <T>(day: string, path: string, body: object = {}) => request<T>(`/v1/plan/${day}${path}`, { method: "POST", json: { ...body, calendar: await calendar(day) } });
/** After a change: the reminders on this phone, Today and the lists follow. */
async function changed<T>(p: Promise<T>): Promise<T> {
  const out = await p;
  void refreshItems().catch(() => {});
  emit("today", "rhythm", "items");
  return out;
}

export const planApi = {
  view: (day: string) => send<DayPlan>(day, ""),
  change: (day: string, changes: PlanChange[]) => changed(send<PlanChanged>(day, "/change", { changes })),
  say: (day: string, text: string) => changed(send<PlanChanged>(day, "/say", { text })),
  undo: (day: string, undo: PlanUndo) => changed(send<{ view: DayPlan }>(day, "/undo", { undo })),
};

/** Today and tomorrow keep a copy for offline; any other day is only looked at. A copy from another day is never shown. */
export function usePlan(day: string, slot: "today" | "tomorrow" | "other") {
  const c = useCached<DayPlan>(`plan.${slot}`, () => planApi.view(day), ["today", "rhythm"]);
  return { ...c, data: c.data?.day === day ? c.data : null };
}
