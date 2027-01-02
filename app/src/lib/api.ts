import { AHEAD_DAYS, calendarToSend } from "./calendarAhead";
import type { LearnCard, PlannedTrip } from "./learn";
import { fetch as streamingFetch } from "expo/fetch";
import * as Network from "expo-network";
import { AppState } from "react-native";
import { parseSse } from "./chatLogic";
import { hereNow } from "./here";
import { File } from "expo-file-system";
import { blocksQueue, failCause, failMessage, multipartBody, type MultipartPart } from "./logic";
import type { Connection } from "./settings";
import type {
  ProfileNote, ItemPerson, ItemType, Lesson, List, ListSummary, ListTemplate, Person, PersonRole,
  AskResult, MindView, Sweep, SweepRecord,
  CaptureResult, Goal, Item, JoyList, JoyMood, JoyPicks, ListName, Mode, ModeKind, PauseReason, Rating, ResumeTrigger, Season, Status_, Today, Week, WhatNowFact, WhatNowOverrides, WhatNowProfile, WhatNowResult, WhatNowSignals, YouTubeMix, YouTubeStatus,
} from "./types";

/** For status 0 (never got an answer): when the request started, whether we gave up waiting, and the phone's own error. */
export interface NetFail { startedAt: number; timedOut: boolean; detail?: string }

export class ApiError extends Error {
  /** body: the server's JSON answer, when it sent one (the Board's "pillar full" carries the cards to swap). */
  constructor(public status: number, message: string, public net?: NetFail, public body?: any) { super(message); }
}

// Android cuts open connections when LifeOS goes to the background (switching apps, the camera, the
// share sheet). Remember when that last happened, so a request that died then is told apart from a real outage.
let lastBackgroundAt = 0;
AppState.addEventListener("change", (s) => { if (s !== "active") lastBackgroundAt = Date.now(); });
const wentBackgroundSince = (t: number) => t > 0 && (lastBackgroundAt >= t || AppState.currentState !== "active");

function netError(startedAt: number, timedOut: boolean, e: unknown) {
  const detail = e instanceof Error && e.message && e.name !== "AbortError" ? e.message : undefined;
  return new ApiError(0, timedOut ? "The server took too long" : "No connection", { startedAt, timedOut, detail });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Work out why a request that got no answer failed: phone offline, server down, cut off by leaving the
 * app, too slow, or just this one request. `blocking` says whether the rest of the queue should wait.
 */
export async function diagnose(e: unknown, what: "message" | "photo" | "voice" = "message"): Promise<{ message: string; blocking: boolean }> {
  if (e instanceof ApiError && e.status >= 502) {
    return { message: `${failMessage("server_down")} (${e.status})`, blocking: true };
  }
  if (!(e instanceof ApiError) || e.status !== 0) {
    const message = e instanceof Error ? e.message : String(e);
    return { message, blocking: true };
  }
  const net = e.net ?? { startedAt: 0, timedOut: false };
  let phoneOnline: boolean | null = null;
  try {
    const st = await Network.getNetworkStateAsync();
    phoneOnline = st.isConnected === false || st.isInternetReachable === false ? false : true;
  } catch { /* unknown */ }
  let serverUp: boolean | null = null;
  const c = conn;
  if (phoneOnline !== false && c) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8_000);
    try {
      serverUp = (await fetch(c.serverUrl + "/health", { signal: ctrl.signal })).ok;
    } catch {
      serverUp = false;
    } finally {
      clearTimeout(timer);
    }
  }
  const cause = failCause({ timedOut: net.timedOut, wentBackground: wentBackgroundSince(net.startedAt), phoneOnline, serverUp });
  return { message: failMessage(cause, what, net.detail), blocking: blocksQueue(cause) };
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

/** Tells the server what this app can show: own lists, people and the new kinds (older apps get starter lists only). */
const FEATURES = { "x-lifeos-features": "organize journal places routines counts learn goals plan" } as const;

/** Called when the server says this session is no longer valid (401). The root layout sends the user to sign-in. */
let unauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) { unauthorized = fn; }
export function reportStatus(status: number, c: Connection | null) {
  if (status === 401 && c && c === conn) unauthorized?.();
}

