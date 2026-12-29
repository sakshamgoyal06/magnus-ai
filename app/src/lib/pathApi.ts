import { request } from "./api";
import { emit } from "./bus";
import { setKv } from "./db";
import { goalBody, lockBody, milestoneBody, stepBody, type ChangeKind, type FailSafe, type Fit, type PathDraft, type PathView, type PMilestone, type PStep, type Question, type WeekTry } from "./path";
import { ymd } from "./logic";
import { call, refreshItems } from "./sync";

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
  draft: (d: PathDraft, feedback?: string) => post<Laid & { small: string; obstacles: FailSafe[]; by: "magnus" | "built_in" }>("/v1/paths/draft", {
    goal: goalBody(d), ...when(d), answers: Object.entries(d.answers).filter(([, a]) => a.trim()).map(([q, a]) => ({ q, a: a.trim() })), feedback: feedback?.trim() || null,
  }, SLOW),
  fit: (d: PathDraft) => post<Laid>("/v1/paths/fit", { milestones: d.milestones.filter((m) => m.title.trim()).map(milestoneBody), due: d.due, goalId: d.goalId, ...when(d) }),
  lock: (d: PathDraft) => changed(post<PathView>("/v1/paths", lockBody(d))),
  /** Offline it's kept and sent later, counted for the day it was tapped. Null: not sent yet. */
  tick: (p: PathView, kind: "step" | "small" | null) =>
    changed(call<PathView>({ method: "POST", path: `/v1/paths/${p.goal.id}/tick`, json: { kind, day: ymd(new Date()), had: p.today.did.length } })),
  reached: (p: PathView) => changed(post<{ path: PathView; finished: boolean }>(`/v1/paths/${p.goal.id}/reached`, { milestoneId: p.currentId })),
  steps: (id: string, steps: PStep[]) => send(id, "steps", { steps: steps.filter((s) => s.title.trim()).map(stepBody) }, "PUT"),
  next: (id: string, feedback?: string) => post<{ steps: Omit<PStep, "id">[]; by: "magnus" | "built_in" }>(`/v1/paths/${id}/next`, { feedback: feedback?.trim() || null }, SLOW),
  change: (p: PathView, kind: ChangeKind, reason?: string | null) => send(p.goal.id, "change", { kind, reason: reason?.trim() || null, had: p.changes.length }, "POST", 60_000),
  keep: (id: string) => send(id, "keep"),
  restart: (id: string) => send(id, "restart"),
};

/** Put a fresh view where the path's own page reads it from, so it opens at once. */
export const keepView = (p: PathView) => setKv(`path.${p.goal.id}`, p);
