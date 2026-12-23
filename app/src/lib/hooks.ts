import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { isOffline } from "./api";
import { on } from "./bus";
import { getKv, setKv } from "./db";
import { sharedLoads } from "./sharedLoad";

const load = sharedLoads();

/**
 * Show the last saved copy at once, then refresh from the server when the screen is focused or
 * one of the topics changes. Offline, the saved copy stays on screen with an "offline" flag.
 */
export function useCached<T>(key: string, fetcher: () => Promise<T>, topics: Parameters<typeof on>[0][] = []) {
  const [data, setData] = useState<T | null>(() => getKv<T>(key));
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;

  const run = useCallback(async (changed: boolean) => {
    setLoading(true);
    try {
      const fresh = await load(key, () => fetchRef.current(), changed);
      setKv(key, fresh);
      setData(fresh);
      setOffline(false);
      setError(null);
    } catch (e) {
      if (isOffline(e)) setOffline(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [key]);
  const refresh = useCallback(() => run(true), [run]);

  useFocusEffect(useCallback(() => { void run(false); }, [run]));
  useEffect(() => {
    const offs = topics.map((t) => on(t, () => void refresh()));
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, topics.join(",")]);

  return { data, setData, loading, offline, error, refresh };
}

/** A ticking clock for timers and "now" lines. */
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