export async function request<T>(path: string, init: RequestInit & { json?: unknown; timeoutMs?: number } = {}, c = conn): Promise<T> {
  if (!c) throw new ApiError(0, "Not connected");
  const headers: Record<string, string> = { accept: "application/json", ...FEATURES };
  if (c.token) headers.authorization = `Bearer ${c.token}`;
  if (init.json !== undefined) headers["content-type"] = "application/json";
  const startedAt = Date.now();
  let res: Response | null = null;
  // Right after LifeOS comes back to the front, Android can refuse the first connection or hand back a
  // dead pooled one. One quick second try covers that; everything the app sends is safe to repeat.
  for (let attempt = 0; !res; attempt++) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, init.timeoutMs ?? 20_000);
    try {
      res = await fetch(c.serverUrl + path, {
        ...init, signal: ctrl.signal, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
        body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      });
    } catch (e) {
      if (timedOut || attempt >= 1 || AppState.currentState !== "active") throw netError(startedAt, timedOut, e);
      await sleep(1_200);
    } finally {
      clearTimeout(timer);
    }
  }
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    reportStatus(res.status, c);
    throw new ApiError(res.status, body?.error ?? `Server error ${res.status}`, undefined, body);
  }
  return body as T;
}

/** A photo or recording's bytes. A file that can't be read is a 410: it can never be sent, so it isn't retried. */
export async function readFile(uri: string, what: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await new File(uri).arrayBuffer());
  } catch (e) {
    throw new ApiError(410, `The ${what} couldn't be read on this phone${e instanceof Error && e.message ? ` (${e.message})` : ""}`);
  }
}

/**
 * POST a multipart body built by hand, through expo/fetch (the same native client the chat stream uses).
 * React Native's FormData { uri } upload failed on the phone without ever reaching the server.
 */
export async function upload<T>(path: string, parts: MultipartPart[], timeoutMs: number, c = conn): Promise<T> {
  if (!c) throw new ApiError(0, "Not connected");
  const boundary = `lifeos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const body = multipartBody(parts, boundary);
  const startedAt = Date.now();
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    try {
      const res = await streamingFetch(c.serverUrl + path, {
        method: "POST",
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${c.token}`, accept: "application/json", "content-type": `multipart/form-data; boundary=${boundary}`, ...FEATURES },
        body: body.buffer as ArrayBuffer, // multipartBody makes a fresh, exactly-sized buffer
      });
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      if (!res.ok) {
        reportStatus(res.status, c);
        throw new ApiError(res.status, json?.error ?? `Server error ${res.status}`, undefined, json);
      }
      return json as T;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (timedOut || attempt >= 1 || AppState.currentState !== "active") throw netError(startedAt, timedOut, e);
      await sleep(1_200);
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface LinkPreview {
  url: string; site: string; title: string | null; caption: string | null; author: string | null; image: string | null;
  /** The page showed nothing without signing in (often Instagram). */
  limited: boolean;
}
export interface ShareListChip { slug: string; name: string; icon: string | null; count: number }
export interface SharePreview { preview: LinkPreview | null; guess: string | null; lists: ShareListChip[]; all: ShareListChip[] }

export interface CaptureUpload {
  clientId: string; kind: "text" | "voice" | "photo" | "share"; text?: string | null; sharedUrl?: string | null;
  sharedApp?: string | null; capturedAt: string; audioUri?: string | null; imageUris?: string[];
  /** Share sheet: the list they picked for the shared thing. */
  listSlug?: string | null;
  /** The brain dump from closing the day: save all of it, ask nothing. */
  bedtime?: boolean;
  /** Phone only: where the turn sits in Chat (an edit keeps its place), never sent. */
  sortAt?: string;
}

/** The person tapped stop while Magnus was answering. */
export class StoppedError extends Error {
  constructor() { super("Stopped"); }
}

/** Typed or dictated words with nothing attached go the streaming way, so the answer appears as it's written. */
export function canStream(u: CaptureUpload) {
  return !u.bedtime && (u.kind === "text" || u.kind === "voice") && !!u.text?.trim() && !u.audioUri && !u.imageUris?.length && !u.sharedUrl;
}

/**
 * POST /v1/captures/stream and read the answer as server-sent events. Calls onText for each new piece
 * of the answer and returns the saved result once the server has committed it.
 */
