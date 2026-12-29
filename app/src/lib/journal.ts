import type { IconName } from "./icons/glyphs";
import { Directory, File, Paths } from "expo-file-system";
import { readFile, request, upload } from "./api";
import type { MultipartPart } from "./logic";
import { emit } from "./bus";
import { enqueue, local } from "./db";
import { closingDay, type MoodDay } from "./evening";
import { flush, newId, refreshItems } from "./sync";
import type { Counted } from "./weekBook";

/**
 * The journal on the phone. Every entry goes to the outbox first (works offline), and the phone
 * keeps its own copy of entries so the Journal tab opens instantly. Journal text stays on the
 * phone and the LifeOS server only.
 */

export interface JournalEntry {
  id: string;
  client_id: string;
  entry_date: string;
  kind: "voice" | "text" | "mood";
  original_text: string | null;
  transcript: string | null;
  status: "received" | "structured" | "failed";
  mood: number | null;
  energy: number | null;
  feelings: string[];
  themes: string[];
  wins: string[];
  struggles: string[];
  gratitude: string[];
  people: string[];
  summary: string | null;
  reply: string | null;
  edited_at: string | null;
  captured_at: string;
  structured: {
    createdThreadIds: string[];
    solvedSuggestions: { id: string; title: string }[];
    recall: Recall | null;
    welcomeBack: boolean;
    counted?: Counted[];
  } | null;
}

export interface Recall { reflectionId: string; threadId: string; title: string; text: string; quote: string | null }

export interface EntryView {
  entry: JournalEntry;
  threads: { id: string; title: string; status: string; isNew: boolean }[];
  solvedSuggestions: { id: string; title: string }[];
  recall: Recall | null;
  welcomeBack: boolean;
  counted?: Counted[];
}

export interface Thread {
  id: string; title: string; kind: "problem" | "worry" | "hope"; status: "open" | "easing" | "solved";
  first_seen: string; last_seen: string; solved_on: string | null; solved_entry_id: string | null; mentions: number; days: number;
}
export interface ThreadDetail {
  thread: Thread;
  mentions: { entry_id: string; entry_date: string; summary: string | null; mood: number | null; sentiment: number; quote: string | null }[];
}
export interface Reflection { id: string; kind: string; text: string; thread_id: string | null; entry_id: string | null }
export interface Patterns {
  days: { day: string; mood: number | null; energy: number | null; entries: number }[];
  weekdays: { dow: number; mood: number; days: number }[];
  best: { theme: string; days: number; mood: number }[];
  low: { theme: string; days: number; mood: number }[];
  threads: { open: number; solved: number; avg_days: number | null };
  weekly: { text: string; created_at: string } | null;
}

/** A row in the phone's journal list: the server's entry once sent, or the words while sending. */
export interface LocalEntry {
  clientId: string;
  state: "sending" | "queued" | "sent" | "failed";
  createdAt: string;
  view: EntryView | null;
  words: string | null;
  kind: JournalEntry["kind"];
  mood: number | null;
}

export const MOOD_LABELS = ["Very low", "Low", "Okay", "Good", "Great"] as const;
export const ENERGY_LABELS = ["Drained", "Low", "Steady", "High", "Buzzing"] as const;
export const moodLabel = (m: number | null) => (m == null ? "—" : MOOD_LABELS[m + 2]);
export const energyLabel = (m: number | null) => (m == null ? "—" : ENERGY_LABELS[m + 2]);

/** A mood as weather: it passes, and nobody is to blame for it. Never a colour, since colours mean pillars. */
export function moodIcon(m: number | null): IconName {
  if (m == null) return "circle";
  if (m <= -1.5) return "cloud-lightning";
  if (m <= -0.5) return "cloud-rain";
  if (m < 0.5) return "cloud";
  if (m < 1.5) return "cloud-sun";
  return "sun";
}

/** The day an entry is about: the server's, or until it's sent, the day it was said (which runs to 4 in the morning). */
export const entryDay = (e: LocalEntry) => e.view?.entry.entry_date.slice(0, 10) ?? closingDay(new Date(e.createdAt));

/** Days with entries and their average mood, from the phone's own copy, so it works offline. */
export function moodDays(entries: LocalEntry[]): MoodDay[] {
  const by = new Map<string, { n: number; moods: number[] }>();
  for (const e of entries) {
    const d = by.get(entryDay(e)) ?? { n: 0, moods: [] };
    d.n++;
    const m = e.view?.entry.mood ?? e.mood;
    if (m != null) d.moods.push(m);
    by.set(entryDay(e), d);
  }
  return [...by].map(([day, d]) => ({ day, entries: d.n, mood: d.moods.length ? d.moods.reduce((a, b) => a + b, 0) / d.moods.length : null }));
}

