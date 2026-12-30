import { describe, expect, it } from "vitest";
import { describeAhead } from "./phoneCalendar.js";

const TZ = "Asia/Kolkata";
const TODAY = "2026-12-30"; // a Wednesday

describe("the phone's coming calendar for Magnus", () => {
  it("lists each busy day once, in the person's time zone, and says how far it reaches", () => {
    const [head, ...days] = describeAhead({ through: "2027-01-12", events: [
      { title: "Dentist", start: "2026-12-31T05:30:00Z", end: "2026-12-31T06:30:00Z" },
      { title: "Standup", start: "2026-12-30T04:30:00Z", end: "2026-12-30T05:00:00Z" },
      { title: "Breakfast", start: "2026-12-31T03:30:00Z", end: "2026-12-31T04:00:00Z" },
    ] }, TODAY, TZ);
    expect(head).toContain("today to Tue 12 Jan. A day not listed has nothing on the calendar; you can't see past Tue 12 Jan");
    expect(days).toEqual(["- Wed 30 Dec (today): 10:00-10:30 Standup", "- Thu 31 Dec: 09:00-09:30 Breakfast; 11:00-12:00 Dentist"]);
  });

  it("keeps an all-day event on its own day, and a trip on every day it covers", () => {
    const days = (tz: string) => describeAhead({ through: "2027-01-05", events: [
      { title: "Holiday", start: "2027-01-01T00:00:00Z", end: "2027-01-02T00:00:00Z", allDay: true },
      { title: "Goa", start: "2027-01-03T00:00:00Z", end: "2027-01-05T00:00:00Z", allDay: true },
    ] }, TODAY, tz).slice(1);
    const want = ["- Fri 1 Jan: all day Holiday", "- Sun 3 Jan: all day Goa", "- Mon 4 Jan: all day Goa"];
    expect(days(TZ)).toEqual(want);
    expect(days("America/New_York")).toEqual(want);
  });

  it("splits a night over two days, and an event till midnight stays on its day", () => {
    expect(describeAhead({ through: "2027-01-05", events: [
      { title: "Night bus", start: "2026-12-31T16:30:00Z", end: "2027-01-01T00:30:00Z" },
      { title: "Party", start: "2027-01-02T14:30:00Z", end: "2027-01-02T18:30:00Z" },
    ] }, TODAY, TZ).slice(1)).toEqual(["- Thu 31 Dec: 22:00-24:00 Night bus", "- Fri 1 Jan: 00:00-06:00 Night bus", "- Sat 2 Jan: 20:00-24:00 Party"]);
  });

  it("says an empty calendar is empty", () => {
    expect(describeAhead({ through: "2027-01-12", events: [] }, TODAY, TZ)).toEqual([expect.stringContaining("today to Tue 12 Jan: nothing on it")]);
  });

  it("a full calendar stops at the last whole day instead of making later days look free", () => {
    const events = Array.from({ length: 70 }, (_, n) => ({ title: `E${n}`, start: new Date(Date.UTC(2026, 11, 30 + Math.floor(n / 10), 5, n % 10)).toISOString() }));
    const [head, ...days] = describeAhead({ through: "2027-01-12", events }, TODAY, TZ);
    expect(head).toContain("today to Mon 4 Jan.");
    expect(days).toHaveLength(6);
  });

  it("drops events with no real date, and an old message's calendar", () => {
    expect(describeAhead({ through: "2027-01-12", events: [{ title: "x", start: "soon" }] }, TODAY, TZ)).toHaveLength(1);
    expect(describeAhead({ through: "2026-12-29", events: [] }, TODAY, TZ)).toEqual([]);
  });
});
