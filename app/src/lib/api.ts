import type { Connection } from "./settings";
import type {
  ProfileNote,
  CaptureResult, Goal, Item, JoyList, JoyMood, JoyPicks, ListName, Mode, ModeKind, PauseReason, Rating, ResumeTrigger, Season, Status_, Today, Week, WhatNowPick, YouTubeMix, YouTubeStatus,
} from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
/** True when the request never reached the server (offline, DNS, timeout). Those go to the offline queue. */
export function isOffline(err: unknown) {
  return !(err instanceof ApiError) || err.status === 0 || err.status >= 502;
}
/** The account hit today's limit (429). Keep the work queued and try again later. */
export function isLimited(err: unknown) {
  return err instanceof ApiError && err.status === 429;
}

let conn: Connection | null = null;
export function setConnection(c: Connection | null) { conn = c; }
export function getConnection() { return conn; }

/** Called when the server says this session is no longer valid (401). The root layout sends the user to sign-in. */
let unauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) { unauthorized = fn; }
export function reportStatus(status: number, c: Connection | null) {
  if (status === 401 && c && c === conn) unauthorized?.();
}

export async function request<T>(path: string, init: RequestInit & { json?: unknown; timeoutMs?: number } = {}, c = conn): Promise<T> {
  if (!c) throw new ApiError(0, "Not connected");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 20_000);
  const headers: Record<string, string> = { accept: "application/json" };
  if (c.token) headers.authorization = `Bearer ${c.token}`;
  if (init.json !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(c.serverUrl + path, {
      ...init, signal: ctrl.signal, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  } catch (e) {
    throw new ApiError(0, e instanceof Error && e.name === "AbortError" ? "The server took too long" : "No connection");
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    reportStatus(res.status, c);
    throw new ApiError(res.status, body?.error ?? `Server error ${res.status}`);
  }
  return body as T;
}

export interface CaptureUpload {
  clientId: string; kind: "text" | "voice" | "photo" | "share"; text?: string | null; sharedUrl?: string | null;
  sharedApp?: string | null; capturedAt: string; audioUri?: string | null; imageUris?: string[];
}

export const api = {
  health: (c: Connection) => request<{ ok: boolean }>("/health", { timeoutMs: 10_000 }, c),
  status: (c?: Connection) => request<Status_>("/v1/status", { timeoutMs: 15_000 }, c ?? conn),

  capture(u: CaptureUpload) {
    const form = new FormData();
    form.append("clientId", u.clientId);
    form.append("kind", u.kind);
    if (u.text) form.append("text", u.text);
    if (u.sharedUrl) form.append("sharedUrl", u.sharedUrl);
    if (u.sharedApp) form.append("sharedApp", u.sharedApp);
    form.append("capturedAt", u.capturedAt);
    // React Native's FormData takes { uri, name, type } for files.
    if (u.audioUri) form.append("audio", { uri: u.audioUri, name: "voice.m4a", type: "audio/mp4" } as unknown as Blob);
    (u.imageUris ?? []).forEach((uri, i) =>
      form.append("images", { uri, name: `photo-${i}.jpg`, type: "image/jpeg" } as unknown as Blob));
    return request<CaptureResult>("/v1/captures", { method: "POST", body: form, timeoutMs: 90_000 });
  },
  undo: (captureId: string) => request<{ ok: boolean }>(`/v1/captures/${captureId}/undo`, { method: "POST" }),
  history: (before?: string) => request<{ captures: HistoryRow[] }>(`/v1/captures${before ? `?before=${encodeURIComponent(before)}` : ""}`),

  items: (q: { list?: ListName; type?: Item["type"]; since?: string; status?: string } = {}) => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null) as [string, string][]);
    return request<{ items: Item[]; serverTime: string }>(`/v1/items?${p}`);
  },
  item: (id: string) => request<{ item: Item; children: Item[] }>(`/v1/items/${id}`),
  createItem: (b: Partial<Omit<Item, "id">> & { type: Item["type"]; title: string; dueDate?: string | null; remindAt?: string | null; goalId?: string | null }) =>
    request<Item>("/v1/items", { method: "POST", json: b }),
  updateItem: (id: string, b: Record<string, unknown>) => request<Item>(`/v1/items/${id}`, { method: "PATCH", json: b }),
  status_: (id: string, b:
    | { action: "start" } | { action: "resume" } | { action: "reopen" }
    | { action: "done"; rating?: Rating; note?: string }
    | { action: "pause"; reason: PauseReason; note?: string; resume?: ResumeTrigger }
    | { action: "drop"; note?: string }) => request<Item>(`/v1/items/${id}/status`, { method: "POST", json: b }),
  progress: (id: string, b: { add?: number; set?: number; stage?: string }) => request<Item>(`/v1/items/${id}/progress`, { method: "POST", json: b }),
  deleteItem: (id: string) => request<{ ok: boolean }>(`/v1/items/${id}`, { method: "DELETE" }),
  restoreItem: (id: string) => request<{ ok: boolean }>(`/v1/items/${id}/restore`, { method: "POST" }),

  today: () => request<Today>("/v1/today"),
  score: (b: { tap: "good" | "okay" | "low" } | { score: number }) => request<unknown>("/v1/day/score", { method: "POST", json: b }),
  approveDay: () => request<unknown>("/v1/day/approve", { method: "POST", json: {} }),
  shutdown: (note: string | null) => request<unknown>("/v1/day/shutdown", { method: "POST", json: { note } }),
  whatNow: (b: { minutesFree: number | null; notNow: string[] }) => request<{ pick: WhatNowPick | null }>("/v1/what-now", { method: "POST", json: b }),
  session: (b: { clientId: string; itemId?: string | null; pillar?: string | null; kind: "focus" | "short_break" | "long_break"; startedAt: string; plannedMinutes: number; actualMinutes: number; completed: boolean }) =>
    request<unknown>("/v1/sessions", { method: "POST", json: b }),

  activeMode: () => request<{ mode: Mode | null }>("/v1/modes/active"),
  startMode: (b: { kind: ModeKind; endsOn?: string; place?: string; note?: string }) =>
    request<{ mode: Mode; pausedIds: string[] }>("/v1/modes", { method: "POST", json: b }),
  endMode: (id: string) => request<unknown>(`/v1/modes/${id}/end`, { method: "POST" }),

  goals: () => request<{ goals: Goal[]; season: Season | null }>("/v1/goals"),
  profile: () => request<{ notes: ProfileNote[] }>("/v1/profile"),
  saveProfile: (notes: Omit<ProfileNote, "updated_at">[]) => request<{ notes: ProfileNote[] }>("/v1/profile", { method: "PUT", json: { notes } }),
  saveGoal: (b: Partial<Goal> & { pillar: Goal["pillar"]; title: string }) => request<Goal>("/v1/goals", { method: "POST", json: b }),
  focusGoal: (id: string) => request<Goal>(`/v1/goals/${id}/focus`, { method: "POST" }),
  closeGoal: (id: string, status: "done" | "dropped", reason?: string) => request<Goal>(`/v1/goals/${id}/close`, { method: "POST", json: { status, reason } }),
  season: () => request<{ season: Season | null }>("/v1/season"),
  saveSeason: (b: Partial<Omit<Season, "id" | "set_on" | "review_on">>) => request<Season>("/v1/season", { method: "PUT", json: b }),

  week: () => request<Week>("/v1/week"),
  listsSummary: () => request<{ year: string; lists: { list: ListName; want: number; doing: number; done_this_year: number }[] }>("/v1/lists/summary"),
  surprise: (list: ListName, minutesFree?: number, skip: string[] = []) => {
    const p = new URLSearchParams();
    if (minutesFree != null) p.set("minutesFree", String(minutesFree));
    if (skip.length) p.set("skip", skip.join(","));
    return request<{ pick: Item | null }>(`/v1/lists/${list}/surprise?${p}`);
  },

  // YouTube / YouTube Music: private "LifeOS Watch" and "LifeOS Songs" playlists, picks and mood mixes.
  youtube: () => request<YouTubeStatus>("/v1/youtube"),
  addToYouTube: (id: string) => request<Item>(`/v1/items/${id}/youtube`, { method: "POST", json: {}, timeoutMs: 45_000 }),
  removeFromYouTube: (id: string) => request<Item>(`/v1/items/${id}/youtube`, { method: "DELETE" }),
  youtubeSync: (list: JoyList) => request<{ added: Item[]; missed: string[] }>("/v1/google/youtube/sync", { method: "POST", json: { list }, timeoutMs: 90_000 }),
  youtubePull: (list: JoyList) => request<{ imported: Item[] }>("/v1/youtube/pull", { method: "POST", json: { list }, timeoutMs: 60_000 }),
  joyPicks: (b: { minutesFree: number | null; mood?: JoyMood; company?: "alone" | "with_people"; lists?: JoyList[]; skip?: string[] }) =>
    request<JoyPicks>("/v1/joy/picks", { method: "POST", json: b, timeoutMs: 30_000 }),
  youtubeMix: (b: { mood: JoyMood; minutes?: number; title?: string }) =>
    request<YouTubeMix>("/v1/youtube/mix", { method: "POST", json: b, timeoutMs: 90_000 }),
};

export interface HistoryRow {
  id: string; client_id: string; kind: string; text: string | null; transcript: string | null; shared_url: string | null;
  status: string; reply: string | null; cards: import("./types").Card[] | null; undone_at: string | null; captured_at: string;
}
