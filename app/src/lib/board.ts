import { ApiError, readFile, request, upload } from "./api";
import { emit } from "./bus";
import type { MultipartPart } from "./logic";
import { newId } from "./sync";
import type { Pillar } from "./theme";

/** The Board: a picture on a goal, with what could get in the way and an if-then plan. */
export interface Woop { obstacle?: string | null; plan?: string | null; obstacleWords?: string | null; planWords?: string | null }

export interface BoardCard {
  id: string; goal_id: string | null; pillar: Pillar; title: string; was_goal: string | null; image_path: string | null;
  imageUrl: string | null; woop: Woop; state: "board" | "later" | "came_true" | "let_go";
  came_true_kind: "came_true" | "close_enough" | null; came_true_at: string | null; created_at: string;
  last_shown_on: string | null; last_step: string | null; last_step_on: string | null;
  goal: { id: string; title: string; status: string; due_date: string | null; measure: string | null; current: number | null; target: number | null; unit: string | null } | null;
  goalDone: boolean; overdue: boolean; needsPlan: boolean;
}

export interface Board {
  cards: BoardCard[]; later: BoardCard[]; cameTrue: BoardCard[]; letGo: BoardCard[]; perPillar: number; photosReady: boolean;
}

/** The pillar already has its 3 cards: swap one out, or keep the new one on the Later shelf. */
export class PillarFullError extends Error {
  constructor(message: string, public pillar: Pillar, public cards: { id: string; title: string }[]) { super(message); }
}

/** Plans that work for most goals, shown when Magnus is slow or offline. The flow never waits on him. */
export const BUILT_IN_OBSTACLES = ["Not enough time", "Plans keep slipping", "Money runs short"];
export const BUILT_IN_PLANS = ["do a 10-minute version", "set a new date tonight", "tell someone and ask for help"];
const SUGGEST_WAIT_MS = 4_000;

/** The sentence on a card: "If leave doesn't get approved, then I'll ask in March." */
export function planLine(w: Woop): string | null {
  if (!w.plan) return null;
  if (!w.obstacle) return `I'll ${w.plan}`;
  const o = w.obstacle.replace(/[.]+$/, "");
  return `If ${o[0]!.toLowerCase()}${o.slice(1)}, then I'll ${w.plan.replace(/[.]+$/, "")}.`;
}

/** A card's cache key for its picture: the signed link changes every time, the stored picture doesn't. */
export const pictureSource = (c: Pick<BoardCard, "imageUrl" | "image_path">) =>
  c.imageUrl ? { uri: c.imageUrl, cacheKey: c.image_path ?? undefined } : null;

async function pictureParts(uri: string): Promise<MultipartPart[]> {
  return [{ name: "image", filename: "board.jpg", type: "image/jpeg", bytes: await readFile(uri, "picture") }];
}

export const boardApi = {
  board: () => request<Board>("/v1/board"),
  today: () => request<{ card: BoardCard | null }>("/v1/board/today"),
  card: (id: string) => request<BoardCard>(`/v1/board/cards/${id}`),

  /** clientId stays the same across retries of one add, so a second tap never makes two cards. */
  async add(a: {
    clientId: string; pictureUri: string | null; goalId?: string | null; pillar?: Pillar | null; title?: string | null;
    woop?: Woop | null; placement?: "board" | "later"; swapOutId?: string | null;
  }): Promise<BoardCard> {
    const parts: MultipartPart[] = [{ name: "clientId", value: a.clientId }];
    if (a.goalId) parts.push({ name: "goalId", value: a.goalId });
    if (a.pillar) parts.push({ name: "pillar", value: a.pillar });
    if (a.title) parts.push({ name: "title", value: a.title });
    if (a.woop) parts.push({ name: "woop", value: JSON.stringify(a.woop) });
    if (a.placement) parts.push({ name: "placement", value: a.placement });
    if (a.swapOutId) parts.push({ name: "swapOutId", value: a.swapOutId });
    if (a.pictureUri) parts.push(...(await pictureParts(a.pictureUri)));
    try {
      const card = await upload<BoardCard>("/v1/board/cards", parts, 90_000);
      emit("board");
      return card;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.full) throw new PillarFullError(e.message, e.body.pillar, e.body.cards ?? []);
      throw e;
    }
  },

  async update(id: string, p: { title?: string; goalId?: string | null; pillar?: Pillar; woop?: Woop; state?: "board" | "later"; swapOutId?: string | null }) {
    try {
      const card = await request<BoardCard>(`/v1/board/cards/${id}`, { method: "PATCH", json: p });
      emit("board");
      return card;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.body?.full) throw new PillarFullError(e.message, e.body.pillar, e.body.cards ?? []);
      throw e;
    }
  },

  async changePicture(id: string, uri: string) {
    const card = await upload<BoardCard>(`/v1/board/cards/${id}/picture`, await pictureParts(uri), 90_000);
    emit("board");
    return card;
  },

  async remove(id: string) {
    await request<{ ok: boolean }>(`/v1/board/cards/${id}`, { method: "DELETE" });
    emit("board", "today");
  },

  async cameTrue(id: string, kind: "came_true" | "close_enough") {
    const card = await request<BoardCard>(`/v1/board/cards/${id}/came-true`, { method: "POST", json: { kind } });
    emit("board", "today");
    return card;
  },

  async undoCameTrue(id: string) {
    const card = await request<BoardCard>(`/v1/board/cards/${id}/undo-came-true`, { method: "POST" });
    emit("board", "today");
    return card;
  },

  async overdue(id: string, a: { action: "push"; dueDate: string } | { action: "change_plan" } | { action: "let_go"; note?: string | null } | { action: "not_now" }) {
    const card = await request<BoardCard>(`/v1/board/cards/${id}/overdue`, { method: "POST", json: a });
    emit("board", "today");
    return card;
  },

  /**
   * Three tap options. Waits at most 4 s for Magnus, then shows the built-in three; the flow never waits on him.
   */
  async suggest(s: { stage: "obstacles" | "plans"; goalId?: string | null; pillar: Pillar; title: string; obstacle?: string | null }): Promise<{ chips: string[]; builtIn: boolean }> {
    const builtIn = { chips: s.stage === "obstacles" ? BUILT_IN_OBSTACLES : BUILT_IN_PLANS, builtIn: true };
    try {
      const r = await request<{ chips: string[]; builtIn: boolean }>("/v1/board/suggest", { method: "POST", json: s, timeoutMs: SUGGEST_WAIT_MS });
      return r.chips?.length ? r : builtIn;
    } catch {
      return builtIn;
    }
  },
};

export const newCardId = () => `card-${newId()}`;
