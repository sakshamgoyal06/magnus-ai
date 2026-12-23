import { test } from "node:test";
import assert from "node:assert/strict";
import { doneForToday, pickIsStale, catchUpCount, widgetMinutesFree, backoffMs, blocksQueue, failCause, failMessage, multipartBody, conflicts, extractUrl, minutesFree, mmss, nextRound, sharedAppFromUrl, snoozeTime, whenLabel, addDaysYmd, journalPrefix, playUrl, youtubeId, nextEvent, widgetData, widgetFlash, parseQuick, pushToDay, receiptLine } from "./logic.ts";

test("pomodoro: short breaks, long break after 4 focus rounds", () => {
  assert.deepEqual(nextRound("focus", 1), { kind: "short_break", minutes: 5 });
  assert.deepEqual(nextRound("focus", 4), { kind: "long_break", minutes: 15 });
  assert.deepEqual(nextRound("short_break", 1), { kind: "focus", minutes: 25 });
  assert.equal(mmss(25 * 60), "25:00");
  assert.equal(mmss(61), "01:01");
});

test("offline queue backs off", () => {
  assert.equal(backoffMs(1), 3000);
  assert.equal(backoffMs(2), 10000);
  assert.equal(backoffMs(99), 300000);
  assert.equal(backoffMs(0), 3000);
});

test("failed sends say the real reason", () => {
  const base = { timedOut: false, wentBackground: false, phoneOnline: true, serverUp: true };
  assert.equal(failCause(base), "dropped");
  assert.equal(failCause({ ...base, wentBackground: true, phoneOnline: false }), "background");
  assert.equal(failCause({ ...base, phoneOnline: false }), "phone_offline");
  assert.equal(failCause({ ...base, serverUp: false }), "server_down");
  assert.equal(failCause({ ...base, timedOut: true }), "timeout");
  assert.equal(failCause({ ...base, phoneOnline: null, serverUp: null }), "dropped");
  assert.match(failMessage("dropped", "photo", "Network request failed"), /^The photo upload failed on the way \(Network request failed\)/);
  assert.equal(blocksQueue("phone_offline"), true);
  assert.equal(blocksQueue("dropped"), false);
  assert.equal(blocksQueue("background"), false);
});

test("calendar conflicts and free minutes", () => {
  const d = (h: number, m = 0) => new Date(2026, 11, 3, h, m);
  const ev = [
    { id: "a", title: "Standup", start: d(10), end: d(10, 30) },
    { id: "b", title: "Dentist", start: d(10, 15), end: d(11) },
    { id: "c", title: "Lunch", start: d(13), end: d(14) },
    { id: "x", title: "Holiday", start: d(0), end: d(23, 59), allDay: true },
  ];
  assert.deepEqual(conflicts(ev).map(([a, b]) => a.id + b.id), ["ab"]);
  assert.equal(minutesFree(ev, d(11, 30), d(21)), 90);
  assert.equal(minutesFree(ev, d(10, 20), d(21)), 0);
  assert.equal(minutesFree(ev, d(15), d(21)), 360);
});

test("snooze", () => {
  const now = new Date(2026, 11, 3, 14, 0);
  assert.equal(snoozeTime("tonight", now).getHours(), 20);
  const late = new Date(2026, 11, 3, 19, 55);
  assert.equal(snoozeTime("tonight", late).getHours(), 20);
  assert.equal(snoozeTime("tonight", late).getMinutes(), 55);
  const t = snoozeTime("tomorrow", now, "07:30");
  assert.equal(t.getDate(), 4);
  assert.equal(t.getHours(), 7);
});

test("share helpers", () => {
  assert.equal(extractUrl("Watch this: https://youtu.be/abc123."), "https://youtu.be/abc123");
  assert.equal(sharedAppFromUrl("https://open.spotify.com/track/1"), "Spotify");
  assert.equal(sharedAppFromUrl("https://www.youtube.com/watch?v=1"), "YouTube");
});

test("when labels", () => {
  const now = new Date(2026, 11, 3, 9, 0);
  assert.equal(whenLabel({ due_date: "2026-12-01", remind_at: null, event_start: null }, now), "Overdue");
  assert.equal(whenLabel({ due_date: "2026-12-04", remind_at: null, event_start: null }, now), "Tomorrow");
  assert.equal(addDaysYmd("2026-12-31", 1), "2027-01-01");
});

test("journalPrefix routes diary text and leaves captures alone", () => {
  assert.equal(journalPrefix("journal: bahut thak gaya aaj"), "bahut thak gaya aaj");
  assert.equal(journalPrefix("Dear diary, good day"), "good day");
  assert.equal(journalPrefix("add journal to shopping"), null);
  assert.equal(journalPrefix("journaling app idea"), null);
});

