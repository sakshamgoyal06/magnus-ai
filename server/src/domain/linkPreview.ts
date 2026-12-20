import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

/**
 * Share to LifeOS: what a shared link is, read on the server so the phone doesn't have to.
 * YouTube and Spotify answer oEmbed; everything else is read from the page's Open Graph tags.
 * Instagram usually hides posts from anyone not signed in, so a reel often gives only its link:
 * `limited` tells the app to suggest a screenshot or a voice note instead.
 */
export interface LinkPreview {
  url: string;
  /** Where it came from, as a person would say it: "Instagram", "YouTube", "zomato.com". */
  site: string;
  title: string | null;
  /** The caption or description, trimmed. Instagram's caption when it can be read. */
  caption: string | null;
  /** Who posted or made it (channel, account, artist). */
  author: string | null;
  image: string | null;
  /** True when the page gave nothing useful (signed-in only, blocked or unreachable). */
  limited: boolean;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const UA = "Mozilla/5.0 (compatible; LifeOS-LinkPreview/1.0; +https://github.com/sakshamgoyal06/magnus-ai)";
/** One deadline for the whole read, redirects included, so a slow site can't hold the request long. */
const TIMEOUT_MS = 7000;
const MAX_BYTES = 800_000;
const MAX_REDIRECTS = 4;

const SITES: Record<string, string> = {
  "youtube.com": "YouTube", "youtu.be": "YouTube", "music.youtube.com": "YouTube Music", "open.spotify.com": "Spotify",
  "instagram.com": "Instagram", "netflix.com": "Netflix", "primevideo.com": "Prime Video", "hotstar.com": "Hotstar",
  "amazon.in": "Amazon", "amazon.com": "Amazon", "amzn.in": "Amazon", "amzn.to": "Amazon", "flipkart.com": "Flipkart",
  "myntra.com": "Myntra", "goodreads.com": "Goodreads", "imdb.com": "IMDb", "letterboxd.com": "Letterboxd",
  "zomato.com": "Zomato", "swiggy.com": "Swiggy", "maps.app.goo.gl": "Google Maps", "maps.google.com": "Google Maps",
  "x.com": "X", "twitter.com": "X", "reddit.com": "Reddit", "medium.com": "Medium", "linkedin.com": "LinkedIn",
};

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^(www\.|m\.)/, ""); } catch { return ""; }
}

export function siteName(url: string): string {
  const host = hostOf(url);
  if (SITES[host]) return SITES[host]!;
  const parent = Object.keys(SITES).find((k) => host.endsWith(`.${k}`));
  if (parent && host !== "music.youtube.com") return SITES[parent]!;
  if (host.startsWith("google.") && url.includes("/maps")) return "Google Maps";
  return host || "link";
}

/** Private, loopback and link-local addresses: never fetched, so a shared link can't reach the server's own network. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

async function safeUrl(raw: string): Promise<URL | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== "80" && u.port !== "443") return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (isIP(host)) return isPrivateAddress(host) ? null : u;
  try {
    const addrs = await lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return null;
  } catch { return null; }
  return u;
}

/**
 * The connection's own DNS answer is checked too, not only the one safeUrl saw: a name that
 * resolves to a public address for the check and a private one for the connection is refused.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = (Array.isArray(addresses) ? addresses : [{ address: addresses as unknown as string, family: 4 }]) as LookupAddress[];
    const bad = !list.length || list.some((a) => isPrivateAddress(a.address));
    if (bad) return callback(Object.assign(new Error(`Refusing private address for ${hostname}`), { code: "EPRIVATE" }), "", 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

/** fetch, but every connection goes through guardedLookup. Redirects are left to the caller. */
export const pinnedFetch: Fetcher = (url, init) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url);
  const mod = u.protocol === "https:" ? https : http;
  const req = mod.request(u, {
    method: "GET", headers: init.headers as Record<string, string>, lookup: guardedLookup, signal: init.signal ?? undefined,
  }, (res) => {
    const headers = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
    const status = res.statusCode ?? 500;
    const body = status === 204 || status === 304 || (status >= 300 && status < 400) ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
    if (!body) res.resume();
    resolve(new Response(body, { status, headers }));
  });
  req.on("error", reject);
  req.end();
});

/** GET with a timeout, a size cap and redirects checked one hop at a time. */
async function get(raw: string, fetcher: Fetcher, check: boolean): Promise<{ url: string; type: string; body: string } | null> {
  let next = raw;
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = check ? await safeUrl(next) : new URL(next);
    if (!u) return null;
    const res = await fetcher(u.toString(), {
      redirect: "manual",
      headers: { "user-agent": UA, accept: "text/html,application/json;q=0.9,*/*;q=0.5", "accept-language": "en-IN,en;q=0.9,hi;q=0.8" },
      signal: deadline,
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return null;
      next = new URL(loc, u).toString();
      continue;
    }
    if (!res.ok || !res.body) return null;
    const type = res.headers.get("content-type") ?? "";
    if (!/html|json|xml|text/.test(type)) return { url: u.toString(), type, body: "" };
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    void reader.cancel().catch(() => {});
    return { url: u.toString(), type, body: Buffer.concat(chunks).toString("utf8") };
  }
  return null;
}

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** Open Graph, Twitter and plain meta tags from a page's HTML. */
export function readMeta(html: string): Record<string, string> {
  const head = html.slice(0, 300_000);
  const out: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const val = tag.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/\bcontent\s*=\s*'([^']*)'/i)?.[1];
    if (key && val != null && !(key in out)) out[key] = decode(val).trim();
  }
  const title = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  if (title && !out["html:title"]) out["html:title"] = decode(title).replace(/\s+/g, " ").trim();
  return out;
}

