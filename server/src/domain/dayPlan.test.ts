import { expect, it } from "vitest";
import { betterOrder, findCuts, layOut, missed, reasons, verdict, type DayInput, type PlanThing } from "./dayPlan.js";

const thing = (id: string, minutes: number, o: Partial<PlanThing> = {}): PlanThing => ({
  key: `item:${id}`, kind: "item", id, itemId: id, title: id, minutes, guessed: false, pillar: null, energy: null, part: "any",
  prefer: null, fixedAt: null, soft: 2, goal: null, out: false, shop: false, spot: null, place: null, work: false, last: false, ...o,
});
const day = (things: PlanThing[], o: Partial<DayInput> = {}): DayInput => ({ things, blocks: [], saved: [], wake: 420, end: 1290, now: null, ...o });
const at = (a: DayInput, id: string) => layOut(a).placed.find((p) => p.thing.id === id)!;

it("nothing overlaps, in any order things come in", () => {
  const things = [thing("a", 60), thing("b", 45, { energy: "high" }), thing("c", 10), thing("d", 30, { energy: "low" }), thing("e", 90, { goal: "Ship it" })];
  const blocks = [{ id: "m", kind: "event" as const, title: "Dentist", from: 660, to: 720 }];
  const one = layOut(day(things, { blocks }));
  const all = [...one.placed, ...one.meals, ...blocks].sort((x, y) => x.from - y.from);
  all.forEach((x, i) => { if (i) expect(x.from).toBeGreaterThanOrEqual(all[i - 1]!.to); });
  const two = layOut(day([...things].reverse(), { blocks }));
  expect(two.placed.map((p) => [p.thing.id, p.from])).toEqual(one.placed.map((p) => [p.thing.id, p.from]));
  expect(one.unplaced).toEqual([]);
});

it("keeps a reminder's own time and a time put there by hand", () => {
  const a = day([thing("call", 10, { fixedAt: 1020 }), thing("gym", 60), thing("x", 60)], { saved: [{ key: "item:gym", from: 1080, minutes: 60, pinned: true }] });
  expect(at(a, "call").from).toBe(1020);
  expect(at(a, "gym")).toMatchObject({ from: 1080, pinned: true });
});

it("work hours hold work and short things, nothing else", () => {
  const a = day([thing("deck", 60, { work: true }), thing("guitar", 60), thing("pay", 10)], { blocks: [{ id: "w", kind: "work", title: "Work", from: 600, to: 1140 }] });
  expect(at(a, "deck").inWork).toBe(true);
  expect(at(a, "guitar").inWork).toBe(false);
});

it("stops in one place are one trip, and it says so", () => {
  const spot = { out: true, spot: "s", place: "Saket" };
  const l = layOut(day([thing("tailor", 20, spot), thing("report", 60), thing("photos", 15, spot)]));
  expect(l.trips).toBe(1);
  expect(reasons(l)[0]).toBe("2 stops near Saket in one trip. Saves about 20 min.");
});

it("too much: says by how much and moves the fewest, softest things", () => {
  const a = day([thing("must", 300, { soft: 0 }), thing("big", 240), thing("nice", 200, { soft: 3 })]);
  const l = layOut(a);
  expect(l.unplaced.length).toBeGreaterThan(0);
  const cuts = findCuts(a, l);
  expect(cuts.map((c) => c.id)).toEqual(["nice"]);
  const v = verdict(a, l, [{ title: "nice", to: "Sunday" }]);
  expect(v.level).toBe("over");
  expect(v.line).toBe("Move nice to Sunday and the rest fits.");
  expect(layOut(day(a.things.filter((t) => t.id !== "nice"))).unplaced).toEqual([]);
});

