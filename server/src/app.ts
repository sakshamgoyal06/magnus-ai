import { AsyncLocalStorage } from "node:async_hooks";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z, ZodError } from "zod";
import type { Brain } from "./ai/brain.js";
import type { Journaler } from "./ai/journal.js";
import type { Transcriber } from "./ai/transcribe.js";
import type { VoiceTidier } from "./ai/tidy.js";
import type { Embedder } from "./ai/embed.js";
import { asUser, scopedDb, type Db } from "./db/db.js";
import { SyncJobs } from "./domain/spendSync.js";
import {
  AuthError, deleteAccount, exchangeCode, hash, newAuthCode, newInvite, safeAppRedirect, signOut, signOutAll, userForGoogle,
  userFromBearer, type AuthUser, type SignupMode,
} from "./auth/auth.js";
import { checkLimit, globalSpend, LIMITS, LimitError, recordUsage, usageToday, type LimitKind } from "./domain/usage.js";
import type { DraftWriter } from "./ai/gmail.js";
import type { Item } from "./domain/types.js";
import { FEATURES, GoogleError, type Feature, type Google } from "./google/google.js";
import {
  detachEvidence, editSpend, logSpend, mergeSpends, monthSpends, monthTotals, separateSpend, setSpendDeleted, SPEND_CATEGORIES, spendDetail,
  syncGmailSpends, type SpendReader,
} from "./domain/spends.js";
import { checkNewSpends, markAlertSeen, unseenAlerts } from "./domain/moneyAlerts.js";
import { monthInsights } from "./domain/insights.js";
import { claudeSort, sortSpends, unknownSpends, type SpendClassifier } from "./domain/sortUnknowns.js";
import { activity, decideSubscription, highlights, moneySummary, monthLetter, shiftMonth } from "./domain/money.js";
import { processCapture, rateCapture, undoCapture } from "./domain/captures.js";
import { listProfile, PROFILE_TOPICS, saveProfile } from "./domain/profile.js";
import { latestReview, markReviewSeen, runGoalReview, unseenReviews, type Reviewer } from "./domain/goalReview.js";
import { closeGoal, currentSeason, goalGap, listGoals, saveSeason, setFocus, upsertGoal } from "./domain/goals.js";
import { handOut } from "./domain/handOut.js";
import {
  createEntry, uncount, deleteAllJournal, deleteEntry, editEntry, exportJournal, getEntry, getThread, listEntries, listThreads,
  mergeThreads, nextReflection, patterns, reactReflection, renameThread, reopenThread, solveThread, ThreadError,
} from "./domain/journal.js";
import { changeStatus, createItem, getItem, listItems, logProgress, restore, softDelete, updateItem } from "./domain/items.js";
import { addMoment } from "./domain/moments.js";
import { activeMode, endMode, ModeError, MODE_RULES, nextMode, previewMode, startMode } from "./domain/modes.js";
import { StatusError } from "./domain/status.js";
import { addDays, localDate } from "./domain/time.js";
import { buildToday, setHealthScore, TAP_SCORES } from "./domain/today.js";
import {
  Fit, ItemType, ListName, ModeKind, PauseReason, Pillar, Progress, Rating, ResumeTrigger, Status,
} from "./domain/types.js";
import { actOnPick, forgetWhatNow, notePomodoro, runWhatNow, whatNowProfile, type WhatNowWriter } from "./domain/pickNow.js";
import { youtubeRoutes } from "./routes/youtube.js";
import { decideCandidate, journalCandidates, lessonFromEdit } from "./domain/organize.js";
import { learnRoutes } from "./routes/learn.js";
import { learnReady } from "./domain/trips.js";
import { removeAllPeoplePhotos } from "./domain/peoplePhotos.js";
import { organizeRoutes } from "./routes/organize.js";
import { boardRoutes } from "./routes/board.js";
import { rhythmRoutes } from "./routes/rhythm.js";
import { planRoutes } from "./routes/plan.js";
import type { PlanSayer } from "./ai/planSay.js";
import { comebackRoutes } from "./routes/comebacks.js";
import { removeAllPictures } from "./domain/board.js";
import type { PhotoStore } from "./domain/boardPhotos.js";
import type { BoardCoach } from "./ai/board.js";
import { tidyAfterStatus } from "./google/youtube.js";
import type { LinkPreview } from "./domain/linkPreview.js";
import { guessShareList, shareLists } from "./domain/share.js";
import { listLists } from "./domain/lists.js";
import { closeRoutes } from "./routes/close.js";
import { weekBookRoutes } from "./routes/weekBook.js";
import { yearRoutes } from "./routes/newYear.js";
import { pathRoutes } from "./routes/path.js";
import { pathsReady, syncPaths, resultsReady } from "./domain/path.js";
import type { PathCoach } from "./ai/path.js";
import type { YearCoach } from "./ai/newYear.js";
import { itemPhotoRoutes } from "./routes/itemPhotos.js";
import { removeAllItemPhotos, withPhotoLinks } from "./domain/itemPhotos.js";
import { placeRoutes } from "./routes/places.js";
import type { PlaceFinder } from "./domain/places.js";

export interface AppDeps {
  db: Db;
  brain: Brain;
  journaler: Journaler;
  /** Null when the four Google variables aren't set. */
  google?: Google | null;
  /** Haiku: reads alert emails the code can't, and writes Gmail drafts. */
  mail?: (SpendReader & DraftWriter & SpendClassifier) | null;
  transcriber: Transcriber | null;
  /** Haiku tidies voice notes before filing (misheard Hinglish, names, punctuation). Null: filed as heard. */
  tidier?: VoiceTidier | null;
  /** Finds stored things by meaning. Null: by their words only. */
  embedder?: Embedder | null;
  /** The pre-accounts token; it signs in as the owner until Saksham switches to Google sign-in. */
  ownerToken?: string | null;
  /** Google sign-in with this email claims the owner account (all the data from before accounts). */
  ownerEmail?: string | null;
  signup?: SignupMode;
  /** Stop all AI calls once a day's estimated spend crosses this (USD). */
  aiBudgetUsd?: number | null;
  /** Goal check (every reviewEveryDays days): null when not set up. */
  reviewer?: Reviewer | null;
  reviewEveryDays?: number;
  /** The Board's private picture bucket: null when the Supabase storage variables aren't set. */
  photos?: PhotoStore | null;
  /** Haiku: tap options for a new Board card's two questions. */
  boardCoach?: BoardCoach | null;
  /** Haiku: breaks a year goal down in the New Year journey. Null: the app's built-in breakdown. */
  yearCoach?: YearCoach | null;
  /** Breaks a goal into milestones and daily steps. Null: the built-in plan. */
  pathCoach?: PathCoach | null;
  /** Stock pictures for New Year goals. Default: Openverse. */
  stockPictures?: (queries: string[]) => Promise<import("./domain/stockPictures.js").StockPicture[]>;
  /** What now's why line, item tags and weekly summary (Haiku; Sonnet weekly). Null: code-only whys. */
  /** Haiku reads what they say about a day's plan. Null: the plan still works by hand. */
  planSayer?: PlanSayer | null;
  whatNow?: WhatNowWriter | null;
  /** Reads a shared link's title and caption (Share to LifeOS). Null: links are filed from the URL alone. */
  preview?: ((url: string) => Promise<LinkPreview>) | null;
  /** Google Maps search and routes. Null when GOOGLE_MAPS_SERVER_KEY isn't set: pins still work, search doesn't. */
  maps?: PlaceFinder | null;
  /** Fallback time zone; each user has their own. */
  timeZone: string;
  now?: () => Date;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 5 } });