const clip = (s: string | null | undefined, n: number) => {
  const v = s?.replace(/\s+\n/g, "\n").trim();
  if (!v) return null;
  return v.length > n ? `${v.slice(0, n - 1).trimEnd()}…` : v;
};

/**
 * Instagram's description looks like `12K likes, 80 comments - chef.ranveer on December 1, 2026: "Butter chicken…"`
 * and its title like `Ranveer Brar on Instagram: "Butter chicken…"`. Pull out the caption and the account.
 */
export function instagramCaption(meta: Record<string, string>): { caption: string | null; author: string | null } {
  const desc = meta["og:description"] ?? meta["description"] ?? "";
  const title = meta["og:title"] ?? meta["html:title"] ?? "";
  const fromDesc = desc.match(/-\s*([\w.]+)\s+on\s+[^:]+:\s*["“]([\s\S]+?)["”]\.?\s*$/);
  if (fromDesc) return { author: fromDesc[1]!, caption: fromDesc[2]! };
  const fromTitle = title.match(/^(.+?)\s+on Instagram:\s*["“]([\s\S]+?)["”]?\s*$/i);
  if (fromTitle) return { author: fromTitle[1]!, caption: fromTitle[2]! };
  // A sign-in page: nothing about the post itself.
  if (/log ?in|sign ?up/i.test(title) || !desc) return { caption: null, author: null };
  return { caption: desc, author: null };
}

async function oembed(endpoint: string, url: string, fetcher: Fetcher): Promise<{ title?: string; author_name?: string; thumbnail_url?: string } | null> {
  const res = await get(`${endpoint}?format=json&url=${encodeURIComponent(url)}`, fetcher, false).catch(() => null);
  if (!res?.body) return null;
  try { return JSON.parse(res.body) as { title?: string; author_name?: string; thumbnail_url?: string }; } catch { return null; }
}

export async function previewLink(url: string, fetcher: Fetcher = pinnedFetch): Promise<LinkPreview> {
  const site = siteName(url);
  const empty: LinkPreview = { url, site, title: null, caption: null, author: null, image: null, limited: true };
  const host = hostOf(url);
  try {
    if (host === "youtube.com" || host === "youtu.be" || host === "music.youtube.com" || host.endsWith(".youtube.com")) {
      const o = await oembed("https://www.youtube.com/oembed", url, fetcher);
      if (o?.title) return { ...empty, title: clip(o.title, 200), author: clip(o.author_name, 100), image: o.thumbnail_url ?? null, limited: false };
    }
    if (host === "open.spotify.com") {
      const o = await oembed("https://open.spotify.com/oembed", url, fetcher);
      if (o?.title) return { ...empty, title: clip(o.title, 200), author: clip(o.author_name, 100), image: o.thumbnail_url ?? null, limited: false };
    }
    const page = await get(url, fetcher, true);
    if (!page?.body) return empty;
    const meta = readMeta(page.body);
    const finalSite = siteName(page.url);
    const image = meta["og:image"] ?? meta["twitter:image"] ?? null;
    if (finalSite === "Instagram") {
      const { caption, author } = instagramCaption(meta);
      const title = caption ? clip(caption.split("\n")[0], 120) : null;
      return { ...empty, site: finalSite, title, caption: clip(caption, 1500), author: clip(author, 100), image: caption && image && /^https?:\/\//.test(image) ? image : null, limited: !caption };
    }
    const title = meta["og:title"] ?? meta["twitter:title"] ?? meta["html:title"] ?? null;
    const caption = meta["og:description"] ?? meta["twitter:description"] ?? meta["description"] ?? null;
    return {
      ...empty, site: finalSite, title: clip(title, 200), caption: clip(caption, 1500), author: null,
      image: image && /^https?:\/\//.test(image) ? image : null, limited: !title && !caption,
    };
  } catch {
    return empty;
  }
}

/** Previews are kept for a while so the share sheet and the capture that follows read the page once. */
const cache = new Map<string, { at: number; preview: LinkPreview }>();
const CACHE_MS = 15 * 60_000;
/** A page that gave nothing may have been down for a moment: try it again sooner. */
const LIMITED_CACHE_MS = 2 * 60_000;

export async function cachedPreview(url: string, fetcher: Fetcher = pinnedFetch): Promise<LinkPreview> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < (hit.preview.limited ? LIMITED_CACHE_MS : CACHE_MS)) return hit.preview;
  const preview = await previewLink(url, fetcher);
  cache.set(url, { at: Date.now(), preview });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return preview;
}

/** One block for Magnus to read alongside the link. */
export function describePreview(p: LinkPreview): string | null {
  if (p.limited && !p.title) return `(${p.site} didn't show what this is without signing in.)`;
  return [
    p.title ? `Title: ${p.title}` : null,
    p.author ? `By: ${p.author}` : null,
    p.caption && p.caption !== p.title ? `Caption: ${p.caption}` : null,
  ].filter(Boolean).join("\n") || null;
}