test("playUrl: YouTube for Watch, YouTube Music for Songs", () => {
  const base = { title: "Kun Faya Kun", url: null, youtube_video_id: null };
  assert.equal(playUrl({ ...base, list: "watch", youtube_video_id: "dQw4w9WgXcQ" }), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(playUrl({ ...base, list: "songs", youtube_video_id: "dQw4w9WgXcQ" }), "https://music.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(playUrl({ ...base, list: "songs", url: "https://youtu.be/dQw4w9WgXcQ?si=x" }), "https://music.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(playUrl({ ...base, list: "watch", url: "https://www.netflix.com/title/1" }), "https://www.netflix.com/title/1");
  assert.equal(playUrl({ ...base, list: "watch" }), "https://www.youtube.com/results?search_query=Kun%20Faya%20Kun");
  assert.equal(playUrl({ ...base, list: "songs", title: "तुम ही हो " }), `https://music.youtube.com/search?q=${encodeURIComponent("तुम ही हो")}`);
  assert.equal(youtubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(youtubeId("https://example.com/watch?v=dQw4w9WgXcQ"), null);
});

test("multipart body is what a server parses", async () => {
  const body = multipartBody([
    { name: "kind", value: "photo" },
    { name: "images", filename: "photo-0.jpg", type: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0x00, 0xff]) },
  ], "b0und");
  const form = await new Response(body, { headers: { "content-type": "multipart/form-data; boundary=b0und" } }).formData();
  assert.equal(form.get("kind"), "photo");
  const img = form.get("images") as File;
  assert.equal(img.name, "photo-0.jpg");
  assert.equal(img.type, "image/jpeg");
  assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [0xff, 0xd8, 0x00, 0xff]);
});

test("widget: next calendar event skips all-day and finished ones", () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 11, h, m);
  const now = at(10, 15);
  const events = [
    { id: "a", title: "Holiday", start: at(0), end: at(23, 59), allDay: true },
    { id: "b", title: "Gym", start: at(7), end: at(8) },
    { id: "c", title: "Lunch", start: at(13), end: at(14) },
    { id: "d", title: "Standup", start: at(10), end: at(10, 30) },
  ];
  assert.equal(nextEvent(events, now)?.title, "Standup");
  assert.equal(nextEvent(events, at(15)), null);
  const w = widgetData({ today: null, pick: null, events, unsorted: 2, queued: 0, now });
  assert.deepEqual(w.event, { title: "Standup", when: "Now" });
  assert.deepEqual(widgetData({ today: null, pick: null, events, unsorted: 0, queued: 0, now: at(11) }).event, { title: "Lunch", when: "13:00" });
  assert.equal(w.unsorted, 2);
  assert.equal(w.next, null);
});

test("widget: a today pick beats the first focus item", () => {
  const now = new Date(2026, 11, 11, 9);
  const item = (title: string) => ({ title, pillar: "joy", due_date: "2026-12-11", remind_at: null, event_start: null });
  const today = { focusItems: [item("Write")], due: [item("A"), item("B"), item("C"), item("D")] };
  const base = { today, events: [], unsorted: 0, queued: 1, now };
  assert.deepEqual(widgetData({ ...base, pick: null }).next, { title: "Write", why: "focus", pillar: "joy", firstStep: null, itemId: null, logId: null });
  assert.deepEqual(widgetData({ ...base, pick: { item: { id: "i9", title: "Call mom", pillar: null }, why: "10 min free", firstStep: "Find her number" }, logId: "L1" }).next,
    { title: "Call mom", why: "10 min free", pillar: null, firstStep: "Find her number", itemId: "i9", logId: "L1" });
  assert.deepEqual(widgetData({ ...base, pick: null }).due.map((d) => d.when), ["Today", "Today", "Today"]);
});

test("one thing widget: catch up count and overdue", () => {
  const now = new Date(2026, 11, 15, 9);
  const w = widgetData({ today: { focusItems: [], due: [], overdue: [{}, {}, {}] }, pick: null, events: [], unsorted: 2, queued: 0, now });
  assert.equal(w.overdue, 3);
  assert.equal(catchUpCount(w), 5);
  assert.equal(catchUpCount({ unsorted: 1 }), 1);
  assert.equal(catchUpCount(null), 0);
});

test("one thing widget: a pick stays put for 3 hours, never past today", () => {
  const now = new Date(2026, 11, 15, 14);
  assert.equal(pickIsStale(null, now), true);
  assert.equal(pickIsStale("nonsense", now), true);
  assert.equal(pickIsStale(new Date(2026, 11, 15, 12).toISOString(), now), false);
  assert.equal(pickIsStale(new Date(2026, 11, 15, 10, 30).toISOString(), now), true);
  assert.equal(pickIsStale(new Date(2026, 11, 14, 13).toISOString(), now), true);
  assert.equal(pickIsStale(new Date(2026, 11, 16, 13).toISOString(), now), true);
});