// ---------- server calls ----------
export const journalApi = {
  candidates: () => request<{ candidates: { captureId: string; index: number; text: string; at: string }[] }>("/v1/journal/candidates"),
  decideCandidate: (captureId: string, index: number, keep: boolean) =>
    request<{ entry: JournalEntry | null }>(`/v1/journal/candidates/${captureId}/${index}`, { method: "POST", json: { keep } }),
  entries: (before?: string) =>
    request<{ entries: JournalEntry[] }>(`/v1/journal/entries${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  entry: (id: string) => request<{ entry: JournalEntry; threads: { id: string; title: string; status: string; quote: string | null }[] }>(`/v1/journal/entries/${id}`),
  edit: (id: string, b: Partial<Pick<JournalEntry, "mood" | "energy" | "feelings" | "themes" | "wins" | "struggles" | "gratitude" | "people" | "summary">>) =>
    request<JournalEntry>(`/v1/journal/entries/${id}`, { method: "PATCH", json: b }),
  remove: (id: string) => request<{ ok: boolean }>(`/v1/journal/entries/${id}`, { method: "DELETE" }),
  uncount: (id: string, countId: string) => request<EntryView>(`/v1/journal/entries/${id}/uncount`, { method: "POST", json: { countId } }),
  threads: () => request<{ threads: Thread[] }>("/v1/journal/threads"),
  thread: (id: string) => request<ThreadDetail>(`/v1/journal/threads/${id}`),
  solve: (id: string, entryId?: string) => request<ThreadDetail>(`/v1/journal/threads/${id}/solve`, { method: "POST", json: { entryId: entryId ?? null } }),
  reopen: (id: string) => request<ThreadDetail>(`/v1/journal/threads/${id}/reopen`, { method: "POST", json: {} }),
  rename: (id: string, title: string) => request<ThreadDetail>(`/v1/journal/threads/${id}/rename`, { method: "POST", json: { title } }),
  merge: (id: string, into: string) => request<ThreadDetail>(`/v1/journal/threads/${id}/merge`, { method: "POST", json: { into } }),
  reflection: () => request<{ reflection: Reflection | null }>("/v1/journal/reflection"),
  react: (id: string, reaction: "helpful" | "not_helpful" | null) =>
    request<{ ok: boolean }>(`/v1/journal/reflections/${id}/react`, { method: "POST", json: { reaction } }),
  patterns: () => request<Patterns>("/v1/journal/patterns"),
  export: () => request<unknown>("/v1/journal/export", { timeoutMs: 60_000 }),
  deleteAll: () => request<{ ok: boolean }>("/v1/journal/delete-all", { method: "POST", json: { confirm: "delete my journal" } }),
};

export interface JournalUpload { clientId: string; kind: JournalEntry["kind"]; text?: string | null; mood?: number | null; capturedAt: string; audioUri?: string | null }

export async function uploadJournal(u: JournalUpload) {
  const parts: MultipartPart[] = [
    { name: "clientId", value: u.clientId },
    { name: "kind", value: u.kind },
    ...(u.text ? [{ name: "text", value: u.text }] : []),
    ...(u.mood != null ? [{ name: "mood", value: String(u.mood) }] : []),
    { name: "capturedAt", value: u.capturedAt },
  ];
  if (u.audioUri) parts.push({ name: "audio", filename: "journal.m4a", type: "audio/mp4", bytes: await readFile(u.audioUri, "voice recording") });
  return upload<EntryView>("/v1/journal/entries", parts, 120_000);
}

// ---------- the phone's copy ----------
type Row = { client_id: string; id: string | null; state: string; created_at: string; json: string };
const toLocal = (r: Row): LocalEntry => {
  const j = JSON.parse(r.json) as { view: EntryView | null; words: string | null; kind: JournalEntry["kind"]; mood: number | null };
  return { clientId: r.client_id, state: r.state as LocalEntry["state"], createdAt: r.created_at, ...j };
};

export function localEntries(limit = 300): LocalEntry[] {
  return local().getAllSync<Row>("select * from journal order by created_at desc limit ?", [limit]).map(toLocal);
}
export function localEntry(clientId: string): LocalEntry | null {
  const r = local().getFirstSync<Row>("select * from journal where client_id = ?", [clientId]);
  return r ? toLocal(r) : null;
}
export function localEntryById(id: string): LocalEntry | null {
  const r = local().getFirstSync<Row>("select * from journal where id = ?", [id]);
  return r ? toLocal(r) : null;
}
function putLocal(e: LocalEntry) {
  local().runSync(
    "insert or replace into journal (client_id, id, state, created_at, json) values (?,?,?,?,?)",
    [e.clientId, e.view?.entry.id ?? null, e.state, e.createdAt,
     JSON.stringify({ view: e.view, words: e.words, kind: e.kind, mood: e.mood })],
  );
}
/** Words from closing the day with no connection: shown in the Journal as waiting until the server has them. */
export function keepUnsent(e: Pick<LocalEntry, "clientId" | "words" | "mood" | "kind">) {
  putLocal({ ...e, state: "queued", createdAt: new Date().toISOString(), view: null });
}
export function setLocalState(clientId: string, state: LocalEntry["state"]) {
  local().runSync("update journal set state = ? where client_id = ?", [state, clientId]);
}
export function removeLocal(clientId: string) { local().runSync("delete from journal where client_id = ?", [clientId]); }
/** Entries a chat message became (client ids chat-<captureId>-<n>), for when that message is undone. */
export function removeChatEntries(captureId: string) { local().runSync("delete from journal where client_id like ?", [`chat-${captureId}-%`]); }
export function clearLocalJournal() { local().runSync("delete from journal where state = 'sent'"); }

/** After an edit: keep the phone's copy in step. */
export function patchLocalEntry(entry: JournalEntry) {
  const e = localEntry(entry.client_id);
  if (!e) return;
  putLocal({ ...e, view: e.view ? { ...e.view, entry } : { entry, threads: [], solvedSuggestions: [], recall: null, welcomeBack: false } });
}

/** Something ticked or moved from the journal: lists, Today, routines and goals show it, and reminders move with it. */
export async function refreshCounted() {
  await refreshItems().catch(() => {});
  emit("items", "today", "rhythm", "paths");
}

/** Undo one thing an entry counted. The entry stays. */
export async function uncountEntry(entryId: string, countId: string): Promise<{ counted: Counted[] }> {
  const view = await journalApi.uncount(entryId, countId);
  patchLocalEntry(view.entry);
  emit("journal");
  void refreshCounted();
  return { counted: view.entry.structured?.counted ?? [] };
}

export function onJournalSent(u: JournalUpload, view: EntryView) {
  const e = localEntry(u.clientId);
  putLocal({
    clientId: u.clientId, state: "sent", createdAt: u.capturedAt, view, words: e?.words ?? u.text ?? null, kind: u.kind, mood: view.entry.mood,
  });
  if (view.entry.structured?.counted?.length) void refreshCounted();
  if (u.audioUri?.includes("/outbox/")) { try { new File(u.audioUri).delete(); } catch { /* gone */ } }
}

/** Pull entries from the server (last 60 days cached) so a reinstall or a second phone fills in. */
export async function refreshJournal() {
  const { entries } = await journalApi.entries();
  const d = local();
  d.withTransactionSync(() => {
    for (const entry of entries) {
      const r = d.getFirstSync<Row>("select * from journal where client_id = ?", [entry.client_id]);
      const prev = r ? toLocal(r) : null;
      const view: EntryView = prev?.view
        ? { ...prev.view, entry }
        : { entry, threads: [], solvedSuggestions: entry.structured?.solvedSuggestions ?? [], recall: entry.structured?.recall ?? null, welcomeBack: false };
      if (prev && prev.state !== "sent" && entry.status === "received") continue;
      d.runSync("insert or replace into journal (client_id, id, state, created_at, json) values (?,?,?,?,?)",
        [entry.client_id, entry.id, "sent", entry.captured_at,
         JSON.stringify({ view, words: entry.original_text ?? entry.transcript, kind: entry.kind, mood: entry.mood })]);
    }
    const cutoff = new Date(Date.now() - 60 * 86_400_000).toISOString();
    d.runSync("delete from journal where state = 'sent' and created_at < ?", [cutoff]);
  });
  emit("journal");
}

function keepAudio(uri: string, clientId: string) {
  try {
    const dir = new Directory(Paths.document, "outbox");
    dir.create({ idempotent: true, intermediates: true });
    const dest = new File(dir, `${clientId}.m4a`);
    new File(uri).copySync(dest);
    return dest.uri;
  } catch {
    return uri;
  }
}

/** Write a journal entry: words or a voice note or a one-tap mood. Goes through the outbox. */
export async function journal(e: { kind: JournalEntry["kind"]; text?: string | null; audioUri?: string | null; mood?: number | null }) {
  const clientId = newId();
  const capturedAt = new Date().toISOString();
  const audioUri = e.audioUri ? keepAudio(e.audioUri, clientId) : null;
  putLocal({ clientId, state: "sending", createdAt: capturedAt, view: null, words: e.text ?? null, kind: e.kind, mood: e.mood ?? null });
  const upload: JournalUpload = { clientId, kind: e.kind, text: e.text ?? null, mood: e.mood ?? null, capturedAt, audioUri };
  enqueue(clientId, "journal", upload);
  emit("journal", "outbox");
  void flush();
  return clientId;
}

/** Undo on the entry card: removes the entry (and threads it started) on the server and here. */
export async function undoJournal(e: LocalEntry) {
  if (e.view) await journalApi.remove(e.view.entry.id);
  removeLocal(e.clientId);
  emit("journal");
}

export { journalPrefix } from "./logic";
