import { describe, expect, it } from "vitest";
import { joyMinutes, joyPicks, lovedTags, partOfDay, playLink, songsForMood, type JoyContext } from "./joy.js";
import type { Item } from "./types.js";

let n = 0;
const item = (p: Partial<Item>): Item => ({
  id: `i${++n}`, capture_id: null, type: "list_item", list: "watch", title: "Something", original_text: null, notes: null,
  pillar: "joy", status: "active", someday: false, progress: null, pause_reason: null, pause_note: null, resume_trigger: null,
  paused_at: null, due_date: null, remind_at: null, event_start: null, event_end: null, person: null, place: null,
  source: "app", source_detail: null, url: null, cover_url: null, fit: null, rating: null, done_note: null, group_id: null,
  parent_id: null, goal_id: null, moved_count: 0, completed_at: null, deleted_at: null,
  created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", ...p,
});
const ctx = (p: Partial<JoyContext> = {}): JoyContext => ({
  minutesFree: 60, mood: null, energy: "medium", mode: null, company: null, partOfDay: "evening",
  lists: ["watch", "songs"], skip: [], ...p,
});
const NOW = new Date("2026-12-03T14:00:00Z");

describe("joy picks", () => {
  it("leaves out watch items longer than the free time and anything paused, dropped or someday", () => {
    const movie = item({ title: "Long film", fit: { minutes: 150 } });
    const ep = item({ title: "One episode", fit: { minutes: 40 } });
    const paused = item({ title: "Paused", status: "paused", fit: { minutes: 20 } });
    const someday = item({ title: "Someday", someday: true, fit: { minutes: 20 } });
    const picks = joyPicks([movie, ep, paused, someday], ctx({ lists: ["watch"] }), NOW);
    expect(picks.map((p) => p.item.title)).toEqual(["One episode"]);
    expect(picks[0].why).toContain("fits your 60 min");
  });

  it("matches the mood and keeps away from what clashes with it", () => {
    const horror = item({ title: "Scary one", fit: { minutes: 30, tags: ["horror"] } });
    const comfy = item({ title: "Old sitcom", fit: { minutes: 25, tags: ["sitcom", "comfort"] } });
    const picks = joyPicks([horror, comfy], ctx({ mood: "low", lists: ["watch"] }), NOW);
    expect(picks[0].item.title).toBe("Old sitcom");
    expect(picks.some((p) => p.item.title === "Scary one")).toBe(false);
  });

  it("a low mood life mode acts like a low mood when none was picked", () => {
    const sad = item({ title: "Sad drama", fit: { minutes: 30, tags: ["sad"] } });
    const fun = item({ title: "Stand-up", fit: { minutes: 30, tags: ["comedy"] } });
    expect(joyPicks([sad, fun], ctx({ mode: "low_mood", lists: ["watch"] }), NOW)[0].item.title).toBe("Stand-up");
  });

  it("puts started things first, brings back loved songs, and mixes both lists", () => {
    const w1 = item({ title: "Show A", fit: { minutes: 45 } });
    const w2 = item({ title: "Show B", status: "doing", fit: { minutes: 45 } });
    const w3 = item({ title: "Show C", fit: { minutes: 45 } });
    const w4 = item({ title: "Show D", fit: { minutes: 45 } });
    const song = item({ list: "songs", title: "Kun Faya Kun", status: "done", rating: "loved" });
    const meh = item({ list: "songs", title: "Meh song", status: "done", rating: "fine" });
    const picks = joyPicks([w1, w2, w3, w4, song, meh], ctx(), NOW);
    expect(picks).toHaveLength(3);
    expect(picks[0].item.title).toBe("Show B");
    expect(picks.some((p) => p.item.title === "Kun Faya Kun")).toBe(true);
    expect(picks.some((p) => p.item.title === "Meh song")).toBe(false);
  });

  it("skips what was said Not now to, and prefers company picks when with people", () => {
    const solo = item({ title: "Solo doc", fit: { minutes: 40, with: "alone" } });
    const together = item({ title: "Couple film", fit: { minutes: 40, with: "wife" } });
    const picks = joyPicks([solo, together], ctx({ company: "with_people", lists: ["watch"] }), NOW);
    expect(picks[0].item.title).toBe("Couple film");
    expect(picks[0].why).toContain("watching with wife");
    expect(joyPicks([solo, together], ctx({ lists: ["watch"], skip: [together.id] }), NOW).map((p) => p.item.title)).toEqual(["Solo doc"]);
  });

  it("guesses minutes and builds play links for YouTube and YT Music", () => {
    expect(joyMinutes(item({ list: "songs" }))).toBe(4);
    expect(joyMinutes(item({ title: "That movie" }))).toBe(120);
    expect(joyMinutes(item({ title: "Panchayat season 3" }))).toBe(45);
    expect(playLink({ list: "songs", title: "x", person: null, url: null, youtube_video_id: "abcdefghijk" }))
      .toEqual({ playUrl: "https://music.youtube.com/watch?v=abcdefghijk", app: "ytmusic" });
    expect(playLink({ list: "watch", title: "Past Lives", person: null, url: null, youtube_video_id: null }).playUrl)
      .toBe("https://www.youtube.com/results?search_query=Past%20Lives");
    expect(playLink({ list: "songs", title: "Tum Se Hi", person: "Mohit Chauhan", url: null, youtube_video_id: null }).playUrl)
      .toBe("https://music.youtube.com/search?q=Tum%20Se%20Hi%20Mohit%20Chauhan");
  });

  it("knows the part of the day in the owner's time zone", () => {
    expect(partOfDay(new Date("2026-12-03T03:00:00Z"), "Asia/Kolkata")).toBe("morning");
    expect(partOfDay(new Date("2026-12-03T14:00:00Z"), "Asia/Kolkata")).toBe("evening");
    expect(partOfDay(new Date("2026-12-03T18:30:00Z"), "Asia/Kolkata")).toBe("night");
  });

  it("picks songs for a mood playlist, using loved tags and leaving out not-for-me", () => {
    const loved = item({ list: "songs", title: "A", status: "done", rating: "loved", fit: { tags: ["sufi"] } });
    const calm = item({ list: "songs", title: "B", fit: { tags: ["sufi"] } });
    const loud = item({ list: "songs", title: "C", fit: { tags: ["metal"] } });
    const no = item({ list: "songs", title: "D", status: "done", rating: "not_for_me", fit: { tags: ["calm"] } });
    expect(lovedTags([loved, calm])).toEqual(["sufi"]);
    expect(songsForMood([loved, calm, loud, no], "calm", 5).map((s) => s.title)).toEqual(["A", "B"]);
  });
});
