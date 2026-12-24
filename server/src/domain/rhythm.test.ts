import { describe, expect, it } from "vitest";
import { talksRoutine, needsSmart } from "../ai/router.js";
import type { BrainInput } from "../ai/brain.js";
import {
  checkToday, checkWeek, dayLoad, daysOf, DEFAULT_DAY, describeDays, findTime, guessMinutes, guessPart, pickDays, placeTime, repeatFor, WEEK, WORKDAYS, type PlanRoutine,
} from "./rhythm.js";

const day = DEFAULT_DAY;
let n = 0;
const r = (x: Partial<PlanRoutine>): PlanRoutine => ({
  id: x.id ?? `r${n++}`, title: "Thing", kind: "routine", pillar: null, part: "any", at: null, time: "07:00", days: [...WEEK], minutes: 30, priority: "should", ...x,
});
const work = r({ id: "work", title: "Work", kind: "block", at: "10:00", time: "10:00", days: [...WORKDAYS], minutes: 540 });

describe("finding a time", () => {
  it("puts things in their part of the day, one after another, never on top of each other", () => {
    const gym = r({ id: "gym", part: "morning", minutes: 60 });
    gym.time = placeTime(gym, [work], day);
    expect(gym.time).toBe("07:00");
    const write = r({ id: "write", part: "morning", minutes: 60 });
    write.time = placeTime(write, [work, gym], day);
    expect(write.time).toBe("08:10");
    // Nothing left of the morning before work.
    expect(findTime(r({ part: "morning", minutes: 60 }), [work, gym, write], day)).toBeNull();
    expect(placeTime(r({ part: "evening" }), [work], day)).toBe("19:10");
  });

  it("only looks at days they share, and an exact time always wins", () => {
    const sat = r({ days: ["sat"], time: "07:00", minutes: 120 });
    expect(placeTime(r({ part: "morning", days: ["mon"] }), [sat], day)).toBe("07:00");
    expect(placeTime(r({ at: "10:30", part: "morning" }), [work], day)).toBe("10:30");
  });

  it("spreads three days a week out, on the roomiest days", () => {
    expect(pickDays(3, [...WEEK], () => 0)).toEqual(["mon", "wed", "fri"]);
    expect(pickDays(2, [...WEEK], (d) => (d === "tue" || d === "sat" ? 0 : 500))).toEqual(["tue", "sat"]);
  });

  it("guesses a part of the day and a length from the words", () => {
    expect(guessPart("Gym")).toBe("morning");
    expect(guessPart("Read 20 pages")).toBe("evening");
    expect(guessPart("Journal on Magnus")).toBe("evening");
    expect(guessMinutes("Walk for 45 min")).toBe(45);
    expect(guessMinutes("Practise guitar 2 hours")).toBe(120);
  });

  it("turns days into a repeat and back", () => {
    for (const days of [[...WEEK], [...WORKDAYS], ["sat", "sun"], ["mon", "wed"]] as const) {
      expect(daysOf(repeatFor([...days], "07:00"))).toEqual(days);
    }
    expect(daysOf({ every: "month", on: null })).toBeNull();
    expect(describeDays(["fri", "mon"])).toBe("Mon, Fri");
  });
});