async function captureStream(
  u: CaptureUpload,
  on: { signal: AbortSignal; onText(d: string): void; onReset(): void },
): Promise<CaptureResult> {
  const c = conn;
  if (!c) throw new ApiError(0, "Not connected");
  const startedAt = Date.now();
  // Our own abort (no word from the server for a while) is told apart from the person's stop.
  const ctrl = new AbortController();
  let timedOut = false;
  let idle: ReturnType<typeof setTimeout> | null = null;
  const touch = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => { timedOut = true; ctrl.abort(); }, 45_000);
  };
  // The server keeps answering when the connection drops (leaving the app), so the stop button tells it.
  const stop = () => {
    ctrl.abort();
    void fetch(`${c.serverUrl}/v1/captures/stream/${encodeURIComponent(u.clientId)}/stop`, {
      method: "POST", headers: { authorization: `Bearer ${c.token}` },
    }).catch(() => {});
  };
  if (on.signal.aborted) throw new StoppedError();
  on.signal.addEventListener("abort", stop);
  touch();
  try {
    let res: Awaited<ReturnType<typeof streamingFetch>>;
    // The phone's calendar, so a day plan fits around it and "am I free on Thursday?" has an answer. Never blocks sending.
    const { calendar, ahead } = await phoneCalendar();
    // Where the phone is (last known, no wait), so "this is where I parked" can pin it. Kept only for a pin.
    const here = await hereNow();
    try {
      res = await streamingFetch(c.serverUrl + "/v1/captures/stream", {
        method: "POST",
        signal: ctrl.signal,
        headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json", accept: "text/event-stream", ...FEATURES },
        body: JSON.stringify({ clientId: u.clientId, kind: u.kind, text: u.text, capturedAt: u.capturedAt, ...(calendar.length ? { calendar } : {}), ...(ahead ? { calendarAhead: ahead } : {}), ...(here ? { here } : {}) }),
      });
    } catch (e) {
      if (on.signal.aborted) throw new StoppedError();
      throw netError(startedAt, timedOut, e);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let body: any = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      reportStatus(res.status, c);
      throw new ApiError(res.status, body?.error ?? `Server error ${res.status}`);
    }

    let buffer = "";
    let result: CaptureResult | null = null;
    const handle = (chunk: string) => {
      const { events, rest } = parseSse(buffer + chunk);
      buffer = rest;
      for (const e of events) {
        if (e.event === "text") on.onText((JSON.parse(e.data) as { d: string }).d);
        else if (e.event === "reset") on.onReset();
        else if (e.event === "done") result = JSON.parse(e.data) as CaptureResult;
        else if (e.event === "error") throw new ApiError(503, (JSON.parse(e.data) as { error: string }).error);
      }
    };
    try {
      const reader = res.body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          touch();
          handle(decoder.decode(value, { stream: true }));
        }
        handle(decoder.decode() + "\n\n");
      } else {
        handle((await res.text()) + "\n\n");
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (on.signal.aborted) throw new StoppedError();
      throw netError(startedAt, timedOut, e);
    }
    const done = result as CaptureResult | null;
    if (!done) throw new ApiError(0, "Connection lost while Magnus was answering", { startedAt, timedOut: false, detail: "answer cut off" });
    // Same as the plain route's 503: Magnus couldn't answer this time; keep it queued and try again.
    if (done.status === "failed") throw new ApiError(503, done.error ?? "Magnus couldn't answer");
    return done;
  } finally {
    if (idle) clearTimeout(idle);
    on.signal.removeEventListener("abort", stop);
  }
}

/** An open thing a mode would pause, or that still comes up while it's on. */
export interface ModePreviewItem { id: string; title: string; routine: boolean; pillar: string | null; due: string | null }

