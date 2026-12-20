import { request } from "./api";
import { emit } from "./bus";
import type { Breakdown, YPillar } from "./newYear";
import type { Goal } from "./types";

export interface YearStats {
  year: number; captures: number; daysCaptured: number; itemsDone: number; journal: number; goalsDone: number; goalsDropped: number;
  cameTrue: number; people: number; listsAdded: number; bestMonth: { month: number; captures: number } | null; longestStreak: number;
}

export interface JourneyState {
  year: number | null; closing: number | null; offer: boolean;
  review: { status: "started" | "done" | "skipped"; word: string | null; snoozed_until: string | null } | null;
  stats: YearStats | null; goals: Goal[];
  doneThisYear: { id: string; title: string; pillar: YPillar }[];
  cameTrue: { id: string; title: string; pillar: YPillar }[];
  letter: { text: string; written: string; year: number } | null;
  northStar: string | null;
}

export interface FinishResult { goals: { id: string; title: string; pillar: YPillar; habitItemId: string | null }[]; closed: string[]; seasonId: string | null }

/** Magnus is given this long to break a goal down; the built-in breakdown is already on screen. */
const BREAKDOWN_WAIT_MS = 6_000;

export const yearApi = {
  journey: (force = false) => request<JourneyState>(`/v1/year/journey${force ? "?force=1" : ""}`, { timeoutMs: 15_000 }),
  async snooze(year: number, kind: "later" | "skip") {
    await request(`/v1/year/snooze`, { method: "POST", json: { year, kind } });
    emit("year");
  },
  async breakdown(b: { pillar: YPillar; title: string; why?: string | null; measure?: string | null; year: number }): Promise<Breakdown | null> {
    try {
      const out = await request<{ breakdown: Breakdown | null }>(`/v1/year/breakdown`, { method: "POST", json: b, timeoutMs: BREAKDOWN_WAIT_MS });
      return out.breakdown;
    } catch {
      return null;
    }
  },
  async finish(body: unknown): Promise<FinishResult> {
    const out = await request<FinishResult>(`/v1/year/finish`, { method: "POST", json: body, timeoutMs: 45_000 });
    emit("year", "today", "items", "board");
    return out;
  },
};
