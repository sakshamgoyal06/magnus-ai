import { useEffect, useReducer } from "react";

/** A tiny event bus: screens re-render when data they show changes (chat, items, today, outbox). */
type Topic = "chat" | "live" | "composer" | "items" | "today" | "outbox" | "focus" | "connection" | "week" | "journal" | "spends" | "account" | "signedOut" | "lists" | "people" | "board" | "year" | "places" | "rhythm" | "paths" | "trips";
const listeners = new Map<Topic, Set<() => void>>();

export function emit(...topics: Topic[]) {
  for (const t of topics) listeners.get(t)?.forEach((fn) => fn());
}
export function on(topic: Topic, fn: () => void) {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic)!.add(fn);
  return () => { listeners.get(topic)!.delete(fn); };
}
export function useTopic(...topics: Topic[]): number {
  const [n, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const offs = topics.map((t) => on(t, bump));
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topics.join(",")]);
  return n;
}