/** How long a checked sign-in is trusted before the session is looked up again. */
const SIGNED_IN_MS = 30_000;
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
  // `root` is the server's own connection: accounts and sessions only. Everything a signed-in
  // request does goes through `db`, which answers as that user (row-level security), one
  // transaction per request.
  const root = deps.db;
  const scope = new AsyncLocalStorage<{ db: Db; user: AuthUser }>();
  const current = () => {
    const s = scope.getStore();
    if (!s) throw new Error("No signed-in user for this query");
    return s;
  };
  const db: Db = {
    query: (text, params) => current().db.query(text, params),
    transaction: (fn) => current().db.transaction(fn),
    close: async () => {},
  };
  const me = () => current().user;
  /** 429 before an AI call when this user (or LifeOS as a whole) is at today's limit. */
  const limit = (kind: LimitKind) => checkLimit(db, kind, deps.aiBudgetUsd ?? null, spentByAll);
  // Everyone's spend moves slowly: a minute-old figure is close enough, and saves three trips per message.
  let spend = { usd: 0, until: 0 };
  const spentByAll = async () => {
    if (spend.until < Date.now()) spend = { usd: await sys((d) => globalSpend(d)), until: Date.now() + 60_000 };
    return spend.usd;
  };
  /**
   * For a signed-in request that must touch accounts or sessions: step out of the user's role for fn, inside
   * the same transaction. Never start other queries while it runs: they'd run without the user's role too.
   */
  const sys = async <T,>(fn: (d: Db) => Promise<T>): Promise<T> => {
    const tx = current().db;
    await tx.query(`select set_config('role', session_user, true)`);
    try { return await fn(tx); } finally { await tx.query(`select set_config('role', 'lifeos_app', true)`); }
  };
  const tz = () => scope.getStore()?.user.timeZone ?? deps.timeZone;
  const now = () => deps.now?.() ?? new Date();
  // One notification per goal check or alert, even when the app asks twice as it opens.
  const freshOnly = handOut();
  const today = () => localDate(now(), tz());
  const googleFor = (d: Db) => deps.google?.withDb(d) ?? null;
  /** Apps from 0.4.0 send x-lifeos-features: organize (own lists, people, new kinds); older ones get the starter lists only. */
  const organizeOn = (req: Request) => /\borganize\b/.test(req.get("x-lifeos-features") ?? "");
  /** Newer apps send x-lifeos-features: journal and show a "Kept in your journal" card; older ones would show a blank card, so they get none. */
  const journalCardOn = (req: Request) => /\bjournal\b/.test(req.get("x-lifeos-features") ?? "");
  /** Newer apps send x-lifeos-features: counts and show what an entry counted, with an Undo; for older ones nothing is counted. */
  const countsOn = (req: Request) => /\bcounts\b/.test(req.get("x-lifeos-features") ?? "");
  /** Newer apps send x-lifeos-features: routines and show routine cards; older ones get the routine's item as a normal card. */
  const routineCardOn = (req: Request) => /\broutines\b/.test(req.get("x-lifeos-features") ?? "");
  /** Newer apps send x-lifeos-features: learn and show the card that asks for a bit more; older ones get no trips or questions. */
  const learnOn = (req: Request) => /\blearn\b/.test(req.get("x-lifeos-features") ?? "");
  /** Newer apps send x-lifeos-features: plan and have the day planner; for older ones "plan my day" stays a talk with Magnus. */
  const plannerOn = (req: Request) => /\bplan\b/.test(req.get("x-lifeos-features") ?? "");
  /** Newer apps send x-lifeos-features: goals and show what a message logged for a goal; for older ones chat logs nothing for goals. */
  const goalsOn = (req: Request) => /\bgoals\b/.test(req.get("x-lifeos-features") ?? "");
  /** Apps with maps send x-lifeos-features: places and show pin and "Is it this one?" cards; older ones get neither. */
  const placesOn = (req: Request) => /\bplaces\b/.test(req.get("x-lifeos-features") ?? "");
  /** Map calls aren't AI: only the per-person daily caps apply, not the AI budget. */
  const mapLimit = (kind: "placeSearches" | "routes") => checkLimit(db, kind, null, async () => 0);
  const capturePlaces = (req: Request) => placesOn(req)
    ? { finder: deps.maps ?? null, allowSearch: () => mapLimit("placeSearches").then(() => true, () => false) }
    : null;
  /** Where the phone was, sent with a chat message: JSON {lat, lng} (multipart sends it as text). */
  const Here = z.preprocess(
    (v) => (typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v),
    z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullish(),
  );
  /** The phone's calendar from today on. A bad one is dropped: it must never stop a message. */
  const CalendarAhead = z.preprocess(
    (v) => (typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v),
    z.object({
      through: date,
      events: z.array(z.object({ title: z.string().max(300), start: z.string().max(40), end: z.string().max(40).nullish(), allDay: z.boolean().nullish() })).max(200),
    }).nullish().catch(null),
  );
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => { res.json({ ok: true }); });

  const page = (res: Response, title: string, line: string, status = 200) => res.status(status).type("html").send(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>LifeOS</title>` +
    `<body style="font-family:system-ui;padding:32px;line-height:1.5"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(line)}</p></body>`,
  );
  const backToApp = (res: Response, to: string, params: Record<string, string>) => {
    const url = `${to}${to.includes("?") ? "&" : "?"}${new URLSearchParams(params)}`;
    res.redirect(302, url);
  };

  // Sign in with Google: the app opens this in a secure in-app browser.
  const signinLimiter = rateLimit(30, 10 * 60_000);
  app.get("/auth/google/start", signinLimiter, (req, res, next) => {
    if (!deps.google) { page(res, "Sign-in isn't set up", "The LifeOS server is missing its Google settings.", 503); return; }
    const appRedirect = safeAppRedirect(req.query.app);
    const invite = typeof req.query.invite === "string" && req.query.invite.trim() ? req.query.invite.trim().slice(0, 40) : null;
    deps.google.signInUrl({ appRedirect, invite }).then((url) => res.redirect(302, url)).catch(next);
  });

  // The app swaps the one-time code from the redirect for a session.
  app.post("/auth/exchange", signinLimiter, (req, res, next) => {
    const b = z.object({ code: z.string().min(10).max(200), device: z.string().max(120).nullish() }).safeParse(req.body);
    if (!b.success) { res.status(400).json({ error: "Invalid request" }); return; }
    exchangeCode(root, b.data.code, b.data.device ?? null).then((r) => res.json(r)).catch(next);
  });

  // Google sends the browser back here, for sign-in and for allowing more features.
  app.get("/google/callback", signinLimiter, (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const g = deps.google;
    if (!g) { page(res, "Google isn't set up", "Add the Google variables on the LifeOS server first."); return; }
    if (!q.state) { page(res, "Not connected", "This link is incomplete. Start again from LifeOS."); return; }
    (async () => {
      const st = await g.takeState(q.state!);
      const to = st.appRedirect ?? (st.purpose === "signin" ? "lifeos://auth" : null);
      const fail = (code: string, message: string) => {
        if (to) backToApp(res, to, { error: code, message });
        else page(res, "Not connected", message);
      };
      if (q.error || !q.code) { fail("cancelled", "Google sign-in was cancelled."); return; }
      try {
        const { tokens, claims } = await g.exchange(q.code);
        if (st.purpose === "signin") {
          const user = await userForGoogle(root, claims, {
            ownerEmail: deps.ownerEmail ?? null, signup: deps.signup ?? "invite", invite: st.invite,
          });
          await asUser(root, user.id, (tx) => g.withDb(tx).storeTokens(tokens, claims.email));
          backToApp(res, to!, { code: await newAuthCode(root, user.id) });
          return;
        }
        if (!st.userId) { fail("bad_state", "Start again from LifeOS Settings."); return; }
        await asUser(root, st.userId, (tx) => g.withDb(tx).storeTokens(tokens, claims.email));
        if (to) backToApp(res, to, { connected: "1" });
        else page(res, "Connected", `LifeOS is connected to ${claims.email ?? "your Google account"}. You can close this and go back to the app.`);
      } catch (e) {
        if (e instanceof AuthError) { fail(e.code, e.message); return; }
        fail("failed", e instanceof Error ? e.message : "Something went wrong.");
      }
    })().catch((e) => page(res, "Not connected", e instanceof Error ? e.message : "Something went wrong."));
  });

  // Every /v1 call needs a session (or, during the switch, the old owner token).
  const apiLimiter = rateLimit(600, 60_000, (req) => req.get("authorization") ?? req.ip ?? "");
  // Who is calling, kept for a short while: the database is a long way from the server (each trip
  // is about 0.1 s), and looking the session up again on every tap was one of those trips.
  // Anything that changes a user or ends a session forgets them at once.
  const signedIn = new Map<string, { user: AuthUser; until: number }>();
  const lookups = new Map<string, Promise<AuthUser | null>>();
  const forgetUser = (id: string) => { for (const [k, v] of signedIn) if (v.user.id === id) signedIn.delete(k); };
  app.use("/v1", apiLimiter, (req, res, next) => {
    const header = req.get("authorization");
    const key = header ? hash(header) : "";
    const known = key ? signedIn.get(key) : undefined;
    if (known && known.until > Date.now()) { res.locals.user = known.user; next(); return; }
    // Opening the app sends many requests at once: they share one look-up.
    let lookup = lookups.get(key);
    if (!lookup) {
      lookup = userFromBearer(root, header, deps.ownerToken ?? null).finally(() => lookups.delete(key));
      lookups.set(key, lookup);
    }
    lookup
      .then((user) => {
        if (!user) { signedIn.delete(key); res.status(401).json({ error: "Not signed in" }); return; }
        if (key) {
          if (signedIn.size > 500) signedIn.clear();
          signedIn.set(key, { user, until: Date.now() + SIGNED_IN_MS });
        }
        res.locals.user = user;
        next();
      })
      .catch(next);
  });

  const r = express.Router();
  // Answers being written right now, by user and clientId (one server instance).
  const syncJobs = new SyncJobs();
  const liveRuns = new Map<string, { stop: AbortController; done: Promise<void> }>();
  // Each request runs as its user in one transaction. The response is held until the
  // transaction commits, so the app never hears "saved" for something that rolled back. A GET saves
  // nothing the person asked for, so its answer goes out at once instead of after the commit's round trip.
  const h = (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => {
      const user = res.locals.user as AuthUser;
      const json = res.json.bind(res), send = res.send.bind(res);
      let flush: (() => void) | null = null;
      res.json = ((b: unknown) => { flush = () => json(b); return res; }) as typeof res.json;
      res.send = ((b: unknown) => { flush = () => send(b); return res; }) as typeof res.send;
      const restore = () => { res.json = json; res.send = send; };
      const committed = () => (res.locals.afterCommit as (() => void) | undefined)?.();
      let answered = false;
      const run = async () => {
        await fn(req, res);
        if (req.method !== "GET" || !flush) return;
        restore();
        answered = true;
        (flush as () => void)();
      };
      asUser(root, user.id, (tx) => scope.run({ db: tx, user }, run))
        .finally(committed)
        .then(() => {
          if (answered) return;
          restore();
          if (flush) (flush as () => void)();
          else if (res.locals.sseFinal) { if (!(res.writableEnded || res.destroyed)) { res.write(res.locals.sseFinal as string); res.end(); } }
          else if (!res.headersSent) res.end();
        })
        .catch((e) => {
          if (answered) { console.error("after answering", req.method, req.path, e); return; }
          restore();
          // A live stream has already sent its headers: say what went wrong as its last event.
          if (res.locals.sse) {
            if (!(res.writableEnded || res.destroyed)) { res.write(sse("error", { error: e instanceof Error ? e.message : String(e) })); res.end(); }
            return;
          }
          next(e);
        });
    };

  // Capture: text, voice (audio file), photo(s), or a share. Multipart so audio and photos can ride along.
  r.post("/captures", upload.fields([{ name: "audio", maxCount: 1 }, { name: "images", maxCount: 4 }]), h(async (req, res) => {
    const body = z.object({
      clientId: z.string().min(8).max(100),
      kind: z.enum(["text", "voice", "photo", "share"]),
      text: z.string().max(20_000).optional(),
      sharedUrl: z.string().max(2000).optional(),
      sharedApp: z.string().max(100).optional(),
      listSlug: z.string().max(60).optional(),
      capturedAt: z.string().optional(),
      here: Here,
      calendarAhead: CalendarAhead,
      bedtime: z.literal("1").optional(),
    }).parse(req.body);
    const [seen] = await db.query(`select 1 from captures where client_id = $1`, [body.clientId]);
    if (!seen) await limit("captures");
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const audio = files.audio?.[0];
    const images = (files.images ?? []).filter((f) => /^image\/(jpeg|png|webp)$/.test(f.mimetype));
    const result = await processCapture(
      { db, brain: deps.brain, transcriber: deps.transcriber, timeZone: tz(), now: deps.now, organize: organizeOn(req), preview: deps.preview ?? null, tidier: deps.tidier ?? null, embedder: deps.embedder ?? null, journaler: deps.journaler, journalCard: journalCardOn(req), counts: countsOn(req), routineCard: routineCardOn(req), places: capturePlaces(req), learn: learnOn(req), planner: plannerOn(req), goals: goalsOn(req), photos: { store: deps.photos ?? null, userId: me().id } },
      {
        ...body, bedtime: !!body.bedtime,
        audio: audio ? { data: audio.buffer, mimeType: audio.mimetype } : null,
        images: images.map((f) => ({ data: f.buffer, mimeType: f.mimetype })),
      },
    );
    res.status(result.status === "failed" ? 503 : 200).json(result);
  }));

  // Share sheet: what the shared link is (title, caption, picture) and the lists to offer, most used
  // first with the best guess at the front. Reading the page is free (no AI); the capture reuses it.
  r.post("/share/preview", h(async (req, res) => {
    const b = z.object({ url: z.string().max(2000).nullish(), text: z.string().max(5000).nullish() }).parse(req.body);
    const url = b.url && /^https?:\/\//.test(b.url) ? b.url : null;
    const preview = url && deps.preview ? await deps.preview(url).catch(() => null) : null;
    const lists = await listLists(db);
    const guess = guessShareList(preview, b.text ?? null, lists);
    const { top, all } = await shareLists(db, guess);
    res.json({ preview, guess, lists: top, all });
  }));

  // The chat's live path: a typed or dictated message, answered as a stream of server-sent events so
  // the words appear as Magnus writes them. Events: text {d} (more words), reset (start the text over),
  // done {CaptureResult} after the save has committed, error {error}. Closing the connection stops Magnus.
  // Same idempotency as /captures: the app may send a clientId again and gets the first answer.
  r.post("/captures/stream", h(async (req, res) => {
    const body = z.object({
      clientId: z.string().min(8).max(100),
      kind: z.enum(["text", "voice"]),
      text: z.string().min(1).max(20_000),
      capturedAt: z.string().optional(),
      calendar: z.array(z.object({
        title: z.string().max(300), start: z.string().max(40), end: z.string().max(40).nullish(), allDay: z.boolean().nullish(),
      })).max(60).nullish(),
      here: Here,
      calendarAhead: CalendarAhead,
    }).parse(req.body);
    const user = res.locals.user as AuthUser;
    const key = `${user.id}:${body.clientId}`;
    // Sent again while the first try is still being answered (the app was put in the background and
    // came back): wait for that answer instead of answering twice. It's saved by then.
    const earlier = liveRuns.get(key);
    if (earlier) await earlier.done;
    const [seen] = await db.query(`select 1 from captures where client_id = $1`, [body.clientId]);
    if (!seen) await limit("captures");

    res.status(200).set({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      connection: "keep-alive",
    });
    res.flushHeaders();
    res.locals.sse = true;
    // Leaving the app closes the connection on Android; Magnus keeps going and saves the answer, so
    // the app's resend gets it. Only the stop button (POST /captures/stream/:clientId/stop) stops him.
    const stop = new AbortController();
    let finished!: () => void;
    const done = new Promise<void>((r) => { finished = r; });
    liveRuns.set(key, { stop, done });
    res.locals.afterCommit = () => { liveRuns.delete(key); finished(); };
    const ping = setInterval(() => { if (!(res.writableEnded || res.destroyed)) res.write(": ping\n\n"); }, 15_000);
    try {
      res.write(sse("start", {}));
      const result = await processCapture(
        { db, brain: deps.brain, transcriber: deps.transcriber, timeZone: tz(), now: deps.now, organize: organizeOn(req), tidier: deps.tidier ?? null, embedder: deps.embedder ?? null, journaler: deps.journaler, journalCard: journalCardOn(req), counts: countsOn(req), routineCard: routineCardOn(req), places: capturePlaces(req), learn: learnOn(req), planner: plannerOn(req), goals: goalsOn(req) },
        { ...body, audio: null, images: [] },
        {
          signal: stop.signal,
          onText: (d) => { if (!(res.writableEnded || res.destroyed)) res.write(sse("text", { d })); },
          onReset: () => { if (!(res.writableEnded || res.destroyed)) res.write(sse("reset", {})); },
        },
      );
      // Sent by the wrapper once the transaction has committed.
      res.locals.sseFinal = sse("done", result);
    } finally {
      clearInterval(ping);
    }
  }));

  // The stop button: stop Magnus mid-answer. Nothing is saved for a stopped answer.
  // No database transaction: it must not wait behind the answer it is stopping.
  r.post("/captures/stream/:clientId/stop", (req, res) => {
    const user = res.locals.user as AuthUser;
    const run = liveRuns.get(`${user.id}:${String(req.params.clientId)}`);
    run?.stop.abort();
    res.json({ ok: true, stopped: !!run });
  });

  // Thumbs up / down on an answer. rating null clears it.
  r.post("/captures/:id/feedback", h(async (req, res) => {
    const b = z.object({ rating: z.enum(["up", "down"]).nullable(), note: z.string().max(2000).nullable().optional() }).parse(req.body);
    const ok = await rateCapture(db, String(req.params.id), b.rating, b.note ?? null);
    res.status(ok ? 200 : 404).json({ ok });
  }));

  r.post("/captures/:id/undo", h(async (req, res) => {
    const ok = await undoCapture(db, String(req.params.id), tz(), deps.now?.());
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
    res.json({ items: await withPhotoLinks(deps.photos ?? null, items), serverTime: new Date().toISOString() });
  }));

  r.post("/items", h(async (req, res) => {
    const b = ItemBody.parse(req.body);
    res.status(201).json(await createItem(db, { ...b, source: "app" }));
  }));

  /** A moment written in the Journal. The phone picks the id, so a resend is the same moment. */
  r.post("/moments", h(async (req, res) => {
    const b = z.object({ id: z.string().uuid(), text: z.string().trim().max(5000), photo: z.boolean().optional(), pillar: Pillar.nullish(), at: z.string().datetime({ offset: true }).nullish() })
      .refine((m) => m.text || m.photo, "A moment needs words or a photo").parse(req.body);
    const item = await addMoment(db, b);
    if (!item) { res.status(404).json({ error: "That moment was deleted" }); return; }
    res.status(201).json(item);
  }));

  r.get("/items/:id", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    const children = await listChildren(db, item.id);
    res.json({ item: (await withPhotoLinks(deps.photos ?? null, [item]))[0], children });
  }));

  r.patch("/items/:id", h(async (req, res) => {
    const b = ItemBody.partial().omit({ type: true }).extend({ type: ItemType.optional() }).parse(req.body);
    const before = await getItem(db, String(req.params.id));
    const item = before && await updateItem(db, before.id, b, before);
    if (!item || !before) { res.status(404).json({ error: "Not found" }); return; }
    // Changing the list or kind in Edit teaches the filing, like Move does.
    res.json(await lessonFromEdit(db, before, item));
  }));

  r.post("/items/:id/status", h(async (req, res) => {
    const item = await changeStatus(db, String(req.params.id), StatusBody.parse(req.body));
    res.json(await tidyAfterStatus(db, googleFor(db), item));
  }));

  r.post("/items/:id/progress", h(async (req, res) => {
    const b = z.object({ add: z.number().optional(), set: z.number().optional(), stage: z.string().optional() }).parse(req.body);
    res.json(await logProgress(db, String(req.params.id), b));
  }));

  r.delete("/items/:id", h(async (req, res) => { await softDelete(db, String(req.params.id)); res.json({ ok: true }); }));
  r.post("/items/:id/restore", h(async (req, res) => { await restore(db, String(req.params.id)); res.json({ ok: true }); }));

  r.get("/today", h(async (_req, res) => { res.json(await buildToday(db, today(), tz(), now())); }));

  r.post("/day/score", h(async (req, res) => {
    const b = z.union([
      z.object({ score: z.number().int().min(0).max(100) }),
      z.object({ tap: z.enum(["good", "okay", "low"]) }),
    ]).parse(req.body);
    const score = "score" in b ? b.score : TAP_SCORES[b.tap];
    res.json(await setHealthScore(db, today(), score, "score" in b ? "health_app" : "tap"));
  }));

  const WhatNowBody = z.object({
    minutesFree: z.number().int().nonnegative().nullable().default(null),
    notNow: z.array(z.string()).default([]),
    signals: z.object({
      place: z.string().max(40).nullish(),
      battery: z.number().min(0).max(1).nullish(),
      moving: z.boolean().nullish(),
      headphones: z.boolean().nullish(),
    }).optional(),
    overrides: z.object({
      energy: z.enum(["low", "medium", "high"]).optional(),
      place: z.string().max(40).optional(),
      minutesFree: z.number().int().nonnegative().optional(),
      alone: z.boolean().optional(),
    }).optional(),
    replaces: z.string().uuid().nullish(),
    flips: z.array(z.object({
      key: z.enum(["place", "free", "energy", "company"]),
      from: z.union([z.string(), z.number()]).nullable(),
      to: z.union([z.string(), z.number()]).nullable(),
    })).max(8).optional(),
  });

  // One pick for right now, with the context filled in from what LifeOS already knows (no questions).
  r.post("/what-now", h(async (req, res) => {
    const b = WhatNowBody.parse(req.body ?? {});
    const out = await runWhatNow(db, b, {
      now: now(), timeZone: tz(), writer: deps.whatNow ?? null,
      aiAllowed: async () => deps.aiBudgetUsd == null || (await sys((d) => globalSpend(d))) < deps.aiBudgetUsd,
    });
    res.json(out);
  }));

  // What they did with a pick: Do it, Not now, Already done, or closed the sheet without a tap.
  r.post("/what-now/:id/act", h(async (req, res) => {
    const b = z.object({ action: z.enum(["do", "not_now", "done", "closed"]) }).parse(req.body);
    res.json({ ok: await actOnPick(db, z.string().uuid().parse(req.params.id), b.action) });
  }));

  // "What LifeOS knows about me": the weekly summary, the counts, and the strongest leanings.
  r.get("/what-now/profile", h(async (_req, res) => { res.json(await whatNowProfile(db)); }));
  r.delete("/what-now/history", h(async (_req, res) => { await forgetWhatNow(db); res.json({ ok: true }); }));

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
       on conflict (user_id, client_id) do update set actual_minutes = excluded.actual_minutes, completed = excluded.completed
       returning *`,
      [b.clientId, b.itemId ?? null, b.pillar ?? null, b.kind, b.startedAt, b.plannedMinutes, b.actualMinutes, b.completed],
    );
    // A Pomodoro on something What now picked tells it whether the size guess was right.
    if (b.itemId && b.kind === "focus") await notePomodoro(db, b.itemId, b.completed);
    res.json(row);
  }));

  r.get("/modes/active", h(async (_req, res) => {
    const [m, n] = await Promise.all([activeMode(db, today()), nextMode(db, today())]);
    res.json({ mode: m ? { ...m, label: MODE_RULES[m.kind].label } : null, next: n ? { ...n, label: MODE_RULES[n.kind].label } : null });
  }));

  // What a mode would pause and what would still come up, so it can be changed before it starts.
  r.get("/modes/preview", h(async (req, res) => {
    const q = z.object({ kind: ModeKind, startsOn: date.optional(), endsOn: date }).parse(req.query);
    const from = q.startsOn && q.startsOn > today() ? q.startsOn : today();
    res.json(await previewMode(db, q.kind, from, q.endsOn, tz()));
  }));

  r.post("/modes", h(async (req, res) => {
    const b = z.object({ kind: ModeKind, startsOn: date.optional(), endsOn: date.optional(), place: z.string().optional(), note: z.string().optional(),
      keep: z.array(z.uuid()).max(500).optional(), hold: z.array(z.uuid()).max(500).optional() }).parse(req.body);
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
    const closed = await closeGoal(db, String(req.params.id), b.status, b.reason);
    await syncPaths(db, { tz: tz(), now: now() }); // its daily step stops with it
    res.json(closed);
  }));

  // Goal check: Magnus's review of goals against what actually happened. The app pulls unseen ones
  // into Chat (and a notification), marks them seen, and can ask for one now.
  r.get("/goal-reviews", h(async (_req, res) => {
    const [unseen, latest] = await Promise.all([unseenReviews(db), latestReview(db)]);
    res.json({ unseen: freshOnly(unseen), latest, everyDays: deps.reviewEveryDays ?? 0 });
  }));
  r.post("/goal-reviews/:id/seen", h(async (req, res) => { res.json({ ok: await markReviewSeen(db, String(req.params.id)) }); }));
  r.post("/goal-reviews/run", h(async (_req, res) => {
    if (!deps.reviewer) { res.status(503).json({ error: "Goal check isn't set up on the server" }); return; }
    await limit("captures");
    const review = await runGoalReview(db, deps.reviewer, { today: today(), timeZone: tz(), windowDays: Math.max(deps.reviewEveryDays ?? 3, 3) });
    if (!review) { res.status(422).json({ error: "Couldn't write a goal check right now. Add a goal first if you have none, or try again later." }); return; }
    res.json({ review });
  }));

  // What Magnus should know: about me + per pillar (now, what matters, anything else). Onboarding and Profile.
  r.get("/profile", h(async (_req, res) => { res.json({ notes: await listProfile(db) }); }));
  r.put("/profile", h(async (req, res) => {
    const text = z.string().max(4000).nullish();
    const b = z.object({
      notes: z.array(z.object({ topic: z.enum(PROFILE_TOPICS), now_text: text, matters: text, know: text })).max(PROFILE_TOPICS.length),
    }).parse(req.body);
    res.json({ notes: await saveProfile(db, b.notes) });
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
      `select id, client_id, kind, text, transcript, shared_url, status, reply, result -> 'cards' as cards,
         result -> 'feedback' ->> 'rating' as feedback, undone_at, captured_at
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
      ok: true, today: today(), timeZone: tz(), ...counts,
      setupDone: !!(await currentSeason(db)), speechToText: !!deps.transcriber,
    });
  }));

  // Week tab and Sunday review: what's coming in the next 7 days and what got done in the last 7.
  r.get("/week", h(async (req, res) => {
    const q = z.object({ start: date.optional() }).parse(req.query);
    const start = q.start ?? today();
    const end = addDays(start, 6);
    const lastWeek = addDays(start, -7);
    const [coming, done, waiting, someday, focus, moved] = await Promise.all([
      db.query(
      `select * from items where deleted_at is null and status in ('active','doing') and not someday and (
         (due_date between $1 and $2) or ((remind_at at time zone $3)::date between $1::date and $2::date)
         or ((event_start at time zone $3)::date between $1::date and $2::date))
       order by coalesce(event_start, remind_at, due_date::timestamptz)`,
      [start, end, tz()],
    ),
      db.query(
      `select * from items where deleted_at is null and status = 'done'
         and (completed_at at time zone $3)::date between $1::date and $2::date order by completed_at desc`,
      [lastWeek, addDays(start, -1), tz()],
    ),
      db.query(
      `select * from items where deleted_at is null and status in ('active','doing','paused')
         and (type = 'waiting_on' or pause_reason = 'waiting_on_someone') order by created_at`,
    ),
      db.query(
      `select * from items where deleted_at is null and status = 'active' and someday order by updated_at desc limit 30`,
    ),
      db.query<{ pillar: string | null; minutes: number; rounds: number }>(
      `select pillar, coalesce(sum(actual_minutes), 0)::float as minutes, count(*) filter (where completed)::int as rounds
       from focus_sessions where kind = 'focus' and (started_at at time zone $3)::date between $1::date and $2::date
       group by pillar`,
      [lastWeek, addDays(start, -1), tz()],
    ),
      db.query(
      `select * from items where deleted_at is null and status = 'active' and moved_count >= 3 order by moved_count desc limit 10`,
    ),
    ]);
    res.json({ start, end, coming, done, waiting, someday, focus, moved });
  }));

  r.post("/day/approve", h(async (req, res) => {
    const b = z.object({ plan: z.unknown().optional() }).parse(req.body ?? {});
    const [row] = await db.query(
      `insert into day_log (day, plan, approved_at) values ($1, $2::jsonb, now())
       on conflict (user_id, day) do update set plan = coalesce(excluded.plan, day_log.plan), approved_at = now(), updated_at = now()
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
       on conflict (user_id, day) do update set shutdown_note = excluded.shutdown_note, updated_at = now() returning *`,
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
    const [seen] = await db.query(`select 1 from journal_entries where client_id = $1`, [b.clientId]);
    if (!seen && b.kind !== "mood") await limit("journal");
    const audio = req.file;
    const view = await createEntry(
      { db, journaler: deps.journaler, transcriber: deps.transcriber, timeZone: tz(), now: deps.now, counts: countsOn(req) },
      { ...b, audio: audio ? { data: audio.buffer, mimeType: audio.mimetype } : null },
    );
    res.status(view.entry.status === "failed" ? 503 : 200).json(view);
  }));

  // Feelings noticed in chat wait here for a keep-or-skip; only "keep" writes a journal entry.
  r.get("/journal/candidates", h(async (_req, res) => {
    res.json({ candidates: await journalCandidates(db) });
  }));

  r.post("/journal/candidates/:captureId/:index", h(async (req, res) => {
    const b = z.object({ keep: z.boolean() }).parse(req.body);
    const captureId = String(req.params.captureId);
    const index = z.coerce.number().int().min(0).max(10).parse(req.params.index);
    const [cap] = await db.query<{ created_at: string }>(`select created_at from captures where id = $1`, [captureId]);
    const text = await decideCandidate(db, captureId, index, b.keep ? "kept" : "skipped");
    if (!text || !cap) { res.json({ entry: null }); return; }
    if (!b.keep) { res.json({ entry: null }); return; }
    const view = await createEntry(
      { db, journaler: deps.journaler, transcriber: deps.transcriber, timeZone: tz(), now: deps.now, counts: countsOn(req) },
      { clientId: `chat-${captureId}-${index}`, kind: "text", text, capturedAt: new Date(cap.created_at).toISOString() },
    );
    res.json({ entry: view.entry });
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
    res.status((await deleteEntry(db, String(req.params.id), { tz: tz(), now: now() })) ? 200 : 404).json({ ok: true });
  }));

  /** Undo under "Counted": one thing, or everything the entry counted. */
  r.post("/journal/entries/:id/uncount", h(async (req, res) => {
    const b = z.object({ countId: z.string().max(80).nullish() }).parse(req.body ?? {});
    const v = await uncount(db, String(req.params.id), b.countId ?? null, { tz: tz(), now: now() });
    if (!v) { res.status(404).json({ error: "Not found" }); return; }
    res.json(v);
  }));

  r.get("/journal/threads", h(async (_req, res) => { res.json({ threads: await listThreads(db, today()) }); }));

  r.get("/journal/threads/:id", h(async (req, res) => {
    const t = await getThread(db, String(req.params.id), today());
    if (!t) { res.status(404).json({ error: "Not found" }); return; }
    res.json(t);
  }));

  r.post("/journal/threads/:id/solve", h(async (req, res) => {
    const b = z.object({ entryId: z.string().uuid().nullish() }).parse(req.body ?? {});
    res.json(await solveThread(db, String(req.params.id), today(), tz(), b.entryId));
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
    const g = googleFor(db);
    if (!g) throw new GoogleError("Google isn't set up on the server yet.", 409);
    return g;
  };
  r.get("/google", h(async (_req, res) => {
    const g = googleFor(db);
    res.json(g ? await g.status() : { configured: false, connected: false, email: null, features: Object.fromEntries(FEATURES.map((f) => [f, false])) });
  }));
  r.post("/google/connect", h(async (req, res) => {
    const b = z.object({ features: z.array(z.enum(FEATURES)).default([...FEATURES]), app: z.string().optional() }).parse(req.body ?? {});
    res.json({ url: await google().authUrl(b.features as Feature[], b.app ? safeAppRedirect(b.app) : "lifeos://google") });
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

  youtubeRoutes(r, h, { db, google, googleFor: () => googleFor(db), today, now, tz });
  organizeRoutes(r, h, { db, today, photos: deps.photos ?? null });
  learnRoutes(r, h, { db, photos: deps.photos ?? null, userId: () => me().id, today, tz });
  comebackRoutes(r, h, { db, today, tz, now });
  rhythmRoutes(r, h, { db, tz, now });
  planRoutes(r, h, { db, tz, now, sayer: deps.planSayer ?? null, limit: () => limit("captures") });
  placeRoutes(r, h, { db, finder: deps.maps ?? null, today, tz, now, limit: mapLimit });
  weekBookRoutes(r, h, { db, photos: deps.photos ?? null, tz, now });
  closeRoutes(r, h, {
    db, today, timeZone: tz, now,
    journal: (req) => ({ db, journaler: deps.journaler, transcriber: deps.transcriber, timeZone: tz(), now: deps.now, counts: countsOn(req) }),
    // At the limit the day still closes, with a review by code.
    allowAi: () => limit("journal").then(() => true, (e) => { if (e instanceof LimitError) return false; throw e; }),
  });
  yearRoutes(r, h, { db, coach: deps.yearCoach ?? null, today, timeZone: tz, now, limit: () => limit("captures"), pictures: deps.stockPictures ?? undefined });
  pathRoutes(r, h, { db, coach: deps.pathCoach ?? null, tz, now, limit: () => limit("captures") });
  itemPhotoRoutes(r, h, { db, photos: deps.photos ?? null, userId: () => me().id });
  boardRoutes(r, h, { db, photos: deps.photos ?? null, coach: deps.boardCoach ?? null, today, userId: () => me().id, limit: () => limit("captures") });

  // Gmail drafts: LifeOS writes, Saksham sends from Gmail. There is no send permission.
  r.post("/items/:id/draft", h(async (req, res) => {
    const item = await getItem(db, String(req.params.id));
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    if (item.gmail_draft_id) { res.json(item); return; }
    const b = z.object({ to: z.string().email().nullish() }).parse(req.body ?? {});
    await limit("drafts");
    const text = deps.mail
      ? await deps.mail.writeDraft({ title: item.title, words: item.original_text, notes: item.notes, person: item.person })
      : { subject: item.title, body: item.original_text ?? item.notes ?? "" };
    if (deps.mail) await recordUsage(db, "draft", "claude-haiku", { input: 0, output: 0 }, today());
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

  // ---------- money: spends from chat, the + button and bank alert emails ----------
  const gmailMode = async (): Promise<"auto" | "tap"> => {
    try { return (await google().resource("gmail.spends.mode")) === "tap" ? "tap" : "auto"; } catch { return "auto"; }
  };
  const lastSync = async () =>
    (await db.query<{ updated_at: string }>(`select updated_at from google_resources where key = 'gmail.spends.after'`))[0]?.updated_at ?? null;
  /** Is Gmail feeding Money? "reconnect" when Google ended the sign-in, "off" when Gmail isn't allowed. */
  const gmailState = async (): Promise<{ state: "ok" | "reconnect" | "off"; readAt: string | null }> => {
    try {
      const st = await google().status();
      return { state: st.needsReconnect ? "reconnect" : st.features.gmail ? "ok" : "off", readAt: st.gmailReadAt ?? null };
    } catch { return { state: "off", readAt: null }; }
  };
  r.get("/spends", h(async (req, res) => {
    const month = z.string().regex(/^\d{4}-\d{2}$/).default(today().slice(0, 7)).parse(req.query.month);
    res.json({
      ...(await monthSpends(db, month, tz())), trend: await monthTotals(db, month, tz()),
      lastSync: await lastSync(), categories: SPEND_CATEGORIES, gmail: await gmailState(),
      insights: await monthInsights(db, month, tz()),
    });
  }));
  r.get("/spends/summary", h(async (_req, res) => {
    res.json({ ...(await moneySummary(db, today(), tz())), lastSync: await lastSync(), gmailMode: await gmailMode(), gmail: await gmailState() });
  }));
  // Sort unknowns: grouped by payee, one answer for many; Claude only on tap.
  r.get("/spends/unknown", h(async (_req, res) => { res.json(await unknownSpends(db)); }));
  r.post("/spends/sort", h(async (req, res) => {
    const b = z.object({
      ids: z.array(z.string().uuid()).min(1).max(500),
      category: z.enum(SPEND_CATEGORIES).optional(), notSpending: z.literal(true).optional(), remove: z.literal(true).optional(),
      essential: z.boolean().nullable().optional(), reason: z.string().max(300).nullable().optional(), always: z.boolean().optional(),
    }).parse(req.body);
    const answer = b.remove ? { remove: true as const } : b.notSpending ? { notSpending: true as const } : b.category ? { category: b.category } : null;
    if (!answer) { res.status(400).json({ error: "Pick a category" }); return; }
    res.json(await db.transaction((tx) => sortSpends(tx, b.ids, { ...answer, essential: b.essential, reason: b.reason, always: b.always })));
  }));
  r.post("/spends/claude-sort", h(async (_req, res) => {
    const user = me();
    const own = scopedDb(root, user.id);
    const g = googleFor(own);
    if (!g || !deps.mail) throw new GoogleError("Claude sorting isn't set up on the server.", 409);
    if (!(await google().status()).features.gmail) throw new GoogleError("Allow gmail for Google in Settings first.", 409);
    res.json(await claudeSort(own, g, deps.mail, { today: today() }));
  }));
  // Alerts the phone shows as notifications: big or unusual spends, Gmail needing a reconnect.
  r.get("/money/alerts", h(async (_req, res) => { res.json({ alerts: freshOnly(await unseenAlerts(db)) }); }));
  r.post("/money/alerts/:id/seen", h(async (req, res) => {
    await markAlertSeen(db, z.string().uuid().parse(req.params.id));
    res.json({ ok: true });
  }));
  r.get("/spends/activity", h(async (req, res) => {
    const q = z.object({
      filter: z.enum(["all", "review", "gmail", "chat"]).default("all"), before: z.string().datetime({ offset: true }).optional(),
      q: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(200).default(60),
    }).parse(req.query);
    res.json({ spends: await activity(db, q), lastSync: await lastSync(), gmailMode: await gmailMode() });
  }));
  r.get("/spends/letter", h(async (req, res) => {
    const month = z.string().regex(/^\d{4}-\d{2}$/).default(shiftMonth(today().slice(0, 7), -1)).parse(req.query.month);
    res.json(await monthLetter(db, month, today(), tz()));
  }));
  r.post("/spends/subscriptions", h(async (req, res) => {
    const b = z.object({ key: z.string().min(1).max(120), decision: z.enum(["keep", "cancel"]).nullable() }).parse(req.body);
    await decideSubscription(db, b.key, b.decision);
    res.json({ ok: true });
  }));
  r.get("/spends/settings", h(async (_req, res) => { res.json({ gmailMode: await gmailMode() }); }));
  r.put("/spends/settings", h(async (req, res) => {
    const b = z.object({ gmailMode: z.enum(["auto", "tap"]) }).parse(req.body);
    await google().setResource("gmail.spends.mode", b.gmailMode);
    res.json({ gmailMode: b.gmailMode });
  }));
  // Privacy: drop every stored email line (amounts, places and dates stay).
  r.post("/spends/forget-email", h(async (_req, res) => {
    await db.query(`update spend_evidence set excerpt = null where source = 'gmail'`);
    await db.query(`update spends set original_text = null where source = 'gmail'`);
    res.json({ ok: true });
  }));
  // Check Gmail runs as a job outside the request, so it keeps going when the phone leaves the app.
  // { background: true } answers at once with the job (the app then polls GET /spends/sync);
  // without it the request waits for the result, as the 0.3.0 app expects.
  r.get("/spends/sync", h(async (_req, res) => {
    res.json({ job: syncJobs.get(me().id), lastSync: await lastSync() });
  }));
  r.post("/spends/sync", h(async (req, res) => {
    const b = z.object({ background: z.boolean().optional() }).parse(req.body ?? {});
    const user = me();
    const own = scopedDb(root, user.id);
    const g = googleFor(own);
    if (!g) throw new GoogleError("Google isn't set up on the server yet.", 409);
    if (!(await google().status()).features.gmail) throw new GoogleError("Allow gmail for Google in Settings first.", 409);
    // Code only: emails the code can't read wait for "Let Claude read these" in Sort unknowns.
    const { job, promise } = syncJobs.start(user.id, async (onProgress) => {
      const r = await syncGmailSpends(own, g, null, { onProgress, userId: user.id });
      await checkNewSpends(own, r.newIds ?? []).catch(() => 0);
      return r;
    });
    if (b.background) { res.status(202).json({ job }); return; }
    const done = await promise;
    if (done.state === "failed") throw new GoogleError(done.error ?? "Couldn't check Gmail", 502);
    res.json(done.result);
  }));
  const spendBody = z.object({
    amount: z.number().positive().max(100_000_000), merchant: z.string().max(120).nullable().optional(),
    reason: z.string().max(300).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
    category: z.enum(SPEND_CATEGORIES).nullable().optional(), spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    paidVia: z.enum(["upi", "card", "netbanking", "cash", "wallet"]).nullable().optional(),
    myShare: z.number().nonnegative().nullable().optional(), splitWith: z.string().max(200).nullable().optional(),
    essential: z.boolean().nullable().optional(), direction: z.enum(["debit", "credit"]).optional(),
  });
  r.post("/spends", h(async (req, res) => {
    const b = spendBody.parse(req.body);
    res.json(await db.transaction((tx) => logSpend(tx, { ...b, source: "app" }, { today: today(), timeZone: tz(), now: now() })));
  }));
  r.get("/spends/evidence/:id/email", h(async (req, res) => {
    const [e] = await db.query<{ gmail_id: string | null; amount: number; merchant_raw: string | null; account: string | null }>(
      `select gmail_id, amount::float8 as amount, merchant_raw, account from spend_evidence where id = $1`, [String(req.params.id)],
    );
    if (!e?.gmail_id) { res.status(404).json({ error: "No email for this one" }); return; }
    // Fetched live to show, never stored.
    const mail = await google().readMail(e.gmail_id);
    res.setHeader("cache-control", "no-store");
    res.json({
      id: mail.id, from: mail.from, subject: mail.subject, at: mail.at, text: mail.text.slice(0, 6000),
      highlights: highlights(mail, e), gmailLink: `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(mail.id)}`,
    });
  }));
  r.post("/spends/evidence/:id/detach", h(async (req, res) => {
    const s = await detachEvidence(db, String(req.params.id));
    if (!s) { res.status(404).json({ error: "Not found" }); return; }
    res.json(s);
  }));
  r.get("/spends/:id", h(async (req, res) => {
    const d = await spendDetail(db, String(req.params.id));
    if (!d) { res.status(404).json({ error: "Not found" }); return; }
    res.json(d);
  }));
  r.patch("/spends/:id", h(async (req, res) => {
    const b = z.object({
      amount: z.number().nonnegative().optional(), merchant: z.string().nullable().optional(),
      category: z.enum(SPEND_CATEGORIES).optional(), direction: z.enum(["debit", "credit"]).optional(),
      reason: z.string().max(300).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
      essential: z.boolean().nullable().optional(), my_share: z.number().nonnegative().nullable().optional(),
      split_with: z.string().max(200).nullable().optional(), paid_via: z.enum(["upi", "card", "netbanking", "cash", "wallet"]).nullable().optional(),
      spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), reviewed: z.boolean().optional(), settled: z.boolean().optional(),
      justThis: z.boolean().optional(), saidOther: z.boolean().optional(),
      restoreRule: z.object({
        hadRule: z.boolean(), prev: z.enum(SPEND_CATEGORIES).nullable(), to: z.enum(SPEND_CATEGORIES),
        moved: z.array(z.object({ id: z.string().uuid(), category: z.enum(SPEND_CATEGORIES) })).max(2000),
      }).optional(),
    }).parse(req.body);
    const s = await editSpend(db, String(req.params.id), b, tz());
    if (!s) { res.status(404).json({ error: "Not found" }); return; }
    res.json(s);
  }));
  r.post("/spends/:id/merge", h(async (req, res) => {
    const b = z.object({ into: z.string().uuid() }).parse(req.body);
    const s = await mergeSpends(db, String(req.params.id), b.into);
    if (!s) { res.status(404).json({ error: "Not found" }); return; }
    res.json(s);
  }));
  r.post("/spends/:id/separate", h(async (req, res) => {
    const s = await separateSpend(db, String(req.params.id));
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

  // ---------- account ----------
  const meJson = async () => {
    const u = me();
    const [row] = await db.query<{ name: string | null; time_zone: string; onboarded: boolean }>(
      `select name, time_zone, onboarded from users where id = lifeos_uid()`,
    );
    return { ...u, name: row?.name ?? u.name, timeZone: row?.time_zone ?? u.timeZone, onboarded: row?.onboarded ?? u.onboarded, isOwner: undefined };
  };
  r.get("/me", h(async (_req, res) => {
    const [today, user] = await Promise.all([usageToday(db), meJson()]);
    res.json({
      user,
      usage: { today: { captures: today.captures, journal: today.journal, aiReads: today.aiReads, drafts: today.drafts }, limits: LIMITS },
    });
  }));
  r.patch("/me", h(async (req, res) => {
    const b = z.object({
      name: z.string().trim().min(1).max(80).optional(),
      timeZone: z.string().refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }, "Unknown time zone").optional(),
      onboarded: z.boolean().optional(),
    }).parse(req.body);
    await db.query(
      `update users set name = coalesce($1, name), time_zone = coalesce($2, time_zone), onboarded = coalesce($3, onboarded) where id = lifeos_uid()`,
      [b.name ?? null, b.timeZone ?? null, b.onboarded ?? null],
    );
    forgetUser(me().id);
    res.json({ user: await meJson() });
  }));
  r.post("/auth/signout", h(async (req, res) => { forgetUser(me().id); await sys((d) => signOut(d, req.get("authorization"))); res.json({ ok: true }); }));
  r.post("/auth/signout-all", h(async (_req, res) => { forgetUser(me().id); await sys((d) => signOutAll(d, me().id)); res.json({ ok: true }); }));
  r.get("/me/export", h(async (_req, res) => {
    const tables = [
      "captures", "items", "goals", "seasons", "modes", "day_log", "focus_sessions", "interests",
      "journal_entries", "journal_threads", "journal_mentions", "journal_reflections", "spends", "spend_evidence", "spend_rules", "ai_usage",
      "profile_notes", "lists", "people", "item_people", "routing_lessons", "whatnow_log", "whatnow_profile", "routines", "routine_log",
    ];
    const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), user: await meJson() };
    if (await pathsReady(db)) tables.push("goal_paths", "path_log");
    if (await resultsReady(db)) tables.push("goal_log");
    if (await learnReady(db)) tables.push("trips");
    for (const t of tables) out[t] = await db.query(`select * from ${t} order by 1`);
    res.setHeader("content-disposition", `attachment; filename="lifeos-export-${today()}.json"`);
    res.json(out);
  }));
  r.post("/me/delete", h(async (req, res) => {
    z.object({ confirm: z.literal("delete my account") }).parse(req.body);
    const u = me();
    if (u.isOwner) throw new AuthError("disabled", "The owner account can't be deleted from the app.", 409);
    await googleFor(db)?.disconnect().catch(() => {});
    await removeAllPictures(db, deps.photos ?? null).catch((e) => console.error("board pictures not removed", e));
    await removeAllItemPhotos(db, deps.photos ?? null).catch((e) => console.error("item photos not removed", e));
    await removeAllPeoplePhotos(db, deps.photos ?? null).catch((e) => console.error("people photos not removed", e));
    forgetUser(u.id);
    await sys((d) => deleteAccount(d, u.id));
    res.json({ ok: true });
  }));

  // ---------- admin ----------
  const admin = () => { if (me().role !== "admin") throw new AuthError("disabled", "Admins only.", 403); };
  r.get("/admin/users", h(async (_req, res) => {
    admin();
    const users = await sys((d) => d.query(
      `select u.id, u.email, u.name, u.role, u.status, u.created_at as "createdAt", u.last_seen_at as "lastSeenAt",
         coalesce((select sum(cost_usd)::float8 from ai_usage a where a.user_id = u.id and a.created_at > now() - interval '24 hours'), 0) as "costToday",
         (select count(*)::int from captures c where c.user_id = u.id and c.created_at > now() - interval '24 hours') as "capturesToday"
       from users u order by u.created_at`,
    ));
    res.json({ users });
  }));
  r.post("/admin/invites", h(async (req, res) => {
    admin();
    const b = z.object({ uses: z.number().int().min(1).max(100).default(1), note: z.string().max(200).nullish() }).parse(req.body ?? {});
    res.json({ code: await sys((d) => newInvite(d, me().id, b.uses, b.note ?? null)) });
  }));
  for (const [path, status] of [["disable", "disabled"], ["enable", "active"]] as const) {
    r.post(`/admin/users/:id/${path}`, h(async (req, res) => {
      admin();
      const id = z.string().uuid().parse(req.params.id);
      if (id === me().id) throw new AuthError("disabled", "You can't turn off your own account.", 409);
      await sys(async (d) => {
        forgetUser(id);
        await d.query(`update users set status = $2 where id = $1`, [id, status]);
        if (status === "disabled") await signOutAll(d, id);
      });
      res.json({ ok: true });
    }));
  }

  app.use("/v1", r);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) { res.status(400).json({ error: "Invalid request", issues: err.issues }); return; }
    if (err instanceof StatusError || err instanceof ModeError) { res.status(409).json({ error: err.message }); return; }
    if (err instanceof LimitError) { res.status(429).json({ error: err.message, limit: err.limit }); return; }
    if (err instanceof AuthError) { res.status(err.status).json({ error: err.message, code: err.code }); return; }
    if (err instanceof GoogleError) { res.status(err.status).json({ error: err.message }); return; }
    if (err instanceof ThreadError) { res.status(404).json({ error: err.message }); return; }
    if (err instanceof Error && /^(Item|Goal) not found$/.test(err.message)) { res.status(404).json({ error: err.message }); return; }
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

/** A small in-memory rate limit (one server instance). Keyed by IP unless a key function is given. */
function rateLimit(max: number, windowMs: number, key: (req: Request) => string = (req) => req.ip ?? "") {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const k = key(req);
    const t = Date.now();
    const h = hits.get(k);
    if (!h || h.reset < t) {
      hits.set(k, { n: 1, reset: t + windowMs });
      if (hits.size > 10_000) for (const [kk, v] of hits) if (v.reset < t) hits.delete(kk);
      next();
      return;
    }
    if (++h.n > max) { res.status(429).json({ error: "Too many requests. Wait a minute and try again.", limit: "rate" }); return; }
    next();
  };
}

/** One server-sent event. */
function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