test("one thing widget: free time until the next event", () => {
  const now = new Date(2026, 11, 15, 9);
  const ev = (h: number, m = 0) => ({ id: String(h), title: "x", start: new Date(2026, 11, 15, h, m), end: new Date(2026, 11, 15, h + 1, m) });
  assert.equal(widgetMinutesFree([ev(10)], now), 60);
  assert.equal(widgetMinutesFree([ev(9, 5)], now), 10);
  assert.equal(widgetMinutesFree([ev(8, 30)], now), 10);
  assert.equal(widgetMinutesFree([], now), null);
  assert.equal(widgetMinutesFree([], new Date(2026, 11, 15, 23)), 60);
});

test("widget capture: what comes back from the sheet or camera", () => {
  assert.deepEqual(parseQuick({ kind: "voice", text: "  kal 6 baje mummy ko call  " }), { kind: "voice", text: "kal 6 baje mummy ko call", imageUri: null });
  assert.deepEqual(parseQuick({ kind: "photo", imageUri: "file:///data/user/0/x/cache/quick/p.jpg" }), { kind: "photo", text: null, imageUri: "file:///data/user/0/x/cache/quick/p.jpg" });
  assert.equal(parseQuick({ kind: "text", text: "   " }), null);
  assert.equal(parseQuick({ kind: "photo", imageUri: "content://evil/x" }), null);
  assert.equal(parseQuick({ kind: "share", text: "hi" }), null);
  assert.equal(parseQuick(undefined), null);
});

test("widget capture: what the widget shows for 5 seconds", () => {
  const item = { id: "i1", title: "Past Lives" };
  assert.equal(widgetFlash("x", { state: "sent", reply: null }, { reply: "Added to Watch.", cards: [] }).reply, "Added to Watch.");
  const one = widgetFlash("x", { state: "sent", reply: null }, { reply: null, cards: [{ kind: "saved", item }] });
  assert.equal(one.reply, "Filed: Past Lives");
  assert.equal(one.itemId, "i1");
  assert.equal(widgetFlash("x", null, { reply: "ok", cards: [{ kind: "saved", item }, { kind: "saved", item: { id: "i2", title: "B" } }] }).itemId, null);
  assert.equal(widgetFlash("x", { state: "queued", reply: "offline" }, null).state, "queued");
  assert.deepEqual(widgetFlash("x", { state: "failed", reply: "Too big" }, null), { state: "failed", said: "x", reply: "Too big" });
  assert.match(widgetFlash("x", { state: "sending", reply: null }, null).reply, /in Chat/);
});

test("catch up: pushing keeps a reminder's time of day", () => {
  assert.deepEqual(pushToDay({ due_date: "2026-12-10", remind_at: null }, "2026-12-16"), { dueDate: "2026-12-16" });
  const r = pushToDay({ due_date: "2026-12-10", remind_at: new Date(2026, 11, 10, 9, 30).toISOString() }, "2026-12-16");
  assert.equal(r.dueDate, "2026-12-16");
  const at = new Date(r.remindAt!);
  assert.deepEqual([at.getDate(), at.getHours(), at.getMinutes()], [16, 9, 30]);
});

test("receipt line: when it comes back, and when Magnus picked the date", () => {
  const now = new Date(2026, 11, 10, 12, 0);
  const blank = { due_date: null, remind_at: null, event_start: null };
  assert.equal(receiptLine({ ...blank, due_date: "2026-12-11", type: "todo" }, now), "Comes back tomorrow");
  assert.equal(receiptLine({ ...blank, due_date: "2026-12-11", type: "todo" }, now, { whenGuessed: true }), "Comes back tomorrow (picked for you)");
  assert.equal(receiptLine({ ...blank, person: "Aman", place: "Jaipur", type: "todo" }, now), "Aman · @ Jaipur");
  assert.equal(receiptLine({ ...blank, type: "list_item" }, now), null);
});

test("a repeat done today counts as done until its next day", () => {
  const now = new Date(2026, 11, 23, 10, 0);
  const i = { status: "active", completed_at: new Date(2026, 11, 23, 9, 30).toISOString(), remind_at: new Date(2026, 11, 24, 9, 0).toISOString() };
  assert.equal(doneForToday(i, now), true);
  assert.equal(doneForToday(i, new Date(2026, 11, 24, 8, 0)), false);
  assert.equal(doneForToday({ ...i, remind_at: new Date(2026, 11, 23, 20, 0).toISOString() }, now), false);
  assert.equal(doneForToday({ ...i, completed_at: null }, now), false);
  assert.equal(doneForToday({ ...i, status: "done" }, now), false);
});