export const api = {
  health: (c: Connection) => request<{ ok: boolean }>("/health", { timeoutMs: 10_000 }, c),
  status: (c?: Connection) => request<Status_>("/v1/status", { timeoutMs: 15_000 }, c ?? conn),

  async capture(u: CaptureUpload) {
    const parts: MultipartPart[] = [
      { name: "clientId", value: u.clientId },
      { name: "kind", value: u.kind },
      ...(u.text ? [{ name: "text", value: u.text }] : []),
      ...(u.sharedUrl ? [{ name: "sharedUrl", value: u.sharedUrl }] : []),
      ...(u.sharedApp ? [{ name: "sharedApp", value: u.sharedApp }] : []),
      ...(u.listSlug ? [{ name: "listSlug", value: u.listSlug }] : []),
      ...(u.bedtime ? [{ name: "bedtime", value: "1" }] : []),
      { name: "capturedAt", value: u.capturedAt },
    ];
    const here = u.kind === "text" || u.kind === "voice" ? await hereNow() : null;
    if (here) parts.push({ name: "here", value: JSON.stringify(here) });
    const { ahead } = u.kind !== "share" && !u.bedtime ? await phoneCalendar() : { ahead: null };
    if (ahead) parts.push({ name: "calendarAhead", value: JSON.stringify(ahead) });
    if (u.audioUri) parts.push({ name: "audio", filename: "voice.m4a", type: "audio/mp4", bytes: await readFile(u.audioUri, "voice recording") });
    for (const [i, uri] of (u.imageUris ?? []).entries()) {
      parts.push({ name: "images", filename: `photo-${i}.jpg`, type: "image/jpeg", bytes: await readFile(uri, "photo") });
    }
    return upload<CaptureResult>("/v1/captures", parts, 90_000);
  },
  captureStream,
  undo: (captureId: string) => request<{ ok: boolean }>(`/v1/captures/${captureId}/undo`, { method: "POST" }),
  history: (before?: string) => request<{ captures: HistoryRow[] }>(`/v1/captures${before ? `?before=${encodeURIComponent(before)}` : ""}`),

  items: (q: { list?: ListName; type?: Item["type"]; since?: string; status?: string } = {}) => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null) as [string, string][]);
    return request<{ items: Item[]; serverTime: string }>(`/v1/items?${p}`);
  },
  item: (id: string) => request<{ item: Item; children: Item[] }>(`/v1/items/${id}`),
  /** clientId stays the same across retries of one add, so it never lands twice. */
  async addItemPhoto(id: string, clientId: string, uri: string) {
    return upload<Item>(`/v1/items/${id}/photos`, [
      { name: "clientId", value: clientId },
      { name: "image", filename: "photo.jpg", type: "image/jpeg", bytes: await readFile(uri, "photo") },
    ], 90_000);
  },
  removeItemPhoto: (id: string, path: string) => request<Item>(`/v1/items/${id}/photos?path=${encodeURIComponent(path)}`, { method: "DELETE" }),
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
  whatNow: (b: {
    minutesFree: number | null; notNow: string[]; signals?: WhatNowSignals; overrides?: WhatNowOverrides;
    replaces?: string | null; flips?: { key: WhatNowFact["key"]; from: string | number | null; to: string | number | null }[];
  }) => request<WhatNowResult>("/v1/what-now", { method: "POST", json: b }),
  whatNowAct: (logId: string, action: "do" | "not_now" | "done" | "closed") =>
    request<{ ok: boolean }>(`/v1/what-now/${logId}/act`, { method: "POST", json: { action } }),
  whatNowProfile: () => request<WhatNowProfile>("/v1/what-now/profile"),
  forgetWhatNow: () => request<{ ok: boolean }>("/v1/what-now/history", { method: "DELETE" }),
  session: (b: { clientId: string; itemId?: string | null; pillar?: string | null; kind: "focus" | "short_break" | "long_break"; startedAt: string; plannedMinutes: number; actualMinutes: number; completed: boolean }) =>
    request<unknown>("/v1/sessions", { method: "POST", json: b }),

  activeMode: () => request<{ mode: Mode | null; next?: Mode | null }>("/v1/modes/active"),
  previewMode: (q: { kind: ModeKind; startsOn: string; endsOn: string }) =>
    request<{ pauses: ModePreviewItem[]; stays: ModePreviewItem[] }>(`/v1/modes/preview?${new URLSearchParams(q)}`),
  startMode: (b: { kind: ModeKind; startsOn?: string; endsOn?: string; place?: string; note?: string; keep?: string[]; hold?: string[] }) =>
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

  // Share to LifeOS: what the link is and which lists to offer (most used first, best guess at the front).
  sharePreview: (b: { url: string | null; text: string | null }) =>
    request<SharePreview>("/v1/share/preview", { method: "POST", json: b, timeoutMs: 12_000 }),

  // Organize: your own lists, people, the Unsorted tray, moving things, search, what Magnus learned.
  lists: () => request<{ year: string; lists: ListSummary[] }>("/v1/lists"),
  createList: (b: { name: string; description?: string | null; template?: ListTemplate | null; icon?: string | null }) =>
    request<List>("/v1/lists", { method: "POST", json: b }),
  updateList: (slug: string, b: { name?: string; description?: string | null; template?: ListTemplate; icon?: string | null }) =>
    request<List>(`/v1/lists/${slug}`, { method: "PATCH", json: b }),
  archiveList: (slug: string) => request<{ ok: boolean }>(`/v1/lists/${slug}`, { method: "DELETE" }),
  mergeList: (slug: string, into: string) => request<{ moved: number }>(`/v1/lists/${slug}/merge`, { method: "POST", json: { into } }),
  listView: (slug: string, view: "mine" | "together" | "recommend", person?: string | null) =>
    request<{ items: (Item & { people: ItemPerson[] })[] }>(`/v1/lists/${slug}/view?view=${view}${person ? `&person=${person}` : ""}`),
  unsorted: () => request<{ items: Item[] }>("/v1/unsorted"),
  moveItem: (id: string, b: { list?: string | null; type?: ItemType; newListName?: string }) =>
    request<{ item: Item; before: Item; newList: List | null }>(`/v1/items/${id}/move`, { method: "POST", json: b }),
  confirmItem: (id: string) => request<Item>(`/v1/items/${id}/confirm`, { method: "POST" }),
  itemPeople: (id: string) => request<{ people: ItemPerson[] }>(`/v1/items/${id}/people`),
  setItemPerson: (id: string, b: { personId?: string; name?: string; role: PersonRole; remove?: boolean }) =>
    request<{ people: ItemPerson[] }>(`/v1/items/${id}/people`, { method: "POST", json: b }),
  people: () => request<{ people: Person[] }>("/v1/people"),
  person: (id: string) => request<{ person: Person; items: (Item & { role: PersonRole })[]; trips?: PlannedTrip[] }>(`/v1/people/${id}`),
  createPerson: (b: { name: string; aliases?: string[]; relation?: string | null; tastes?: string | null; birthday?: string | null; notes?: string | null }) =>
    request<Person>("/v1/people", { method: "POST", json: b }),
  updatePerson: (id: string, b: { name?: string; aliases?: string[]; relation?: string | null; tastes?: string | null; birthday?: string | null; notes?: string | null }) =>
    request<Person>(`/v1/people/${id}`, { method: "PATCH", json: b }),
  mergePerson: (id: string, into: string) => request<Person>(`/v1/people/${id}/merge`, { method: "POST", json: { into } }),
  async setPersonPhoto(id: string, uri: string) {
    return upload<Person>(`/v1/people/${id}/photo`, [{ name: "image", filename: "photo.jpg", type: "image/jpeg", bytes: await readFile(uri, "photo") }], 90_000);
  },
  removePersonPhoto: (id: string) => request<Person>(`/v1/people/${id}/photo`, { method: "DELETE" }),
  // Trips still to come, and yes or no to something Magnus wondered about a person.
  trips: () => request<{ trips: PlannedTrip[] }>("/v1/trips"),
  plannedTrip: (id: string) => request<PlannedTrip>(`/v1/trips/${id}`),
  updateTrip: (id: string, b: { place?: string; startsOn?: string | null; endsOn?: string | null; people?: string[]; addPerson?: string; note?: string | null }) =>
    request<PlannedTrip>(`/v1/trips/${id}`, { method: "PATCH", json: b }),
  deleteTrip: (id: string) => request<{ ok: boolean }>(`/v1/trips/${id}`, { method: "DELETE" }),
  answerLike: (captureId: string, b: { personId: string; text: string; answer: "yes" | "no" | null }) =>
    request<{ card: LearnCard }>(`/v1/captures/${captureId}/likes`, { method: "POST", json: b }),
  deletePerson: (id: string) => request<{ ok: boolean }>(`/v1/people/${id}`, { method: "DELETE" }),
  search: (q: string) => request<{ items: Item[] }>(`/v1/search?q=${encodeURIComponent(q)}`),
  // Weekly close: Ask (search over everything), On my mind, the Sunday sweep.
  ask: (q: string) => request<AskResult>(`/v1/ask?q=${encodeURIComponent(q)}`, { timeoutMs: 15_000 }),
  mind: () => request<MindView>("/v1/mind"),
  sweep: () => request<Sweep>("/v1/sweep"),
  closeSweep: (b: { mindClear: number; note?: string | null }) => request<SweepRecord>("/v1/sweep/close", { method: "POST", json: b }),
  lessons: () => request<{ lessons: Lesson[] }>("/v1/lessons"),
  deleteLesson: (id: string) => request<{ ok: boolean }>(`/v1/lessons/${id}`, { method: "DELETE" }),
};

export interface HistoryRow {
  id: string; client_id: string; kind: string; text: string | null; transcript: string | null; shared_url: string | null;
  status: string; reply: string | null; cards: import("./types").Card[] | null; undone_at: string | null; captured_at: string;
  feedback?: "up" | "down" | null;
}

/** The phone's calendar for the chat: today, and the coming two weeks. Nothing if access is off, slow or fails. */
async function phoneCalendar(): Promise<ReturnType<typeof calendarToSend>> {
  const now = new Date();
  try {
    const { readEvents } = await import("./calendar");
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + AHEAD_DAYS);
    const events = await Promise.race([readEvents(start, end), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
    return calendarToSend(events, now);
  } catch {
    return calendarToSend(null, now);
  }
}
