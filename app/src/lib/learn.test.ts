import assert from "node:assert/strict";
import test from "node:test";
import { birthdayLine, likesOf, personAsk, tripAsk, tripWhen, type PlannedTrip } from "./learn.ts";

const trip = (o: Partial<PlannedTrip> = {}): PlannedTrip => ({ id: "t", place: "Jaipur", starts_on: null, ends_on: null, month: null, note: null, people: [], items: [], ...o });
const today = "2026-12-30";

test("when a trip is, from nothing known to exact days", () => {
  assert.equal(tripWhen(trip(), today), null);
  assert.equal(tripWhen(trip({ month: "2027-02" }), today), "February");
  assert.equal(tripWhen(trip({ month: "2027-12" }), today), "December 2027");
  assert.equal(tripWhen(trip({ starts_on: "2027-02-12" }), today), "from 12 Feb");
  assert.equal(tripWhen(trip({ starts_on: "2027-02-12", ends_on: "2027-02-18" }), today), "12 to 18 Feb");
  assert.equal(tripWhen(trip({ starts_on: "2027-02-26", ends_on: "2027-03-02" }), today), "26 Feb to 2 Mar");
});

test("only what's missing about a trip is asked", () => {
  const days = { starts_on: "2027-02-12", ends_on: "2027-02-18" }, people = [{ id: "a", name: "Aman" }];
  assert.equal(tripAsk(trip({ month: "2027-02" })), "Which days, and who's going?");
  assert.equal(tripAsk(trip({ people })), "Which days?");
  assert.equal(tripAsk(trip(days)), "Who's going?");
  assert.equal(tripAsk(trip({ ...days, people })), "Any plans yet?");
  assert.equal(tripAsk(trip({ ...days, people, note: "Houseboat" })), null);
});

test("people: likes as separate things, what to ask, birthdays with and without a year", () => {
  assert.deepEqual(likesOf("blue pottery; jasmine tea\nno horror"), ["blue pottery", "jasmine tea", "no horror"]);
  assert.deepEqual(likesOf(null), []);
  assert.match(personAsk({ relation: null }), /Who are they/);
  assert.equal(birthdayLine("1904-01-11", today), "11 January, in 12 days");
  assert.equal(birthdayLine("1965-01-11", today), "11 January, turns 62 in 12 days");
  assert.equal(birthdayLine("1904-12-30", today), "30 December, today");
  assert.equal(birthdayLine("1965-07-01", today), "1 July");
});
