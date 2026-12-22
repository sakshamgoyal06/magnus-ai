/**
 * Stock pictures for a goal, from Openverse (openly licensed images from Flickr, Wikimedia Commons and
 * others; no key needed). The New Year journey shows them as "picked for this goal" so a goal can get
 * a picture in one tap. Each comes with its creator and licence, shown under the picture.
 */

export interface StockPicture { id: string; thumb: string; url: string; title: string | null; credit: string | null; license: string; landing: string | null }

type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

interface OvResult {
  id?: string; title?: string | null; url?: string; thumbnail?: string | null; creator?: string | null; license?: string; license_version?: string | null;
  foreign_landing_url?: string | null; width?: number | null; height?: number | null; mature?: boolean;
}

const API = "https://api.openverse.org/v1/images/";
const cache = new Map<string, { at: number; pictures: StockPicture[] }>();
const CACHE_MS = 6 * 60 * 60 * 1000;

const PILLAR_WORDS: Record<string, string> = { health: "fitness outdoors", wealth: "work desk success", wisdom: "books reading", joy: "travel friends" };
const STOP = new Set(["a", "an", "the", "of", "to", "in", "on", "for", "and", "my", "with", "by", "at", "1", "one", "full", "round", "get", "be", "do", "make", "under", "per", "every", "day", "year"]);

/** Search words when Magnus gave none: the goal's own words, then the pillar's. */
export function fallbackQueries(title: string, pillar: string): string[] {
  const words = title.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
  const out = [words.slice(0, 3).join(" "), PILLAR_WORDS[pillar] ?? ""].map((q) => q.trim()).filter(Boolean);
  return [...new Set(out)];
}

export function toPicture(r: OvResult): StockPicture | null {
  if (!r.id || !r.url || r.mature) return null;
  if (r.width && r.height && r.width < r.height * 1.05) return null; // landscape reads best on a card
  const lic = `${(r.license ?? "cc").toUpperCase()}${r.license_version ? ` ${r.license_version}` : ""}`;
  return {
    id: r.id, url: r.url, thumb: r.thumbnail || r.url, title: r.title?.slice(0, 120) || null,
    credit: r.creator?.slice(0, 80) || null, license: r.license === "cc0" || r.license === "pdm" ? (r.license === "pdm" ? "Public domain" : "CC0") : `CC ${lic.replace(/^CC\s*/, "")}`,
    landing: r.foreign_landing_url ?? null,
  };
}

/** Up to `limit` landscape pictures across the queries, first query first, no repeats. Never throws. */
export async function stockPictures(queries: string[], opts: { fetch?: Fetch; limit?: number; now?: number } = {}): Promise<StockPicture[]> {
  const doFetch = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const limit = opts.limit ?? 9;
  const now = opts.now ?? Date.now();
  const out: StockPicture[] = [];
  const seen = new Set<string>();
  for (const raw of queries.slice(0, 3)) {
    const q = raw.trim().slice(0, 60);
    if (!q) continue;
    let pics = cache.get(q.toLowerCase());
    if (!pics || now - pics.at > CACHE_MS) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5_000);
        const res = await doFetch(`${API}?q=${encodeURIComponent(q)}&page_size=12&mature=false&aspect_ratio=wide&size=large`, {
          headers: { accept: "application/json", "user-agent": "LifeOS/1.0 (goal pictures)" }, signal: ctrl.signal,
        }).finally(() => clearTimeout(t));
        if (!res.ok) continue;
        const body = await res.json() as { results?: OvResult[] };
        pics = { at: now, pictures: (body.results ?? []).map(toPicture).filter((p): p is StockPicture => !!p) };
        cache.set(q.toLowerCase(), pics);
      } catch {
        continue;
      }
    }
    for (const p of pics.pictures) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function clearStockCache() { cache.clear(); }
