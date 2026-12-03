import { timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z, ZodError } from "zod";
import type { Brain } from "./ai/brain.js";
import type { Journaler } from "./ai/journal.js";
import type { Transcriber } from "./ai/transcribe.js";
import type { Db } from "./db/db.js";
import type { DraftWriter } from "./ai/gmail.js";
import type { Item } from "./domain/types.js";
import { FEATURES, GoogleError, type Feature, type Google } from "./google/google.js";
import { editSpend, monthSpends, monthTotals, setSpendDeleted, SPEND_CATEGORIES, syncGmailSpends, type SpendReader } from "./domain/spends.js";
import { processCapture, undoCapture } from "./domain/captures.js";
import { closeGoal, currentSeason, goalGap, listGoals, saveSeason, setFocus, upsertGoal } from "./domain/goals.js";
import {
  createEntry, deleteAllJournal, deleteEntry, editEntry, exportJournal, getEntry, getThread, listEntries, listThreads,
  mergeThreads, nextReflection, patterns, reactReflection, renameThread, reopenThread, solveThread, ThreadError,
} from "./domain/journal.js";
import { changeStatus, createItem, getItem, listItems, logProgress, restore, softDelete, updateItem } from "./domain/items.js";
import { activeMode, endMode, ModeError, MODE_RULES, startMode } from "./domain/modes.js";
import { StatusError } from "./domain/status.js";
import { addDays, localDate } from "./domain/time.js";
import { buildToday, setHealthScore, TAP_SCORES } from "./domain/today.js";
import {
  Fit, ItemType, ListName, ModeKind, PauseReason, Pillar, Progress, Rating, ResumeTrigger, Status,
} from "./domain/types.js";
import { whatNow } from "./domain/whatNow.js";
import { youtubeRoutes } from "./routes/youtube.js";
import { tidyAfterStatus } from "./google/youtube.js";

export interface AppDeps {
  db: Db;
  brain: Brain;
  journaler: Journaler;
  /** Null when the four Google variables aren't set. */
  google?: Google | null;
  /** Haiku: reads alert emails the code can't, and writes Gmail drafts. */
  mail?: (SpendReader & DraftWriter) | null;
  transcriber: Transcriber | null;
  ownerToken: string;
  timeZone: string;
  now?: () => Date;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 5 } });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ItemBody = z.object({
  type: ItemType,
  title: z.string().min(1).max(300),
  list: ListName.nullish(),
  notes: z.string().nullish(),
  pillar: Pillar.nullish(),
  dueDate: date.nullish(),
  remindAt: z.string().nullish(),
  eventStart: z.string().nullish(),
  eventEnd: z.string().nullish(),
  person: z.string().nullish(),
  place: z.string().nullish(),
  fit: Fit.nullish(),
  progress: Progress.nullish(),
  someday: z.boolean().optional(),
  goalId: z.string().uuid().nullish(),
});

const StatusBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("done"), rating: Rating.optional(), note: z.string().optional() }),
  z.object({ action: z.literal("pause"), reason: PauseReason, note: z.string().optional(), resume: ResumeTrigger.optional() }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("drop"), note: z.string().optional() }),
  z.object({ action: z.literal("reopen") }),
]);

