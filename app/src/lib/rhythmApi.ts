import { request } from "./api";
import { emit } from "./bus";
import type { CalEvent } from "./calendar";
import type { Rhythm, Routine, TodayRhythm } from "./rhythm";
import { refreshItems } from "./sync";

type Week = Rhythm & { routine?: Routine; applied?: string[] };

/** After a change: the reminders on this phone and Today follow. */
async function changed<T>(p: Promise<T>): Promise<T> {
  const out = await p;
  void refreshItems().catch(() => {});
  emit("today", "rhythm");
  return out;
}
const send = (method: string, path: string, json?: unknown) => changed(request<Week>(path, { method, json }));

export const rhythmApi = {
  get: () => request<Rhythm>("/v1/rhythm"),
  add: (body: object) => send("POST", "/v1/routines", body),
  edit: (id: string, body: object) => send("PATCH", `/v1/routines/${id}`, body),
  stop: (id: string) => send("DELETE", `/v1/routines/${id}`),
  log: (id: string, state: "done" | "skipped" | null) => send("POST", `/v1/routines/${id}/log`, { state }),
  apply: (ids: string[]) => send("POST", "/v1/rhythm/apply", { ids }),
  day: (t: { wake?: string; shutdown?: string }) => send("PUT", "/v1/rhythm/day", t),
  today: (events: CalEvent[]) => request<TodayRhythm>("/v1/rhythm/today", {
    method: "POST",
    json: { calendar: events.slice(0, 50).map((e) => ({ title: e.title.slice(0, 300), start: e.start.toISOString(), end: e.end.toISOString(), allDay: !!e.allDay })) },
  }),
  letSlip: (things: { kind: "routine" | "item"; id: string }[]) =>
    changed(request<{ movedTo: string | null }>("/v1/rhythm/slip", { method: "POST", json: { things } })),
};