describe("the week check", () => {
  it("says a light week is doable", () => {
    const c = checkWeek([work, r({ title: "Gym", time: "07:00", minutes: 60 })], day);
    expect(c.level).toBe("easy");
    expect(c.suggestions).toEqual([]);
    expect(dayLoad([work], "sat", day).blocks).toBe(0);
  });

  it("an overfull week gets changes that, taken together, make it fit", () => {
    const rs = [
      work,
      r({ id: "gym", title: "Gym", pillar: "health", time: "07:00", minutes: 90, priority: "must" }),
      r({ id: "write", title: "Creative work", pillar: "wisdom", time: "08:40", minutes: 75 }),
      r({ id: "read", title: "Read", pillar: "wisdom", time: "19:10", minutes: 60, priority: "nice" }),
      r({ id: "learn", title: "Learn Spanish", pillar: "wisdom", time: "20:20", minutes: 45, priority: "nice" }),
    ];
    const c = checkWeek(rs, day);
    expect(c.level).toBe("over");
    expect(c.line).toContain("Every weekday");
    expect(c.suggestions.some((s) => s.title === "Read 3 times a week")).toBe(true);
    // Nothing important is dropped, and the weekend comes back.
    expect(c.suggestions.flatMap((s) => s.patches).some((p) => p.status === "stopped" && p.id === "gym")).toBe(false);
    expect(c.suggestions.some((s) => s.title === "Keep the weekend for fun")).toBe(true);
    let after = rs;
    for (const p of c.suggestions.flatMap((s) => s.patches)) {
      if (p.status) after = after.filter((x) => x.id !== p.id);
      else after = after.map((x) => (x.id === p.id ? { ...x, days: p.days ?? x.days, minutes: p.minutes ?? x.minutes } : x));
    }
    expect(checkWeek(after, day).level).not.toBe("over");
  });

  it("joy on the weekend is left alone", () => {
    const c = checkWeek([work, r({ title: "Cricket", pillar: "joy", days: ["sat", "sun"], minutes: 240, time: "08:00" })], day);
    expect(c.suggestions).toEqual([]);
  });

  it("moves the softer of two things at the same time", () => {
    const c = checkWeek([work, r({ id: "gym", title: "Gym", part: "morning", priority: "must", minutes: 60 }), r({ id: "read", title: "Read", part: "evening", at: "07:15", time: "07:15" })], day);
    expect(c.suggestions[0]).toMatchObject({ title: "Move Read to 19:10", patches: [{ id: "read", part: "evening", at: null }] });
  });

  it("goes by what they really do", () => {
    const c = checkWeek([r({ id: "run", title: "Run", part: "morning", planned: 14, done: 4 })], day);
    expect(c.suggestions[0]!.why).toContain("Done 4 of the last 14 times");
    expect(c.suggestions[0]!.patches[0]!.days!.length).toBe(3);
  });

  it("asks for three musts at most", () => {
    const c = checkWeek([1, 2, 3, 4].map((i) => r({ title: `T${i}`, priority: "must", minutes: 10, time: `0${6 + i}:00` })), day);
    expect(c.suggestions.at(-1)!.title).toBe("4 musts is too many");
  });
});

describe("today", () => {
  const base = { day, events: [], tasks: [], routines: [work] };
  it("lets the soft things go first and never a must", () => {
    const t = checkToday({
      ...base, now: 390,
      routines: [work, r({ id: "gym", priority: "must", minutes: 60 }), r({ id: "read", title: "Read", priority: "nice", minutes: 45 })],
      tasks: [{ id: "a", title: "Taxes", minutes: 60, hasDeadline: false }, { id: "b", title: "Call", minutes: 15, hasDeadline: true }],
    });
    expect(t.level).toBe("over");
    expect(t.slip.map((s) => s.title)).toEqual(["Read"]);
  });
  it("counts from now, and once the day is over there's nothing to feel behind on", () => {
    expect(checkToday({ ...base, now: 1200 }).level).toBe("easy");
    expect(checkToday({ ...base, now: 1300, tasks: [{ id: "a", title: "x", minutes: 90, hasDeadline: false }] })).toMatchObject({ level: "easy", slip: [] });
  });
  it("an event during work isn't counted twice", () => {
    const a = checkToday({ ...base, now: 390 });
    const b = checkToday({ ...base, now: 390, events: [{ title: "Standup", from: 660, to: 690 }] });
    expect(b.left).toBe(a.left);
  });
});

describe("hearing a routine", () => {
  it("knows a description of their days from a list of today's tasks", () => {
    expect(talksRoutine("I go to gym in the morning, read a book in the evening and work in the afternoon")).toBe(true);
    expect(talksRoutine("journal every day on Magnus")).toBe(true);
    expect(talksRoutine("gym 3 times a week")).toBe(true);
    expect(talksRoutine("roz subah meditation")).toBe(true);
    expect(talksRoutine("Is my week realistic?")).toBe(true);
    expect(talksRoutine("buy milk, call Rohan, send the deck and book tickets")).toBe(false);
    expect(talksRoutine("schedule a meeting with Aman in the morning")).toBe(false);
  });
  it("sends a whole day to the better model, and one plain habit to the quick one", () => {
    const i = (text: string) => ({ text, images: [], sharedUrl: null }) as unknown as BrainInput;
    expect(needsSmart(i("gym in the morning, creative work after, then work in the afternoon, read in the evening"))).toBe("routine");
    expect(needsSmart(i("gym every morning"))).toBeNull();
  });
});
