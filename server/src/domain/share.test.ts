import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture, type CaptureDeps } from "./captures.js";
import { createItem, listItems } from "./items.js";
import { listLists } from "./lists.js";
import { guardedLookup, pinnedFetch, instagramCaption, isPrivateAddress, previewLink, readMeta, siteName, type Fetcher, type LinkPreview } from "./linkPreview.js";
import { guessShareList, shareLists } from "./share.js";

const html = (meta: Record<string, string>, title = "") =>
  `<html><head><title>${title}</title>${Object.entries(meta).map(([k, v]) => `<meta property="${k}" content="${v}">`).join("")}</head><body></body></html>`;

const fakeFetch = (pages: Record<string, { status?: number; body?: string; location?: string; type?: string }>): Fetcher & { seen: string[] } => {
  const seen: string[] = [];
  const f = (async (url: string) => {
    seen.push(url);
    const p = pages[url];
    if (!p) return new Response("nope", { status: 404 });
    const headers: Record<string, string> = { "content-type": p.type ?? "text/html; charset=utf-8" };
    if (p.location) headers.location = p.location;
    return new Response(p.body ?? "", { status: p.status ?? 200, headers });
  }) as Fetcher & { seen: string[] };
  f.seen = seen;
  return f;
};

describe("link preview", () => {
  it("reads Open Graph tags and decodes entities", () => {
    const m = readMeta(html({ "og:title": "Bombay Canteen &amp; Bar", "og:description": "Modern Indian &#8211; Lower Parel" }, "x"));
    expect(m["og:title"]).toBe("Bombay Canteen & Bar");
    expect(m["og:description"]).toBe("Modern Indian – Lower Parel");
  });

  it("pulls the caption and account out of Instagram's description", () => {
    const r = instagramCaption({ "og:description": '12K likes, 80 comments - chef.ranveer on December 1, 2026: "Dhaba style butter chicken at home 🍗\nSave it!".' });
    expect(r).toEqual({ author: "chef.ranveer", caption: "Dhaba style butter chicken at home 🍗\nSave it!" });
    expect(instagramCaption({ "og:title": "Instagram", "html:title": "Login • Instagram" }).caption).toBeNull();
  });

  it("names sites the way people do", () => {
    expect(siteName("https://www.instagram.com/reel/abc/")).toBe("Instagram");
    expect(siteName("https://music.youtube.com/watch?v=1")).toBe("YouTube Music");
    expect(siteName("https://blog.example.org/a")).toBe("blog.example.org");
  });

  it("never fetches private or local addresses", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.4", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
    const f = fakeFetch({});
    const p = await previewLink("http://169.254.169.254/latest/meta-data", f);
    expect(p.limited).toBe(true);
    expect(f.seen).toHaveLength(0);
  });

  it("refuses a connection whose own DNS answer is private", async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((r) => guardedLookup("localhost", {}, (e) => r(e)));
    expect(err?.code).toBe("EPRIVATE");
  });

  it("reads a page and a redirect through its own connection", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/go") { res.writeHead(301, { location: "/page" }); res.end(); return; }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html({ "og:title": "Masala dosa" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const hop = await pinnedFetch(`${base}/go`, { headers: {} });
      expect(hop.status).toBe(301);
      expect(hop.headers.get("location")).toBe("/page");
      const page = await pinnedFetch(`${base}/page`, { headers: {} });
      expect(readMeta(await page.text())["og:title"]).toBe("Masala dosa");
    } finally { server.close(); }
  });

  it("follows a short link but stops at a redirect into the private network", async () => {
    const f = fakeFetch({
      "https://93.184.216.34/s": { status: 302, location: "https://93.184.216.35/dish" },
      "https://93.184.216.35/dish": { body: html({ "og:title": "Paneer tikka", "og:description": "Smoky, 20 minutes" }) },
      "https://93.184.216.34/evil": { status: 302, location: "http://127.0.0.1:8080/admin" },
    });
    const ok = await previewLink("https://93.184.216.34/s", f);
    expect(ok).toMatchObject({ title: "Paneer tikka", caption: "Smoky, 20 minutes", limited: false });
    const bad = await previewLink("https://93.184.216.34/evil", f);
    expect(bad.limited).toBe(true);
    expect(f.seen).not.toContain("http://127.0.0.1:8080/admin");
  });

  it("uses YouTube's oEmbed", async () => {
    const url = "https://youtu.be/abc";
    const f = fakeFetch({
      [`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`]: {
        type: "application/json", body: JSON.stringify({ title: "Past Lives | Official Trailer", author_name: "A24", thumbnail_url: "https://i.ytimg.com/x.jpg" }),
      },
    });
    expect(await previewLink(url, f)).toMatchObject({ site: "YouTube", title: "Past Lives | Official Trailer", author: "A24", limited: false });
  });
});