it("all musts: leaves the choice to the person", () => {
  const a = day([thing("a", 400, { soft: 0 }), thing("b", 400, { soft: 0 })]);
  expect(findCuts(a)).toEqual([]);
  expect(verdict(a, layOut(a), []).line).toMatch(/you'll have to choose/);
});

it("starts from now on a day under way, and knows what went by", () => {
  const a = day([thing("a", 30), thing("b", 30)], { now: 903, saved: [{ key: "item:a", from: 600, minutes: 30, pinned: true }, { key: "item:b", from: -1, minutes: 30, pinned: false }] });
  expect(Math.min(...layOut(a).placed.map((p) => p.from))).toBeGreaterThanOrEqual(905);
  expect(missed(a)).toEqual([{ key: "item:a", from: 600 }]);
  expect(verdict(day([thing("a", 30)], { now: 1400 }), layOut(day([thing("a", 30)], { now: 1400 })), []).headline).toBe("The day is done");
});

it("an order that means going out twice is pointed out", () => {
  const spot = { out: true, spot: "s" };
  const things = [thing("a", 20, spot), thing("b", 20, spot), thing("c", 60)];
  const saved = [{ key: "item:a", from: 660, minutes: 20, pinned: true }, { key: "item:c", from: 720, minutes: 60, pinned: true }, { key: "item:b", from: 900, minutes: 20, pinned: true }];
  expect(betterOrder(day(things, { saved }), layOut(day(things, { saved })))).toMatch(/20 min more/);
  expect(betterOrder(day(things), layOut(day(things)))).toBeNull();
});

it("dinner makes room for an errand, and a plan once made stays as it was", () => {
  const work = [{ id: "w", kind: "work" as const, title: "Work", from: 600, to: 1140 }];
  const a = day([thing("trip", 50, { out: true, spot: "s" })], { blocks: work, wake: 540 });
  const l = layOut(a);
  expect(l.placed[0]!.from).toBeGreaterThanOrEqual(1160); // the way there from work
  expect(l.unplaced).toEqual([]);
  expect(l.meals.at(-1)!.from).toBeGreaterThanOrEqual(l.placed[0]!.to);
  const saved = l.placed.map((p) => ({ key: p.thing.key, from: p.from, minutes: p.thing.minutes, pinned: false }));
  const again = layOut({ ...a, saved });
  expect(again.placed[0]!.from).toBe(l.placed[0]!.from);
  expect(again.unplaced).toEqual([]);
  expect(again.meals.at(-1)!.from).toBeGreaterThanOrEqual(again.placed[0]!.to);
});

it("errands wait for the shops to open, and a late move is called what it is", () => {
  const l = layOut(day([thing("bank", 20, { out: true, shop: true, spot: "s" })]));
  expect(l.placed[0]!.from).toBeGreaterThanOrEqual(600);
  const a = day([thing("gym", 60)], { saved: [{ key: "item:gym", from: 1260, minutes: 60, pinned: true }] });
  expect(verdict(a, layOut(a), [])).toMatchObject({ level: "full", headline: "It fits, but runs past 21:30", line: "gym ends at 22:00." });
});

it("an overlap names what it runs into", () => {
  const a = day([thing("gym", 60)], { blocks: [{ id: "w", kind: "work", title: "Work", from: 600, to: 1140 }], saved: [{ key: "item:gym", from: 600, minutes: 60, pinned: true }] });
  expect(verdict(a, layOut(a), [])).toMatchObject({ level: "full", line: "gym at 10:00 runs into Work." });
});

it("two visits to one place hours apart are two trips, and a saved spot inside new work hours is given up", () => {
  const spot = { out: true, spot: "s" };
  expect(layOut(day([thing("a", 20, { ...spot, fixedAt: 660 }), thing("b", 20, { ...spot, fixedAt: 960 })])).trips).toBe(2);
  const a = day([thing("gym", 60)], { blocks: [{ id: "w", kind: "work", title: "Work", from: 600, to: 1140 }], saved: [{ key: "item:gym", from: 660, minutes: 60, pinned: false }] });
  expect(layOut(a).placed[0]!.from).not.toBe(660);
});