export function createApp(deps: AppDeps) {
  const { db } = deps;
  const today = () => localDate(deps.now?.() ?? new Date(), deps.timeZone);
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => { res.json({ ok: true }); });

  // Google sends the browser back here after sign-in. Outside /v1: it carries a one-time state, not the owner token.
  app.get("/google/callback", (req, res) => {
    const page = (title: string, line: string) => res.type("html").send(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>LifeOS</title>` +
      `<body style="font-family:system-ui;padding:32px;line-height:1.5"><h2>${title}</h2><p>${line}</p></body>`,
    );
    const q = req.query as Record<string, string | undefined>;
    if (!deps.google) { page("Google isn't set up", "Add the Google variables on the LifeOS server first."); return; }
    if (q.error || !q.code || !q.state) { page("Not connected", "Google sign-in was cancelled. You can close this and try again from LifeOS."); return; }
    deps.google.callback(q.code, q.state)
      .then((r) => page("Connected", `LifeOS is connected to ${escapeHtml(r.email ?? "your Google account")}. You can close this and go back to the app.`))
      .catch((e) => page("Not connected", escapeHtml(e instanceof Error ? e.message : "Something went wrong.")));
  });

  const expected = Buffer.from(`Bearer ${deps.ownerToken}`);
  app.use("/v1", (req, res, next) => {
    const got = Buffer.from(req.get("authorization") ?? "");
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      res.status(401).json({ error: "Not signed in" });
      return;
    }
    next();
  });

  const r = express.Router();
  const h = (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

  // Capture: text, voice (audio file), photo(s), or a share. Multipart so audio and photos can ride along.
  r.post("/captures", upload.fields([{ name: "audio", maxCount: 1 }, { name: "images", maxCount: 4 }]), h(async (req, res) => {
    const body = z.object({
      clientId: z.string().min(8).max(100),
      kind: z.enum(["text", "voice", "photo", "share"]),
      text: z.string().max(20_000).optional(),
      sharedUrl: z.string().max(2000).optional(),
      sharedApp: z.string().max(100).optional(),
      capturedAt: z.string().optional(),
    }).parse(req.body);
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const audio = files.audio?.[0];
    const images = (files.images ?? []).filter((f) => /^image\/(jpeg|png|webp)$/.test(f.mimetype));
    const result = await processCapture(
      { db, brain: deps.brain, transcriber: deps.transcriber, timeZone: deps.timeZone, now: deps.now },
      {
        ...body,
        audio: audio ? { data: audio.buffer, mimeType: audio.mimetype } : null,
        images: images.map((f) => ({ data: f.buffer, mimeType: f.mimetype })),
      },
    );
    res.status(result.status === "failed" ? 503 : 200).json(result);
  }));

  r.post("/captures/:id/undo", h(async (req, res) => {
    const ok = await undoCapture(db, String(req.params.id), deps.timeZone, deps.now?.());
    res.status(ok ? 200 : 409).json({ ok });
  }));

  r.get("/items", h(async (req, res) => {
    const q = z.object({
      list: ListName.optional(), type: ItemType.optional(), since: z.string().optional(),
      status: z.string().optional(), someday: z.enum(["true", "false"]).optional(),
    }).parse(req.query);
    const status = q.status?.split(",").map((s) => Status.parse(s));
    const items = await listItems(db, {
      list: q.list, type: q.type, status, updatedSince: q.since,
      someday: q.someday == null ? undefined : q.someday === "true", limit: 2000,
    });
    res.json({ items, serverTime: new Date().toISOString() });
  }));

  r.post("/items", h(async (req, res) => {
    const b = ItemBody.parse(req.body);
    res.status(201).json(await createItem(db, { ...b, source: "app" }));
  }));

  r.get("/items/:id", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    const children = await listChildren(db, item.id);
    res.json({ item, children });
  }));

  r.patch("/items/:id", h(async (req, res) => {
    const b = ItemBody.partial().omit({ type: true }).extend({ type: ItemType.optional() }).parse(req.body);
    const item = await updateItem(db, String(req.params.id), b);
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    res.json(item);
  }));

  r.post("/items/:id/status", h(async (req, res) => {
    const item = await changeStatus(db, String(req.params.id), StatusBody.parse(req.body));
    res.json(await tidyAfterStatus(db, deps.google ?? null, item));
  }));

  r.post("/items/:id/progress", h(async (req, res) => {
    const b = z.object({ add: z.number().optional(), set: z.number().optional(), stage: z.string().optional() }).parse(req.body);
    res.json(await logProgress(db, String(req.params.id), b));
  }));

  r.delete("/items/:id", h(async (req, res) => { await softDelete(db, String(req.params.id)); res.json({ ok: true }); }));
  r.post("/items/:id/restore", h(async (req, res) => { await restore(db, String(req.params.id)); res.json({ ok: true }); }));

  r.get("/today", h(async (_req, res) => { res.json(await buildToday(db, today(), deps.timeZone)); }));

  r.post("/day/score", h(async (req, res) => {
    const b = z.union([
      z.object({ score: z.number().int().min(0).max(100) }),
      z.object({ tap: z.enum(["good", "okay", "low"]) }),
    ]).parse(req.body);
    const score = "score" in b ? b.score : TAP_SCORES[b.tap];
    res.json(await setHealthScore(db, today(), score, "score" in b ? "health_app" : "tap"));
  }));

  r.post("/what-now", h(async (req, res) => {
    const b = z.object({
      minutesFree: z.number().int().nonnegative().nullable().default(null),
      notNow: z.array(z.string()).default([]),
    }).parse(req.body ?? {});
    const d = today();
    const [log] = await db.query<{ day_mode: string | null }>(`select day_mode from day_log where day = $1`, [d]);
    const mode = await activeMode(db, d);
    const season = await currentSeason(db);
    const goals = await listGoals(db);
    const items = await listItems(db, { status: ["active", "doing"], someday: false, limit: 2000 });
    const pick = whatNow(items, {
      today: d,
      minutesFree: b.minutesFree,
      pillarOrder: season?.pillar_order ?? ["wealth", "health", "wisdom", "joy"],
      focusGoalIds: goals.filter((g) => g.status === "focus").map((g) => g.id),
      goalGap: Object.fromEntries(goals.map((g) => [g.id, goalGap(g, d)])),
      energy: log?.day_mode === "recover" ? "low" : log?.day_mode === "push" ? "high" : "medium",
      mode: mode?.kind ?? null,
      notNow: b.notNow,
    });
    res.json({ pick });
  }));

  // Pomodoro rounds, sent when a round ends (or later from the offline queue).
  r.post("/sessions", h(async (req, res) => {
    const b = z.object({
      clientId: z.string().min(8),
      itemId: z.string().uuid().nullish(),
      pillar: Pillar.nullish(),
      kind: z.enum(["focus", "short_break", "long_break"]).default("focus"),
      startedAt: z.string(),
      plannedMinutes: z.number().int().positive(),
      actualMinutes: z.number().nonnegative(),
      completed: z.boolean(),
    }).parse(req.body);
    const [row] = await db.query(
      `insert into focus_sessions (client_id, item_id, pillar, kind, started_at, planned_minutes, actual_minutes, completed)
       values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (client_id) do update set actual_minutes = excluded.actual_minutes, completed = excluded.completed
       returning *`,
      [b.clientId, b.itemId ?? null, b.pillar ?? null, b.kind, b.startedAt, b.plannedMinutes, b.actualMinutes, b.completed],
    );
    res.json(row);
  }));

  r.get("/modes/active", h(async (_req, res) => {
    const m = await activeMode(db, today());
    res.json({ mode: m ? { ...m, label: MODE_RULES[m.kind].label } : null });
  }));

  r.post("/modes", h(async (req, res) => {
    const b = z.object({ kind: ModeKind, endsOn: date.optional(), place: z.string().optional(), note: z.string().optional() }).parse(req.body);
    const out = await startMode(db, today(), b.kind, b);
    res.status(201).json({ ...out, mode: { ...out.mode, label: MODE_RULES[out.mode.kind].label } });
  }));

  r.post("/modes/:id/end", h(async (req, res) => { res.json(await endMode(db, String(req.params.id), today())); }));

  r.get("/goals", h(async (_req, res) => {
    const d = today();
    res.json({ goals: (await listGoals(db)).map((g) => ({ ...g, gap: goalGap(g, d) })), season: await currentSeason(db) });
  }));

  r.post("/goals", h(async (req, res) => {
    const b = z.object({
      id: z.string().uuid().optional(), pillar: Pillar, title: z.string().min(1), why: z.string().nullish(),
      measure: z.string().nullish(), target: z.number().nullish(), current: z.number().nullish(), unit: z.string().nullish(),
      due_date: date.nullish(),
    }).parse(req.body);
    res.json(await upsertGoal(db, b as never));
  }));

  r.post("/goals/:id/focus", h(async (req, res) => { res.json(await setFocus(db, String(req.params.id))); }));

  r.post("/goals/:id/close", h(async (req, res) => {
    const b = z.object({ status: z.enum(["done", "dropped"]), reason: z.string().optional() }).parse(req.body);
    res.json(await closeGoal(db, String(req.params.id), b.status, b.reason));
  }));

  r.get("/season", h(async (_req, res) => { res.json({ season: await currentSeason(db) }); }));

  r.put("/season", h(async (req, res) => {
    const b = z.object({
      north_star: z.string().nullish(),
      pillar_order: z.array(Pillar).length(4).optional(),
      non_negotiables: z.array(z.object({ title: z.string(), when: z.string(), pillar: Pillar.optional() })).optional(),
      joy_picks: z.array(z.string()).optional(),
      day: z.object({ wake: z.string(), workStart: z.string(), workEnd: z.string(), brief: z.string(), shutdown: z.string() }).optional(),
    }).parse(req.body);
    res.json(await saveSeason(db, b as never));
  }));

  // Lists tab header: how full each shelf is, and the year shelf.
  r.get("/lists/summary", h(async (_req, res) => {
    const year = today().slice(0, 4);
    const rows = await db.query<{ list: string; want: number; doing: number; done_this_year: number }>(
      `select list,
         count(*) filter (where status = 'active')::int as want,
         count(*) filter (where status = 'doing')::int as doing,
         count(*) filter (where status = 'done' and to_char(completed_at, 'YYYY') = $1)::int as done_this_year
       from items where list is not null and deleted_at is null and parent_id is null group by list`,
      [year],
    );
    res.json({ year, lists: rows });
  }));

  r.get("/lists/:list/surprise", h(async (req, res) => {
    const list = ListName.parse(req.params.list);
    const q = z.object({ minutesFree: z.coerce.number().optional(), skip: z.string().optional() }).parse(req.query);
    const skip = q.skip?.split(",") ?? [];
    const items = await listItems(db, { list, status: ["active", "doing"], limit: 2000 });
    const fits = items.filter((i) => !skip.includes(i.id) && !i.parent_id &&
      (q.minutesFree == null || (i.fit?.minutes ?? 0) <= q.minutesFree));
    const pick = fits.length ? fits[Math.floor(Math.random() * fits.length)] : null;
    res.json({ pick });
  }));

  // Chat tab history, newest first. The app also keeps its own copy for offline reading.
  r.get("/captures", h(async (req, res) => {
    const q = z.object({ before: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const rows = await db.query(
      `select id, client_id, kind, text, transcript, shared_url, status, reply, result -> 'cards' as cards, undone_at, captured_at
       from captures where ($1::timestamptz is null or captured_at < $1::timestamptz)
       order by captured_at desc limit $2`,
      [q.before ?? null, q.limit],
    );
    res.json({ captures: rows });
  }));

  // Onboarding and Settings: is the server reachable, what came over from Notion, is setup done.
  r.get("/status", h(async (_req, res) => {
    const [counts] = await db.query<{ items: number; imported: number; lists: number; goals: number }>(
      `select (select count(*) from items where deleted_at is null)::int as items,
              (select count(*) from items where deleted_at is null and source = 'import')::int as imported,
              (select count(*) from items where deleted_at is null and list is not null)::int as lists,
              (select count(*) from goals)::int as goals`,
    );
    res.json({
      ok: true, today: today(), timeZone: deps.timeZone, ...counts,
      setupDone: !!(await currentSeason(db)), speechToText: !!deps.transcriber,
    });
  }));

  // Week tab and Sunday review: what's coming in the next 7 days and what got done in the last 7.
  r.get("/week", h(async (req, res) => {
    const q = z.object({ start: date.optional() }).parse(req.query);
    const start = q.start ?? today();
    const end = addDays(start, 6);
    const lastWeek = addDays(start, -7);
    const coming = await db.query(
      `select * from items where deleted_at is null and status in ('active','doing') and not someday and (
         (due_date between $1 and $2) or ((remind_at at time zone $3)::date between $1::date and $2::date)
         or ((event_start at time zone $3)::date between $1::date and $2::date))
       order by coalesce(event_start, remind_at, due_date::timestamptz)`,
      [start, end, deps.timeZone],
    );
    const done = await db.query(
      `select * from items where deleted_at is null and status = 'done'
         and (completed_at at time zone $3)::date between $1::date and $2::date order by completed_at desc`,
      [lastWeek, addDays(start, -1), deps.timeZone],
    );
    const waiting = await db.query(
      `select * from items where deleted_at is null and status in ('active','doing','paused')
         and (type = 'waiting_on' or pause_reason = 'waiting_on_someone') order by created_at`,
    );
    const someday = await db.query(
      `select * from items where deleted_at is null and status = 'active' and someday order by updated_at desc limit 30`,
    );
    const focus = await db.query<{ pillar: string | null; minutes: number; rounds: number }>(
      `select pillar, coalesce(sum(actual_minutes), 0)::float as minutes, count(*) filter (where completed)::int as rounds
       from focus_sessions where kind = 'focus' and (started_at at time zone $3)::date between $1::date and $2::date
       group by pillar`,
      [lastWeek, addDays(start, -1), deps.timeZone],
    );
    const moved = await db.query(
      `select * from items where deleted_at is null and status = 'active' and moved_count >= 3 order by moved_count desc limit 10`,
    );
    res.json({ start, end, coming, done, waiting, someday, focus, moved });
  }));

  r.post("/day/approve", h(async (req, res) => {
    const b = z.object({ plan: z.unknown().optional() }).parse(req.body ?? {});
    const [row] = await db.query(
      `insert into day_log (day, plan, approved_at) values ($1, $2::jsonb, now())
       on conflict (day) do update set plan = coalesce(excluded.plan, day_log.plan), approved_at = now(), updated_at = now()
       returning *`,
      [today(), b.plan == null ? null : JSON.stringify(b.plan)],
    );
    res.json(row);
  }));

  // The 2-minute shutdown: one line about the day, kept with the day.
  r.post("/day/shutdown", h(async (req, res) => {
    const b = z.object({ note: z.string().max(2000).nullish(), day: date.optional() }).parse(req.body ?? {});
    const [row] = await db.query(
      `insert into day_log (day, shutdown_note) values ($1, $2)
       on conflict (day) do update set shutdown_note = excluded.shutdown_note, updated_at = now() returning *`,
      [b.day ?? today(), b.note ?? null],
    );
    res.json(row);
  }));

  // Journal. Entries keep the person's words; everything derived is editable. Text never goes to logs.
  r.post("/journal/entries", upload.single("audio"), h(async (req, res) => {
    const b = z.object({
      clientId: z.string().min(8).max(100),
      kind: z.enum(["voice", "text", "mood"]),
      text: z.string().max(50_000).optional(),
      mood: z.coerce.number().int().min(-2).max(2).optional(),
      capturedAt: z.string().optional(),
    }).parse(req.body);
    const audio = req.file;
    const view = await createEntry(
      { db, journaler: deps.journaler, transcriber: deps.transcriber, timeZone: deps.timeZone, now: deps.now },
      { ...b, audio: audio ? { data: audio.buffer, mimeType: audio.mimetype } : null },
    );
    res.status(view.entry.status === "failed" ? 503 : 200).json(view);
  }));

  r.get("/journal/entries", h(async (req, res) => {
    const q = z.object({ before: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    res.json({ entries: await listEntries(db, q) });
  }));

  r.get("/journal/entries/:id", h(async (req, res) => {
    const e = await getEntry(db, String(req.params.id));
    if (!e) { res.status(404).json({ error: "Not found" }); return; }
    const threads = await db.query(
      `select t.id, t.title, t.status, m.quote from journal_mentions m join journal_threads t on t.id = m.thread_id where m.entry_id = $1`,
      [e.id],
    );
    res.json({ entry: e, threads });
  }));

  r.patch("/journal/entries/:id", h(async (req, res) => {
    const list = z.array(z.string().max(300)).max(20);
    const b = z.object({
      mood: z.number().int().min(-2).max(2).nullable().optional(),
      energy: z.number().int().min(-2).max(2).nullable().optional(),
      feelings: list.optional(), themes: list.optional(), wins: list.optional(), struggles: list.optional(),
      gratitude: list.optional(), people: list.optional(), summary: z.string().max(400).nullable().optional(),
    }).strict().parse(req.body);
    const e = await editEntry(db, String(req.params.id), b);
    if (!e) { res.status(404).json({ error: "Not found" }); return; }
    res.json(e);
  }));

  r.delete("/journal/entries/:id", h(async (req, res) => {
    res.status((await deleteEntry(db, String(req.params.id))) ? 200 : 404).json({ ok: true });
  }));

  r.get("/journal/threads", h(async (_req, res) => { res.json({ threads: await listThreads(db, today()) }); }));

  r.get("/journal/threads/:id", h(async (req, res) => {
    const t = await getThread(db, String(req.params.id), today());
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    res.json(t);
  }));

  r.post("/journal/threads/:id/solve", h(async (req, res) => {
    const b = z.object({ entryId: z.string().uuid().nullish() }).parse(req.body ?? {});
    res.json(await solveThread(db, String(req.params.id), today(), deps.timeZone, b.entryId));
  }));
  r.post("/journal/threads/:id/reopen", h(async (req, res) => { res.json(await reopenThread(db, String(req.params.id), today())); }));
  r.post("/journal/threads/:id/rename", h(async (req, res) => {
    const b = z.object({ title: z.string().min(1).max(200) }).parse(req.body);
    res.json(await renameThread(db, String(req.params.id), b.title, today()));
  }));
  r.post("/journal/threads/:id/merge", h(async (req, res) => {
    const b = z.object({ into: z.string().uuid() }).parse(req.body);
    res.json(await mergeThreads(db, String(req.params.id), b.into, today()));
  }));

  r.get("/journal/reflection", h(async (_req, res) => {
    res.json({ reflection: await nextReflection(db, deps.now?.() ?? new Date()) });
  }));
  r.post("/journal/reflections/:id/react", h(async (req, res) => {
    const b = z.object({ reaction: z.enum(["helpful", "not_helpful"]).nullable().default(null) }).parse(req.body ?? {});
    res.json({ ok: await reactReflection(db, String(req.params.id), b.reaction) });
  }));

  r.get("/journal/patterns", h(async (_req, res) => { res.json(await patterns(db, today())); }));
  r.get("/journal/export", h(async (_req, res) => { res.json(await exportJournal(db)); }));
  r.post("/journal/delete-all", h(async (req, res) => {
    z.object({ confirm: z.literal("delete my journal") }).parse(req.body);
    await deleteAllJournal(db);
    res.json({ ok: true });
  }));

  // Google: status, connect (one-time link), disconnect, and calendar for one item.
  const google = () => {
    if (!deps.google) throw new GoogleError("Google isn't set up on the server yet.", 409);
    return deps.google;
  };
  r.get("/google", h(async (_req, res) => {
    res.json(deps.google ? await deps.google.status() : { configured: false, connected: false, email: null, features: Object.fromEntries(FEATURES.map((f) => [f, false])) });
  }));
  r.post("/google/connect", h(async (req, res) => {
    const b = z.object({ features: z.array(z.enum(FEATURES)).default([...FEATURES]) }).parse(req.body ?? {});
    res.json({ url: await google().authUrl(b.features as Feature[]) });
  }));
  r.post("/google/disconnect", h(async (_req, res) => { await google().disconnect(); res.json({ ok: true }); }));

  r.post("/items/:id/calendar", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    if (item.google_event_id) { res.json(item); return; }
    const ev = await google().addToCalendar(item);
    const [row] = await db.query(
      `update items set google_event_id = $2, google_event_link = $3, updated_at = now() where id = $1 returning *`,
      [item.id, ev.id, ev.link],
    );
    res.json(row);
  }));
  r.delete("/items/:id/calendar", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    if (item.google_event_id) await google().removeFromCalendar(item.google_event_id);
    const [row] = await db.query(
      `update items set google_event_id = null, google_event_link = null, updated_at = now() where id = $1 returning *`, [item.id],
    );
    res.json(row);
  }));

  // YouTube and YouTube Music: list items go on the private LifeOS Watch / LifeOS Songs playlists.
  const toPlaylist = async (item: Item) => {
    if (item.list !== "watch" && item.list !== "songs") throw new GoogleError("Only Watch and Songs items go on a YouTube playlist.", 400);
    if (item.youtube_playlist_item_id) return item;
    const video = item.youtube_video_id ? { id: item.youtube_video_id } : await google().findVideo(item);
    if (!video) throw new GoogleError(`Couldn't find "${item.title}" on YouTube. Add its link to the item and try again.`, 404);
    const pi = await google().addToPlaylist(item.list, video.id);
    const [row] = await db.query<Item>(
      `update items set youtube_video_id = $2, youtube_playlist_item_id = $3, updated_at = now() where id = $1 returning *`,
      [item.id, video.id, pi],
    );
    return row;
  };
  r.post("/items/:id/youtube", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    res.json(await toPlaylist(item));
  }));
  r.delete("/items/:id/youtube", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    if (item.youtube_playlist_item_id) await google().removeFromPlaylist(item.youtube_playlist_item_id);
    const [row] = await db.query(
      `update items set youtube_playlist_item_id = null, updated_at = now() where id = $1 returning *`, [item.id],
    );
    res.json(row);
  }));
  /** Put every open item of a list on its playlist (up to 25 at a time; each search costs YouTube quota). */
  r.post("/google/youtube/sync", h(async (req, res) => {
    const b = z.object({ list: z.enum(["watch", "songs"]) }).parse(req.body);
    const todo = await db.query<Item>(
      `select * from items where list = $1 and deleted_at is null and status in ('active', 'doing') and youtube_playlist_item_id is null
       order by created_at desc limit 25`, [b.list],
    );
    const added: Item[] = [];
    const missed: string[] = [];
    for (const it of todo) {
      try { added.push(await toPlaylist(it)); } catch (e) {
        if (e instanceof GoogleError && e.status === 404) { missed.push(it.title); continue; }
        throw e;
      }
    }
    res.json({ added, missed });
  }));

  youtubeRoutes(r, h, { db, google, googleOrNull: deps.google ?? null, today, now: () => deps.now?.() ?? new Date(), timeZone: deps.timeZone });

  // Gmail drafts: LifeOS writes, Saksham sends from Gmail. There is no send permission.
  r.post("/items/:id/draft", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    if (item.gmail_draft_id) { res.json(item); return; }
    const b = z.object({ to: z.string().email().nullish() }).parse(req.body ?? {});
    const text = deps.mail
      ? await deps.mail.writeDraft({ title: item.title, words: item.original_text, notes: item.notes, person: item.person })
      : { subject: item.title, body: item.original_text ?? item.notes ?? "" };
    const d = await google().createDraft({ to: b.to ?? null, ...text });
    const [row] = await db.query(
      `update items set gmail_draft_id = $2, gmail_draft_link = $3, updated_at = now() where id = $1 returning *`, [item.id, d.id, d.link],
    );
    res.json(row);
  }));
  r.delete("/items/:id/draft", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    if (item.gmail_draft_id) await google().deleteDraft(item.gmail_draft_id);
    const [row] = await db.query(
      `update items set gmail_draft_id = null, gmail_draft_link = null, updated_at = now() where id = $1 returning *`, [item.id],
    );
    res.json(row);
  }));

  // Spends from bank alert emails.
  r.get("/spends", h(async (req, res) => {
    const month = z.string().regex(/^\d{4}-\d{2}$/).default(today().slice(0, 7)).parse(req.query.month);
    const [last] = await db.query<{ updated_at: string }>(`select updated_at from google_resources where key = 'gmail.spends.after'`);
    res.json({
      ...(await monthSpends(db, month, deps.timeZone)), trend: await monthTotals(db, month, deps.timeZone),
      lastSync: last?.updated_at ?? null, categories: SPEND_CATEGORIES,
    });
  }));
  r.post("/spends/sync", h(async (_req, res) => {
    res.json(await syncGmailSpends(db, google(), deps.mail ?? null));
  }));
  r.patch("/spends/:id", h(async (req, res) => {
    const b = z.object({
      amount: z.number().nonnegative().optional(), merchant: z.string().nullable().optional(),
      category: z.enum(SPEND_CATEGORIES).optional(), direction: z.enum(["debit", "credit"]).optional(),
      justThis: z.boolean().optional(),
    }).parse(req.body);
    const s = await editSpend(db, String(req.params.id), b);
    if (!s) { res.status(404).json({ error: "Not found" }); return; }
    res.json(s);
  }));
  r.delete("/spends/:id", h(async (req, res) => {
    const s = await setSpendDeleted(db, String(req.params.id), true);
    if (!s) { res.status(404).json({ error: "Not found" }); return; }
    res.json(s);
  }));
  r.post("/spends/:id/restore", h(async (req, res) => {
    const s = await setSpendDeleted(db, String(req.params.id), false);
    if (!s) { res.status(404).json({ error: "Not found" }); return; }
    res.json(s);
  }));

  app.use("/v1", r);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) { res.status(400).json({ error: "Invalid request", issues: err.issues }); return; }
    if (err instanceof StatusError || err instanceof ModeError) { res.status(409).json({ error: err.message }); return; }
    if (err instanceof GoogleError) { res.status(err.status).json({ error: err.message }); return; }
    if (err instanceof ThreadError) { res.status(404).json({ error: err.message }); return; }
    if (err instanceof Error && err.message === "Item not found") { res.status(404).json({ error: err.message }); return; }
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
  });

  return app;
}

async function listChildren(db: Db, id: string) {
  return db.query(`select * from items where parent_id = $1 and deleted_at is null order by created_at`, [id]);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
