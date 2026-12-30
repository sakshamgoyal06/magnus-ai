import { request } from "./api";
import { emit } from "./bus";
import { setKv } from "./db";
import { goalBody, lockBody, milestoneBody, stepBody, trackBody, type ChangeKind, type FailSafe, type Fit, type PTrack, type ToSetUp, type PathDraft, type PathView, type PMilestone, type PStep, type Question, type WeekTry } from "./path";
import { ymd } from "./logic";
import { call, callOrThrow, newId, refreshItems } from "./sync";
import type { Item, Rating } from "./types";

/** After a change: the reminder on this phone carries the new step, and every screen follows. */
async function changed<T>(p: Promise<T>): Promise<T> {
  const out = await p;
  await refreshItems().catch(() => {});
  emit("today", "items", "rhythm", "paths");
  return out;
}
/** Writing a plan takes Magnus up to a minute; the server falls back to a built-in one if it can't. */
const SLOW = 75_000;
const post = <T,>(path: string, json: unknown, timeoutMs?: number) => request<T>(path, { method: "POST", json, timeoutMs });
const send = (id: string, what: string, json: unknown = {}, method = "POST", timeoutMs?: number) =>
  changed(request<PathView>(`/v1/paths/${id}/${what}`, { method, json, timeoutMs }));

const when = (d: PathDraft) => ({ days: d.days, minutes: d.minutes, part: d.part === "any" ? null : d.part });
export interface Laid { milestones: PMilestone[]; fit: Fit; week: WeekTry }

export const pathApi = {
  list: () => request<{ paths: PathView[] }>("/v1/paths"),
  get: (id: string) => request<PathView>(`/v1/paths/${id}`),
  questions: (d: PathDraft) => post<{ questions: Question[] }>("/v1/paths/questions", { goal: goalBody(d) }, 30_000),
  draft: (d: PathDraft, feedback?: string) => post<Laid & { small: string; obstacles: FailSafe[]; by: "magnus" | "built_in"; tracks?: PTrack[]; byWorkout?: boolean; doneMeans?: string | null }>("/v1/paths/draft", {
    goal: goalBody(d), ...when(d), answers: Object.entries(d.answers).filter(([, a]) => a.trim()).map(([q, a]) => ({ q, a: a.trim() })), feedback: feedback?.trim() || null,
  }, SLOW),
  fit: (d: PathDraft) => post<Laid>("/v1/paths/fit", { milestones: d.milestones.filter((m) => m.title.trim()).map(milestoneBody), due: d.due, goalId: d.goalId, tracks: (d.tracks ?? []).map(trackBody), ...when(d) }),
  lock: (d: PathDraft) => changed(post<PathView>("/v1/paths", lockBody(d))),
  /** Offline it's kept and sent later, counted for the day it was tapped. Null: not sent yet. */
  tick: (p: PathView, kind: "step" | "small" | null) =>
    changed(call<PathView>({ method: "POST", path: `/v1/paths/${p.goal.id}/tick`, json: { kind, day: ymd(new Date()), had: p.today.did.length } })),
  reached: (p: PathView, milestoneId = p.currentId) => changed(post<{ path: PathView; finished: boolean }>(`/v1/paths/${p.goal.id}/reached`, { milestoneId })),
  /** "Not yet": open a milestone again, or go on although the number is there. */
  reopen: (id: string, milestoneId: string) => send(id, "reopen", { milestoneId }),
  milestones: (id: string, milestones: PMilestone[], tracks: PTrack[], measure?: string | null) =>
    send(id, "milestones", { milestones: milestones.map(milestoneBody), tracks: tracks.map(trackBody), ...(measure !== undefined ? { measure } : {}) }, "PUT"),
  /** What they did. Offline it's kept and sent later; its key makes sure it counts once. Null: not sent yet. */
  log: (id: string, b: LogBody) => { const key = newId(); return changed(callOrThrow<PathView>({ method: "POST", path: `/v1/paths/${id}/log`, json: { key, ...b } }, key)); },
  editLog: (id: string, logId: string, b: { note?: string | null; amount?: number | null }) => send(id, `log/${logId}`, b, "PATCH"),
  removeLog: (id: string, logId: string) => changed(request<PathView>(`/v1/paths/${id}/log/${logId}`, { method: "DELETE" })),
  /** It's finished: a new thing with its words, or one already on the list. */
  finish: (id: string, b: { itemId?: string | null; title?: string | null; text?: string | null; rating?: Rating | null; day?: string; tick?: boolean }) => {
    const key = newId();
    return changed(callOrThrow<{ path: PathView; item: Item }>({ method: "POST", path: `/v1/paths/${id}/results`, json: { key, ...b } }, key));
  },
  count: (id: string, itemId: string, count: boolean) => send(id, `results/${itemId}`, { count }, "PUT"),
  toSetUp: () => request<{ goals: ToSetUp[] }>("/v1/paths/setup"),
  steps: (id: string, steps: PStep[]) => send(id, "steps", { steps: steps.filter((s) => s.title.trim()).map(stepBody) }, "PUT"),
  next: (id: string, feedback?: string) => post<{ steps: Omit<PStep, "id">[]; by: "magnus" | "built_in" }>(`/v1/paths/${id}/next`, { feedback: feedback?.trim() || null }, SLOW),
  change: (p: PathView, kind: ChangeKind, reason?: string | null) => send(p.goal.id, "change", { kind, reason: reason?.trim() || null, had: p.changes.length }, "POST", 60_000),
  keep: (id: string) => send(id, "keep"),
  restart: (id: string) => send(id, "restart"),
};

export interface LogBody { note?: string | null; amount?: number | null; trackId?: string | null; itemId?: string | null; day: string; tick?: "step" | "small" | null; had?: number }

/** Put a fresh view where the path's own page reads it from, so it opens at once. */
export const keepView = (p: PathView) => setKv(`path.${p.goal.id}`, p);
