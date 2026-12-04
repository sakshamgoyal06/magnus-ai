import { useEffect, useState } from "react";
import { emit, on, useTopic } from "./bus";

/**
 * Magnus's answer while it's being written. Kept in memory, not SQLite: it changes many times a
 * second, and only the final answer is saved. Keyed by the id of the message being answered.
 */
export interface LiveReply { text: string; phase: "waiting" | "writing" }

const live = new Map<string, LiveReply>();
const stops = new Map<string, AbortController>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Re-render at most ~25 times a second while words stream in. */
function changed(now = false) {
  if (now) {
    if (timer) { clearTimeout(timer); timer = null; }
    emit("live");
    return;
  }
  if (timer) return;
  timer = setTimeout(() => { timer = null; emit("live"); }, 40);
}

export function startLive(id: string, stop: AbortController) {
  live.set(id, { text: "", phase: "waiting" });
  stops.set(id, stop);
  changed(true);
}
export function appendLive(id: string, d: string) {
  const r = live.get(id);
  if (!r) return;
  live.set(id, { text: r.text + d, phase: "writing" });
  changed();
}
/** The cheap model's answer is being replaced by the smarter one: start the words over. */
export function resetLive(id: string) {
  if (live.has(id)) { live.set(id, { text: "", phase: "waiting" }); changed(true); }
}
export function endLive(id: string): string {
  const text = live.get(id)?.text ?? "";
  live.delete(id);
  stops.delete(id);
  changed(true);
  return text;
}
export function liveReply(id: string): LiveReply | null { return live.get(id) ?? null; }

/** The message Magnus is answering right now, if any. */
export function answering(): string | null {
  for (const id of live.keys()) return id;
  return null;
}

/** Stop button: stop Magnus mid-answer. What he wrote so far stays on screen. */
export function stopReply(id = answering()) {
  if (!id) return false;
  const s = stops.get(id);
  if (!s) return false;
  s.abort();
  return true;
}

export function useLive(id?: string | null): LiveReply | null {
  useTopic("live");
  return id ? live.get(id) ?? null : null;
}
/** Which message is being answered. Re-renders only when that changes, not on every new word. */
export function useAnswering(): string | null {
  const [id, setId] = useState(answering);
  useEffect(() => on("live", () => setId(answering())), []);
  return id;
}