describe("share lists", () => {
  let db: Db;
  beforeEach(async () => { db = await createTestDb(); });
  afterEach(async () => { await db.close(); });

  it("guesses the list from the site, their own list names, then words", async () => {
    const lists = await listLists(db);
    const p = (site: string, title: string | null = null, caption: string | null = null) => ({ site, title, caption });
    expect(guessShareList(p("Zomato"), null, lists)).toBe("food");
    expect(guessShareList(p("Spotify"), null, lists)).toBe("songs");
    expect(guessShareList(p("Instagram", "Dhaba style butter chicken"), null, lists)).toBe("food");
    expect(guessShareList(p("Instagram", "3 days in Manali itinerary"), null, lists)).toBe("travel");
    expect(guessShareList(p("Instagram"), null, lists)).toBeNull();
    const own = [...lists, { slug: "date-ideas", name: "Date ideas", description: null }];
    expect(guessShareList(p("Instagram", "Cute date ideas in Mumbai"), null, own)).toBe("date-ideas");
    const pens = [...lists, { slug: "pens", name: "Pens", description: null }];
    expect(guessShareList(p("Instagram", "Expensive habits I quit"), null, pens)).toBeNull();
  });

  it("offers the lists they share to most, with the guess first", async () => {
    for (let i = 0; i < 3; i++) await createItem(db, { type: "list_item", list: "watch", title: `Film ${i}`, source: "share" });
    await createItem(db, { type: "list_item", list: "read", title: "Book" });
    const { top, all } = await shareLists(db, null);
    expect(top[0]!.slug).toBe("watch");
    expect(top[1]!.slug).toBe("read");
    expect(top).toHaveLength(6);
    expect(all.some((l) => l.slug === "poetry")).toBe(false);
    const guessed = await shareLists(db, "travel");
    expect(guessed.top[0]!.slug).toBe("travel");
    expect(new Set(guessed.top.map((l) => l.slug)).size).toBe(guessed.top.length);
  });
});

describe("sharing onto a picked list", () => {
  let db: Db;
  beforeEach(async () => { db = await createTestDb(); });
  afterEach(async () => { await db.close(); });

  const blank: SaveItem = {
    type: "todo", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
    event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
    url: null, goal_id: null, fit: null, progress: null,
  };
  const reel = "https://www.instagram.com/reel/abc/";
  const preview: LinkPreview = {
    url: reel, site: "Instagram", title: "Dhaba style butter chicken at home", caption: "Dhaba style butter chicken at home\nSave it!",
    author: "chef.ranveer", image: null, limited: false,
  };
  const deps = (respond: (i: BrainInput) => BrainOutput, calls: BrainInput[]): CaptureDeps => ({
    db, timeZone: "Asia/Kolkata", now: () => new Date("2026-12-20T10:00:00Z"), transcriber: null, organize: true,
    brain: { process: async (i) => { calls.push(i); return respond(i); } } as Brain,
    preview: async () => preview,
  });

  it("tells Magnus what the link is and the list they picked, and keeps his reminder", async () => {
    const calls: BrainInput[] = [];
    const r = await processCapture(deps(() => ({
      reply: null, invalid: 0,
      actions: [
        { tool: "save_item", input: { ...blank, type: "list_item", list: "ideas", title: "Butter chicken", confidence: 0.6 } },
        { tool: "save_item", input: { ...blank, type: "reminder", title: "Make butter chicken", remind_at: "2026-12-26T18:00:00+05:30" } },
      ],
    }), calls), { clientId: "s1", kind: "share", sharedUrl: reel, sharedApp: "Instagram", listSlug: "food", text: "Saturday ko banana hai, remind me" });
    expect(calls[0]!.sharedPreview).toContain("butter chicken");
    expect(calls[0]!.chosenList).toEqual({ slug: "food", name: "Food" });
    expect(r.cards.map((c) => c.kind)).toEqual(["saved", "saved"]);
    const items = await listItems(db);
    const dish = items.find((i) => i.title === "Butter chicken")!;
    expect(dish).toMatchObject({ list: "food", type: "list_item", url: reel, source: "share", original_text: "Saturday ko banana hai, remind me" });
    expect(items.find((i) => i.type === "reminder")!.list).toBeNull();
  });

  it("adds the thing itself when Magnus only answered", async () => {
    const calls: BrainInput[] = [];
    await processCapture(deps(() => ({ reply: "Looks good!", invalid: 0, actions: [] }), calls),
      { clientId: "s2", kind: "share", sharedUrl: reel, sharedApp: "Instagram", listSlug: "food" });
    const [item] = await listItems(db);
    expect(item).toMatchObject({ title: "Dhaba style butter chicken at home", list: "food", url: reel });
  });
});
