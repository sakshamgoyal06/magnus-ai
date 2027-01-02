import { claimsSave, NOTHING_SAVED, someMissing, withoutClaims } from "../ai/receipts.js";
import { didThings } from "../ai/report.js";
import { confirmation } from "./confirm.js";
import { recordUsage } from "./usage.js";
import { bringUpWith, describeRepeat, localTime, setRepeat, zonedInstant } from "./comebacks.js";
import { daysOf, guessMinutes, type Part } from "./rhythm.js";
import { finishResult, logGoal, removeLog } from "./goalResults.js";
import { PathError, pathView, resultsReady, syncPaths, tickPath, type PathView } from "./path.js";
import { createRoutine, describeRhythm, freeRepeatTime, freeTimeOn, listRoutines, matchRoutine, overNote, removeRoutine, restoreRoutine, rhythm, stopRoutine, updateRoutine, type Routine } from "./routines.js";
import type { Brain, BrainAction, BrainInput, BrainOutput, BrainStream, LogGoal, SaveItem, SetRoutine } from "../ai/brain.js";
import type { Transcriber } from "../ai/transcribe.js";
import { shouldTidy, type VoiceTidier } from "../ai/tidy.js";
import type { Db } from "../db/db.js";
import { asksForPlan, planCard, planView, type PlanCard } from "./planner.js";
import { countAsks, isTaskDump, talksRoutine, wantsCoaching } from "../ai/router.js";
import { changeStatus, createItem, findDuplicate, getItem, logProgress, softDelete, updateItem } from "./items.js";
import { activeMode, describeMode, endMode, MODE_RULES, ModeError, nextMode, restoreMode, startMode, type Mode } from "./modes.js";
import { resumeForPerson } from "./resume.js";
import { createEntry, deleteEntry, todayMood } from "./journal.js";
import type { Counted } from "./counting.js";
import type { Journaler } from "../ai/journal.js";
import { chatContext } from "./chatContext.js";
import type { Embedder } from "../ai/embed.js";
import { closest, describeNear, passages } from "./meaning.js";
import { titleIndex } from "./search.js";
import { askEverything, describeRecall, looksLikeQuestion, type AskResult } from "./ask.js";
import { moneyContext } from "./money.js";
import { editSpend, getSpend, logSpend, restoreSpend, setSpendDeleted, type Spend } from "./spends.js";
import { addDays, describeNow, localDate } from "./time.js";
import { LIST_PILLAR, LISTS, type Item, type ListName, type Pillar } from "./types.js";
import { applyPeople, GUESS_BELOW, moveItem, organizeContext, placeOnList, rememberPerson, restorePlacement, SORT_BELOW, type PeopleChange } from "./organize.js";
import { archiveList, findList, STARTERS } from "./lists.js";
import { describePreview, type LinkPreview } from "./linkPreview.js";
import { checkReasons, closestOpen, ensureWhen, type CheckReason } from "./filing.js";
import { attachPhotos, detachPhotos, itemPhotosReady, storeItemPhotos, withPhotoLinks } from "./itemPhotos.js";
import type { PhotoStore } from "./boardPhotos.js";
import { matchPeople, peopleFor, tagPerson, untagPerson, type ItemPerson, type Person, type PersonRole } from "./people.js";
import { likesAsk, personToAsk, removeLike, type LearnCard } from "./learn.js";
import { deleteTrip, describeTrips, hangOnTrip, learnReady, liveTrips, noteTrip, restoreTrip, tripIn, tripViews, type Trip } from "./trips.js";
import { describeAhead, type CalendarAhead } from "./phoneCalendar.js";
import { deletePlace, describePlaces, listPlaces, restorePlace, savePlace, type LatLng, type Place, type PlaceFinder, type PlaceHit } from "./places.js";

export interface CaptureInput {
  clientId: string;
  kind: "text" | "voice" | "photo" | "share";
  text?: string | null;
  audio?: { data: Buffer; mimeType: string } | null;
  images?: { data: Buffer; mimeType: string }[];
  sharedUrl?: string | null;
  sharedApp?: string | null;
  /** Share sheet: the list they tapped. The shared thing is filed there whatever Magnus guessed. */
  listSlug?: string | null;
  capturedAt?: string | null;
  /** Today's events from the phone's calendar, sent by the chat so a task-dump plan can fit around them. */
  calendar?: { title: string; start: string; end?: string | null; allDay?: boolean | null }[] | null;
  /** The phone's calendar from today on, so "am I free on Thursday?" gets a real answer. Never stored. */
  calendarAhead?: CalendarAhead | null;
  /**
   * Where the phone was when this was sent (its last known position, never a fresh fix). Used only to pin a
   * spot ("this is where I parked") and to search near them; it is never stored otherwise.
   */
  here?: LatLng | null;
  /** The brain dump from closing the day: all of it is saved at once, with no questions back. */
  bedtime?: boolean;
}

/** A person linked or unlinked by a capture, as the card shows it. */
export interface CardPerson { name: string; role: PersonRole; added: boolean }

/** One action card in the app. Edit opens the item; Undo reverses the whole capture. */
export type Card =
  | {
      kind: "saved"; item: Item; people?: ItemPerson[]; newList?: { slug: string; name: string } | null;
      /** Why this filing is worth a look (rule-based): close call, new person or list, date picked for you. */
      check?: CheckReason[];
      /** They didn't say when; Magnus picked the date shown. */
      whenGuessed?: boolean;
      /** Comebacks: how it repeats ("every day at 08:00"), and who to bring it up with. */
      repeat?: string | null;
      bringUp?: string | null;
    }
  | { kind: "duplicate"; item: Item; existing: Item; people?: CardPerson[] }
  | { kind: "moved"; item: Item; from: { list: string | null; type: string }; newList?: { slug: string; name: string } | null }
  | { kind: "people"; item: Item; changes: CardPerson[] }
  | { kind: "person"; person: Person; created: boolean }
  | { kind: "updated"; item: Item; action: string }
  /** ended: it is over (or a planned one was cancelled) and what it paused is back. */
  | { kind: "mode"; mode: { id: string; kind: string; starts_on?: string; ends_on: string; label: string }; pausedCount: number; ended?: boolean }
  | { kind: "moment_fallback"; item: Item }
  /** A write-up of their day, kept straight in the journal. */
  | { kind: "journal"; text: string; entryId?: string; counted?: Counted[] }
  | {
      kind: "spend"; spend: Spend; outcome: "added" | "merged" | "possible_duplicate" | "edited" | "deleted";
      /** merged: what the bank said vs what they said, and which bank */
      bankAmount?: number; saidAmount?: number; sender?: string | null;
      /** possible_duplicate: the earlier spend it may be the same as */
      duplicateOf?: Spend | null;
    }
  /** Something they do on some days, or time that's taken, made or changed. Newer apps only. */
  | { kind: "routine"; routine: Routine; action: "created" | "updated" | "stopped" }
  /** A spot pinned where the phone was ("this is where I parked"). moved: an earlier pin of that name moved here. */
  | { kind: "place"; place: Place; created: boolean; item?: Item }
  /** "Pin this" without a position from the phone: the card asks them to tap Pin where I am. */
  | { kind: "place_pin"; name: string; note: string | null; itemId: string | null }
  /** What else the message told Magnus (a trip, someone new) and the few things he'd like to know. Newer apps only. */
  | LearnCard
  /** "Plan my day": the day on the clock, opened in the planner. Newer apps only. */
  | PlanCard
  /** What a message logged for a locked goal, and where that leaves it. Newer apps only. */
  | GoalCard
  /** Map matches to pick from ("Is it this one?"). Nothing is saved until they tap one. */
  | { kind: "place_choices"; query: string; near: string | null; choices: PlaceHit[]; itemId: string | null; itemTitle: string | null; error?: string | null };

export interface GoalCard {
  kind: "goal"; goalId: string; title: string; pillar: Pillar; logId: string | null;
  /** The finished or half-finished thing it went into: opens from the card. */
  piece: { id: string; title: string } | null;
  finished: boolean; note: string | null; /** "2 rounds", "20 pages" */ amount: string | null; ticked: boolean;
  milestone: string | null; /** "1 of 3 poems" */ line: string | null; /** Milestones this message reached. */ reached: string[];
}

interface UndoStep {
  op: "delete" | "restore_state" | "end_mode" | "mode_restore" | "spend_delete" | "spend_restore" | "spend_undelete"
    | "list_archive" | "person_delete" | "person_restore" | "untag" | "retag" | "placement" | "journal_delete"
    | "place_delete" | "place_restore" | "routine_delete" | "routine_restore" | "photos_detach"
    | "trip_delete" | "trip_restore" | "goal_log";
  /** journal_delete: the entry's client id. */
  id: string;
  /** mode_restore: the last day it had. */
  endsOn?: string;
  state?: Partial<Item>;
  spend?: Spend;
  evidenceId?: string | null;
  personId?: string;
  role?: PersonRole;
  person?: Person;
  /** routine_restore: the routine as it was. */
  routine?: Routine;
  /** photos_detach: the photos this capture added to a moment that was already there. */
  paths?: string[];
  /** goal_log: the goal it was for, and whether it ticked the day's step. id is the log's ("" when there was only a tick). */
  goalId?: string;
  ticked?: boolean;
  day?: string | null;
  /** trip_restore: the trip as it was. */
  trip?: Trip;
  /** place_restore: the pin as it was before it moved. */
  place?: Place;
}

export interface CaptureResult {
  captureId: string;
  status: "processed" | "failed";
  transcript: string | null;
  reply: string | null;
  cards: Card[];
  error?: string;
  /** A voice note Haiku tidied: the words as filed (the recognizer's own words are kept in result.heard). */
  tidied?: string;
}

export interface CaptureDeps {
  db: Db;
  brain: Brain;
  transcriber: Transcriber | null;
  timeZone: string;
  now?: () => Date;
  /**
   * The app knows your own lists, people and the new kinds (it sends x-lifeos-features: organize).
   * Older apps get the starter lists only, so nothing they can't show is ever made for them.
   */
  organize?: boolean;
  /** Reads a shared link's title and caption. Left out in tests that don't need it. */
  preview?: ((url: string) => Promise<LinkPreview>) | null;
  /** Finds stored things by meaning (meaning.ts). Null: by their words only. */
  embedder?: Embedder | null;
  /** Haiku tidies voice notes (misheard Hinglish, names, punctuation) before filing. Null: filed as heard. */
  tidier?: VoiceTidier | null;
  /** Haiku structures a day write-up said in chat into a journal entry. Null: the entry is kept unstructured. */
  journaler?: Journaler | null;
  /** The app shows a "Kept in your journal" card (it sends x-lifeos-features: journal). Older apps get the entry only. */
  journalCard?: boolean;
  /** The app shows what an entry counted, with an Undo (it sends x-lifeos-features: counts). */
  counts?: boolean;
  /** The app shows routine cards (it sends x-lifeos-features: routines). Older apps get the routine's item as a normal card. */
  routineCard?: boolean;
  /**
   * The app shows place cards (it sends x-lifeos-features: places): Magnus can pin spots and look places up.
   * finder is the map service; null when GOOGLE_MAPS_SERVER_KEY isn't set (pins still work, search doesn't).
   * allowSearch says whether this user is under today's search limit.
   */
  places?: { finder: PlaceFinder | null; allowSearch?: () => Promise<boolean> } | null;
  /** The app shows the "tell me more" card (it sends x-lifeos-features: learn). Older apps get neither trips nor questions. */
  learn?: boolean;
  /** The app has the day planner (it sends x-lifeos-features: plan): "plan my day" answers with the plan. */
  planner?: boolean;
  /** The app shows goal cards (it sends x-lifeos-features: goals). For older ones chat logs nothing for goals. */
  goals?: boolean;
  /** Where photos sent with a moment are kept. Null: photos are only read, not kept. */
  photos?: { store: PhotoStore | null; userId: string } | null;
}

/**
 * The capture pipeline. Idempotent on clientId: the app's offline queue may send the same
 * capture again, and the second call returns the first call's cards without saving twice.
 * A capture that Claude can't place is still saved, as a moment with the original words.
 */
export async function processCapture(deps: CaptureDeps, given: CaptureInput, stream?: BrainStream | null): Promise<CaptureResult> {
  let input = given;
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const today = localDate(now, deps.timeZone);

  const [existing] = await db.query<{ id: string; status: string; transcript: string | null; reply: string | null; result: { cards: Card[] } | null }>(
    `select id, status, transcript, reply, result from captures where client_id = $1`,
    [input.clientId],
  );
  if (existing?.status === "processed") {
    return {
      captureId: existing.id, status: "processed", transcript: existing.transcript,
      reply: existing.reply, cards: existing.result?.cards ?? [],
    };
  }

  // Ready by the time everything else is read.
  deps.embedder?.warm();

  // A voice note: Haiku fixes what the phone misheard before anything reads it. Any failure files it as heard.
  let heard: string | null = null;
  if (input.kind === "voice" && deps.tidier && shouldTidy(input.text)) {
    try {
      const out = await deps.tidier.tidy({ text: input.text, terms: await voiceTerms(db) });
      await recordUsage(db, "voice_tidy", out.model, out.usage, today);
      if (out.text.trim() && out.text.trim() !== input.text.trim()) { heard = input.text; input = { ...input, text: out.text.trim() }; }
    } catch { /* keep the words as heard */ }
  }

  const [capture] = existing
    ? await db.query<{ id: string }>(`update captures set attempts = attempts + 1, text = coalesce($2, text) where id = $1 returning id`, [existing.id, input.text ?? null])
    : await db.query<{ id: string }>(
        `insert into captures (client_id, kind, text, shared_url, shared_app, captured_at, attempts)
         values ($1,$2,$3,$4,$5,coalesce($6::timestamptz, now()),1) returning id`,
        [input.clientId, input.kind, input.text ?? null, input.sharedUrl ?? null, input.sharedApp ?? null, input.capturedAt ?? null],
      );

  let transcript: string | null = null;
  try {
    if (input.audio) {
      if (!deps.transcriber) throw new Error("Speech to text is not set up");
      const t = await deps.transcriber.transcribe(input.audio.data, input.audio.mimeType);
      transcript = t.text;
      await db.query(`update captures set transcript = $2, language = $3 where id = $1`, [capture.id, t.text, t.language]);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.query(`update captures set status = 'failed', error = $2 where id = $1`, [capture.id, message]);
    return { captureId: capture.id, status: "failed", transcript: null, reply: null, cards: [], error: message };
  }

  const words = [input.text, transcript].filter(Boolean).join("\n") || null;

  // The same words sent again a few minutes later (a send that looked stuck, then sent again) file
  // nothing new: the earlier capture's things come back as "already saved". Photos and links always go through.
  const again = !input.images?.length && !input.sharedUrl ? await recentSame(db, capture.id, words) : null;
  if (again) {
    const cards: Card[] = [];
    for (const id of again.itemIds) {
      const item = await getItem(db, id);
      if (item && !item.deleted_at) cards.push({ kind: "duplicate", item, existing: item });
    }
    if (cards.length) {
      const reply = cards.length === 1
        ? "Already saved that a moment ago, so I didn't add it again."
        : `Already saved those ${cards.length} a moment ago, so I didn't add them again.`;
      await db.query(
        `update captures set status = 'processed', reply = $2, result = $3::jsonb, error = null where id = $1`,
        [capture.id, reply, JSON.stringify({ cards, undo: [], model: "code", usage: null, repeatOf: again.id, ...(heard ? { heard } : {}) })],
      );
      return { captureId: capture.id, status: "processed", transcript, reply, cards };
    }
  }

  // "Plan my day" and nothing else: the plan is the answer, worked out in code.
  const planFor = deps.planner && !input.images?.length && !input.sharedUrl && !input.bedtime ? asksForPlan(words) : null;
  if (planFor) {
    const calendar = planFor === "today" && input.calendar?.length ? input.calendar : input.calendarAhead?.events ?? input.calendar ?? [];
    const view = await planView(db, planFor === "today" ? today : addDays(today, 1), { tz: deps.timeZone, now }, calendar);
    const cards: Card[] = [planCard(view)];
    const planReply = [`${view.headline}.`, view.line, view.locked ? null : "Open it to change anything, then lock it in."].filter(Boolean).join(" ");
    await db.query(
      `update captures set status = 'processed', reply = $2, result = $3::jsonb, error = null where id = $1`,
      [capture.id, planReply, JSON.stringify({ cards, undo: [], model: "code", usage: null, ...(heard ? { heard } : {}) })],
    );
    return { captureId: capture.id, status: "processed", transcript, reply: planReply, cards };
  }

  // Everything Magnus reads before answering, fetched together: these reads are independent, and on
  // the server they share the request's connection and are pipelined, so they cost about one round
  // trip to the database instead of one each.
  // A shared link: read what it is (title, caption) so Magnus files the thing, not the URL.
  const previewAndOrganize = (async () => {
    const preview = input.sharedUrl && deps.preview ? await deps.preview(input.sharedUrl).catch(() => null) : null;
    const organizeWords = [words, preview?.title, preview?.caption].filter(Boolean).join("\n") || null;
    const organize = deps.organize ? await organizeContext(db, organizeWords, { canCreateLists: true }) : null;
    return { preview, organize };
  })();
  const clock = { tz: deps.timeZone, now };
  // "Gym in the morning, read in the evening": how their days go, not today's list.
  const steady = !input.sharedUrl && talksRoutine(words);
  const [mode, planned, openItems, seeds, chosen, { preview, organize }, recallRows, mood, context, money, coaching, started, plateLoad, savedPlaces, week, learn, index, texts] = await Promise.all([
    activeMode(db, today),
    nextMode(db, today),
    // Match before make: only the open items closest to these words, not every open item.
    closestOpen(db, words, today, deps.timeZone),
    db.query<{ title: string }>(
      `select title from items where list = 'poetry' and parent_id is null and deleted_at is null order by updated_at desc limit 40`,
    ),
    input.listSlug ? findList(db, input.listSlug) : Promise.resolve(null),
    previewAndOrganize,
    // Ask: a question gets everything else that matches too (people, journal, money, earlier chat).
    looksLikeQuestion(words) ? askEverything(db, words!, { limit: 6 }).catch(() => null) : Promise.resolve(undefined),
    todayMood(db, today),
    chatContext(db, { today, timeZone: deps.timeZone, excludeCaptureId: capture.id }),
    moneyContext(db, today, deps.timeZone).catch(() => null),
    coachOpen(db, capture.id),
    coachStarts(db),
    openLoad(db, today, deps.timeZone, true),
    deps.places ? listPlaces(db, { limit: 60 }).catch(() => [] as Place[]) : Promise.resolve([] as Place[]),
    describeRhythm(db, clock, steady || wantsCoaching(words) || isTaskDump({ text: words, sharedUrl: input.sharedUrl ?? null }) ? { today: input.calendar ?? [] } : {}),
    deps.learn && deps.organize ? learnReady(db).then(async (ok) => (ok ? { trips: await tripViews(db, await liveTrips(db, today)) } : null)) : Promise.resolve(null),
    titleIndex(db, capture.id).catch(() => ({ things: [], chat: [] })),
    deps.embedder && words ? passages(db, capture.id).catch(() => []) : Promise.resolve([]),
  ]);
  // Word search found what shares words with this; now what means the same. Their own words decide the order: words first.
  const near = deps.embedder && words ? await closest(deps.embedder, words, texts) : [];
  if (organize) {
    const have = new Set(organize.related.map((r) => r.id));
    for (const n of near) {
      const thing = n.passage.kind === "item" && !have.has(n.passage.id) ? index.things.find((t) => t.id === n.passage.id) : null;
      if (thing) organize.related.push({ ...thing, text: n.passage.text === thing.title ? null : n.passage.text, people: [] });
    }
  }
  const recall = recallRows === undefined ? null : describeRecall(recallRows ?? EMPTY_ASK, { includeItems: !organize });

  // Coaching a task dump: the dump itself asks everything first; the next messages finish the plan.
  // 4+ things (or "talk me through my day") start a coaching; 2-3 things get a quick version that saves at once.
  const asks = input.sharedUrl ? 0 : countAsks(words ?? "");
  // An open coaching comes first: answers often hold several things too and must not restart it.
  const coach = input.bedtime ? "bed" as const
    : coaching ? "continue" as const
    : steady && !wantsCoaching(words) ? null
    : isTaskDump({ text: words, sharedUrl: input.sharedUrl ?? null }) || wantsCoaching(words) ? "start" as const
    : asks >= 2 ? "quick" as const : null;
  // "Take a breath" for their first couple of dumps, or a really long one; after that, straight in.
  const calm = coach === "start" ? asks >= CALM_ASKS || started < CALM_FIRST : null;
  const load = { ...plateLoad, nudge: plateLoad.nudge && (coach === "quick" || coach === null) };

  let actions: BrainAction[] = [];
  let reply: string | null = null;
  let modelInfo: { model: string | null; usage: unknown } = { model: null, usage: null };
  let check: BrainOutput["check"] | null = null;
  /** What Magnus counted in the message, when he reported it. */
  let asked: number | null = null;
  let missing: { asked: number; did: number } | null = null;
  try {
    const out = await deps.brain.process({
      text: words,
      images: (input.images ?? []).map((i) => ({ mediaType: i.mimeType as "image/jpeg", base64: i.data.toString("base64") })),
      sharedUrl: input.sharedUrl ?? null,
      sharedApp: input.sharedApp ?? null,
      sharedPreview: preview ? describePreview(preview) : null,
      chosenList: chosen ? { slug: chosen.slug, name: chosen.name } : null,
      now: describeNow(now, deps.timeZone),
      today,
      timeZone: deps.timeZone,
      activeMode: describeMode(mode, planned),
      openItems,
      poemSeeds: seeds.map((s) => s.title),
      mood,
      via: input.kind,
      context: input.calendarAhead ? { ...context, phone: describeAhead(input.calendarAhead, today, deps.timeZone) } : context,
      money,
      organize,
      recall,
      stream: stream ?? null,
      coach,
      calm,
      load,
      rhythm: week,
      plate: coach === "start" || coach === "continue" ? await onThePlate(db, today, deps.timeZone, input.calendar ?? null) : null,
      places: deps.places
        ? { lines: describePlaces(savedPlaces, input.here ?? null), canSearch: !!deps.places.finder, here: !!input.here }
        : null,
      learn: learn ? { trips: describeTrips(learn.trips) } : null,
      index,
      near: describeNear(near),
      goals: !!deps.goals && context.goals.some((g) => g.path) && (await resultsReady(db)),
    });
    // The dump turn only asks: the plan is saved once it's talked through.
    actions = coach === "start" ? out.actions.filter((a) => !COACH_HOLD.has(a.tool)) : out.actions;
    reply = out.reply;
    check = out.check ?? null;
    asked = out.report && out.report.outcome !== "question" ? out.report.things : null;
    missing = check?.left === "short" && asked ? { asked, did: didThings(out) } : null;
    modelInfo = { model: out.model ?? null, usage: out.usage ?? null };
    await recordUsage(db, "capture", out.model, out.usage, today);
  } catch (err) {
    // Claude unreachable: keep the capture as a failed attempt so the app retries it later.
    const message = err instanceof Error ? err.message : String(err);
    await db.query(`update captures set status = 'failed', error = $2 where id = $1`, [capture.id, message]);
    return { captureId: capture.id, status: "failed", transcript, reply: null, cards: [], error: message };
  }

  // Map searches run before the save (network calls never sit inside the transaction). At most two per message.
  const searches = new Map<FindPlaceAction, { hits: PlaceHit[]; error: string | null }>();
  for (const a of actions.filter((x): x is FindPlaceAction => x.tool === "find_place").slice(0, 2)) {
    searches.set(a, await searchPlaces(db, deps, a.input.query, a.input.near, input.here ?? null, today));
  }

  const source = input.kind === "share" ? "share" : input.kind;
  if (chosen) actions = onChosenList(actions, chosen.slug, { url: input.sharedUrl ?? null, preview, words });
  // Photos sent with a moment stay with it. Uploaded before the save, so the moment and its photos are saved together.
  const images = input.images ?? [];
  const makesMoment = actions.some((a) => a.tool === "save_item" && a.input.type === "moment")
    || (!actions.length && !reply && !words);
  let photoPaths: string[] = [];
  if (images.length && makesMoment) {
    try {
      if (!deps.photos?.store || !(await itemPhotosReady(db))) throw new Error("photo storage isn't set up");
      photoPaths = await storeItemPhotos(deps.photos.store, deps.photos.userId, capture.id, images);
    } catch (err) {
      // The moment is still worth saving; say the photo isn't with it rather than lose it quietly.
      console.error("moment photos not kept", err);
      const sorry = `I couldn't keep the photo${images.length > 1 ? "s" : ""} with this one. Open the moment to add ${images.length > 1 ? "them" : "it"} again.`;
      reply = reply ? `${reply}\n\n${sorry}` : sorry;
    }
  }

  const cards: Card[] = [];
  const undo: UndoStep[] = [];
  const touched: Routine[] = [];
  const groupIds = new Map<string, string>();
  // Only real goals can be linked; a made-up id is dropped, the item is still saved.
  const goalIds = new Set(
    actions.some((a) => (a.tool === "save_item" || a.tool === "set_routine") && a.input.goal_id)
      ? (await db.query<{ id: string }>(`select id from goals`)).map((g) => g.id)
      : [],
  );

  const journalCandidates: { text: string; state: "pending" | "kept" }[] = [];
  // Words going into the journal aren't kept a second time as a moment.
  const journalled = actions.flatMap((a) => (a.tool === "journal_candidate" && (a.input.whole_entry || a.input.heavy) ? [plainWords(a.input.text)] : []));
  const canCreateLists = !!organize?.canCreateLists;
  const peopleUndo = (itemId: string, changes: PeopleChange[]) => {
    for (const c of changes) {
      if (c.createdPerson) undo.push({ op: "person_delete", id: c.personId });
      else if (c.added) undo.push({ op: "untag", id: itemId, personId: c.personId, role: c.role });
      else undo.push({ op: "retag", id: itemId, personId: c.personId, role: c.role });
    }
  };
  const asCard = (changes: PeopleChange[]): CardPerson[] => changes.map((c) => ({ name: c.name, role: c.role, added: c.added }));

  const learned: { trips: Set<string>; people: string[]; created: Set<string>; hints: { person: string; likes: string }[] } =
    { trips: new Set(), people: [], created: new Set(), hints: [] };

  await db.transaction(async (tx) => {
    // Trips first, so what's saved in the same message can hang on them.
    if (learn && coach !== "start") {
      for (const action of actions) {
        if (action.tool !== "note_trip" || learned.trips.size >= 3) continue;
        const r = await noteTrip(tx, action.input, today, deps.timeZone);
        if (!r) continue;
        for (const id of r.createdPeople) { undo.push({ op: "person_delete", id }); learned.created.add(id); }
        undo.push(r.before ? { op: "trip_restore", id: r.trip.id, trip: r.before } : { op: "trip_delete", id: r.trip.id });
        for (const i of r.moved) {
          undo.push({ op: "restore_state", id: i.id, state: i });
          cards.push({ kind: "updated", item: (await getItem(tx, i.id))!, action: "reschedule" });
        }
        learned.trips.add(r.trip.id);
        learned.people.push(...r.trip.people);
      }
    }
    const trips = learn ? await liveTrips(tx, today) : [];
    for (const action of actions) {
      if (action.tool === "save_item") {
        const own = plainWords(action.input.original_text || action.input.title);
        if (action.input.type === "moment" && !photoPaths.length && own && journalled.some((j) => j.includes(own))) continue;
        // Every action gets a when: a todo or reminder said without one gets a sensible date.
        const { item: a, guessed: whenGuessed } = await sensibleTime(tx, ensureWhen(action.input, today), words, clock);
        // Where it goes: with organize, any of their lists or one they just named; otherwise a starter list.
        let list: ListName | null;
        let newList: { slug: string; name: string } | null = null;
        if (organize) {
          const placed = await placeOnList(tx, { list: a.list ?? (a.type === "idea" ? "ideas" : null), newList: a.new_list ?? null }, { canCreateLists });
          list = placed.slug;
          if (placed.created) {
            newList = { slug: placed.created.slug, name: placed.created.name };
            undo.push({ op: "list_archive", id: placed.created.slug });
          }
        } else {
          list = a.type === "idea" ? "ideas" : a.list && (LISTS as readonly string[]).includes(a.list) ? a.list : null;
        }
        const dup = await findDuplicate(tx, { type: a.type, list, title: a.title });
        if (dup && organize) {
          // Match before make: nothing new is saved; who wants or has seen it is added to the one you have.
          const changes = a.people?.length ? await applyPeople(tx, dup, a.people) : [];
          peopleUndo(dup.id, changes);
          cards.push({ kind: "duplicate", item: dup, existing: dup, people: asCard(changes) });
          continue;
        }
        if (dup) {
          const kept = await saveFromAction(tx, a, list, capture.id, source, input, groupIds, goalIds);
          // Saved anyway but shown as a duplicate card: Undo removes it, keeping the original.
          undo.push({ op: "delete", id: kept.id });
          cards.push({ kind: "duplicate", item: kept, existing: dup });
          continue;
        }
        let item = await saveFromAction(tx, a, list, capture.id, source, input, groupIds, goalIds);
        undo.push({ op: "delete", id: item.id });
        // "Buy atta at DMart" with DMart saved: point the item at it. A made-up id is ignored.
        if (deps.places && a.place_id && savedPlaces.some((p) => p.id === a.place_id)) {
          const place = savedPlaces.find((p) => p.id === a.place_id)!;
          [item] = await tx.query<Item>(
            `update items set place_id = $2, place = coalesce(nullif(place, ''), $3) where id = $1 returning *`, [item.id, place.id, place.name],
          );
        }
        // "Look for pottery when I'm in Jaipur": it belongs to that trip and comes back when they get there.
        const trip = a.repeat || !["todo", "reminder", "shopping", "follow_up"].includes(a.type) ? null
          : tripIn(trips, a.title, a.place, a.notes, a.original_text);
        if (trip) item = await hangOnTrip(tx, item, trip, { there: !!a.on_trip, guessed: whenGuessed || (!!a.on_trip && !trip.starts_on), tz: deps.timeZone });
        // Comebacks: "every morning" repeats the reminder; "next time I see Maa" ties it to her.
        let repeat: string | null = null;
        let bringUp: string | null = null;
        if (a.repeat) {
          const r = await setRepeat(tx, item.id, { ...a.repeat, on: a.repeat.on ?? null, time: a.repeat.time ?? undefined }, deps.timeZone, now);
          if (r) { item = r.item; repeat = describeRepeat(r.rule); }
        }
        if (a.bring_up) {
          const r = await bringUpWith(tx, item.id, a.bring_up);
          if (r.createdPerson) undo.push({ op: "person_delete", id: r.person.id });
          bringUp = r.person.name;
        }
        const comeback = { ...(repeat ? { repeat } : {}), ...(bringUp ? { bringUp } : {}) };
        if (organize) {
          const modelConfidence = a.confidence ?? (modelInfo.model === "code" ? 1 : null);
          const needsSort = (modelConfidence ?? 1) < SORT_BELOW || (a.type === "list_item" && !list);
          const alternatives = (a.alternatives ?? []).filter((x) => x.list !== list || x.type !== a.type).slice(0, 2);
          const changes = a.people?.length ? await applyPeople(tx, item, a.people) : [];
          for (const c of changes) {
            learned.people.push(c.personId);
            if (c.createdPerson) { undo.push({ op: "person_delete", id: c.personId }); learned.created.add(c.personId); }
          }
          // The unsure mark comes from rules, not the model's own number.
          const check = modelInfo.model === "code"
            ? { reasons: [] as CheckReason[], confidence: 1 }
            : checkReasons({
                modelConfidence, alternatives: alternatives.length, createdList: !!newList,
                createdPerson: changes.some((c) => c.createdPerson), whenGuessed,
              });
          [item] = await tx.query<Item>(
            `update items set confidence = $2, routed_by = $3, alternatives = $4::jsonb, needs_sort = $5 where id = $1 returning *`,
            [item.id, needsSort ? Math.min(modelConfidence ?? 0, 0.49) : check.confidence, modelInfo.model, alternatives.length ? JSON.stringify(alternatives) : null, needsSort],
          );
          const people = changes.length ? (await peopleFor(tx, [item.id])).get(item.id) ?? [] : [];
          cards.push({
            kind: "saved", item, people, newList,
            ...(check.reasons.length ? { check: check.reasons } : {}),
            ...(whenGuessed && (item.due_date || item.remind_at) ? { whenGuessed: true } : {}),
            ...comeback,
          });
        } else {
          cards.push({ kind: "saved", item, ...comeback });
        }
      } else if (action.tool === "update_item") {
        const a = action.input;
        const before = await getItem(tx, a.item_id);
        if (!before) continue;
        try {
          let after: Item;
          if (a.action === "progress") {
            after = await logProgress(tx, before.id, {
              add: a.progress_add ?? undefined, set: a.progress_set ?? undefined, stage: a.progress_stage ?? undefined,
            });
          } else if (a.action === "pause") {
            after = await changeStatus(tx, before.id, {
              action: "pause", reason: a.pause_reason ?? "other", note: a.note ?? undefined,
              resume: a.resume_on ? { kind: "date", on: a.resume_on }
                : a.resume_when_person ? { kind: "person", who: a.resume_when_person } : undefined,
            });
          } else if (a.action === "done") {
            after = await changeStatus(tx, before.id, { action: "done", rating: a.rating ?? undefined, note: a.note ?? undefined });
          } else if (a.action === "reschedule") {
            if (!a.due_on && !a.remind_at) continue;
            const moved = await updateItem(tx, before.id, rescheduled(before, a.due_on ?? null, a.remind_at ?? null, deps.timeZone));
            if (!moved) continue;
            after = moved;
          } else {
            after = await changeStatus(tx, before.id, { action: a.action, note: a.note ?? undefined } as never);
          }
          undo.push({ op: "restore_state", id: before.id, state: before });
          cards.push({ kind: "updated", item: after, action: a.action });
        } catch {
          // An impossible change (e.g. resume an active item) is skipped, not an error for the person.
        }
      } else if (action.tool === "log_goal") {
        if (!deps.goals) continue;
        const done = await goalLogged(tx, action.input, `chat:${capture.id}:${cards.length}`, clock);
        if (!done) continue;
        undo.push(done.undo);
        cards.push(done.card);
      } else if (action.tool === "set_routine") {
        const done = await setRoutine(tx, action.input, { ...clock, goalIds, captureId: capture.id, source: source === "voice" ? "voice" : "text", words });
        if (!done) continue;
        undo.push(done.before ? { op: "routine_restore", id: done.routine.id, routine: done.before } : { op: "routine_delete", id: done.routine.id });
        const item = done.routine.item_id ? await getItem(tx, done.routine.item_id) : null;
        if (deps.routineCard) cards.push({ kind: "routine", routine: done.routine, action: done.action });
        else if (item) cards.push(done.action === "created" ? { kind: "saved", item } : { kind: "updated", item, action: done.action === "stopped" ? "drop" : "reschedule" });
        if (done.action !== "stopped") touched.push(done.routine);
      } else if (action.tool === "log_spend") {
        const a = action.input;
        const r = await logSpend(tx, {
          amount: a.amount, merchant: a.merchant, reason: a.reason, notes: a.notes, category: a.category, spentOn: a.spent_on,
          paidVia: a.paid_via, myShare: a.my_share, splitWith: a.split_with, essential: a.essential, direction: a.direction ?? "debit",
          originalText: a.original_text ?? words ?? null, source: "chat", captureId: capture.id,
        }, { today, timeZone: deps.timeZone, now });
        if (r.outcome === "merged") {
          undo.push({ op: "spend_restore", id: r.spend.id, spend: r.before, evidenceId: r.evidenceId });
          cards.push({ kind: "spend", spend: r.spend, outcome: "merged", bankAmount: r.bankAmount, saidAmount: r.saidAmount, sender: r.sender });
        } else {
          undo.push({ op: "spend_delete", id: r.spend.id });
          cards.push(r.outcome === "possible_duplicate"
            ? { kind: "spend", spend: r.spend, outcome: "possible_duplicate", duplicateOf: r.duplicateOf }
            : { kind: "spend", spend: r.spend, outcome: "added" });
        }
      } else if (action.tool === "edit_spend") {
        const a = action.input;
        const before = await getSpend(tx, a.spend_id);
        if (!before || before.deleted_at) continue;
        if (a.delete) {
          const gone = await setSpendDeleted(tx, before.id, true);
          undo.push({ op: "spend_undelete", id: before.id });
          if (gone) cards.push({ kind: "spend", spend: gone, outcome: "deleted" });
          continue;
        }
        const patch = Object.fromEntries(Object.entries({
          amount: a.amount, reason: a.reason, notes: a.notes, category: a.category, my_share: a.my_share, split_with: a.split_with,
          essential: a.essential,
        }).filter(([, v]) => v !== null && v !== undefined));
        const r = await editSpend(tx, before.id, { ...patch, ...(a.spent_on ? { spentOn: a.spent_on } : {}), justThis: true }, deps.timeZone);
        if (!r) continue;
        undo.push({ op: "spend_restore", id: before.id, spend: before });
        cards.push({ kind: "spend", spend: r.spend, outcome: "edited" });
      } else if (action.tool === "move_item" && organize) {
        const a = action.input;
        const r = await moveItem(tx, a.item_id, {
          list: a.list ?? undefined, type: a.type ?? undefined, newListName: a.new_list_name ?? undefined,
        }, { canCreateLists });
        if (!r) continue;
        undo.push({ op: "placement", id: r.before.id, state: r.before });
        if (r.createdList) undo.push({ op: "list_archive", id: r.createdList.slug });
        cards.push({
          kind: "moved", item: r.item, from: { list: r.before.list, type: r.before.type },
          newList: r.createdList ? { slug: r.createdList.slug, name: r.createdList.name } : null,
        });
      } else if (action.tool === "tag_people" && organize) {
        const a = action.input;
        const item = await getItem(tx, a.item_id);
        if (!item) continue;
        const changes = await applyPeople(tx, item, a.people);
        if (!changes.length) continue;
        peopleUndo(item.id, changes);
        cards.push({ kind: "people", item: (await getItem(tx, item.id)) ?? item, changes: asCard(changes) });
      } else if (action.tool === "remember_person" && organize) {
        const r = await rememberPerson(tx, action.input);
        undo.push(r.before ? { op: "person_restore", id: r.person.id, person: r.before } : { op: "person_delete", id: r.person.id });
        cards.push({ kind: "person", person: r.person, created: !r.before });
        learned.people.push(r.person.id);
        if (!r.before) learned.created.add(r.person.id);
      } else if (action.tool === "journal_candidate") {
        // A write-up of the day, or something heavy, goes straight into the journal; a feeling in passing waits for tonight's keep-or-skip.
        const whole = !!action.input.heavy || (!!action.input.whole_entry && !journalCandidates.some((c) => c.state === "kept"));
        if (journalCandidates.length < 3) {
          journalCandidates.push({ text: action.input.text, state: whole ? "kept" : "pending" });
          if (whole) {
            undo.push({ op: "journal_delete", id: journalClientId(capture.id, journalCandidates.length - 1) });
            if (deps.journalCard) cards.push({ kind: "journal", text: action.input.text });
          }
        }
      } else if (action.tool === "set_mode") {
        const a = action.input;
        const card = (m: Mode) => ({ id: m.id, kind: m.kind, starts_on: m.starts_on, ends_on: m.ends_on, label: MODE_RULES[m.kind].label });
        const before = (m: Mode) => undo.push({ op: "mode_restore", id: m.id, endsOn: m.ends_on });
        if (a.kind === "off") {
          const over = (await activeMode(tx, today)) ?? (await nextMode(tx, today));
          if (!over) continue;
          const { resumedIds } = await endMode(tx, over.id, today);
          before(over);
          cards.push({ kind: "mode", mode: card(over), pausedCount: resumedIds.length, ended: true });
          continue;
        }
        // A date that can't work (too long, or the wrong way round) must not lose the rest of the message.
        const r = await startMode(tx, today, a.kind, { startsOn: a.starts_on ?? undefined, endsOn: a.ends_on ?? undefined, place: a.place ?? undefined })
          .catch((e) => { if (e instanceof ModeError) return e; throw e; });
        if (r instanceof ModeError) { reply = r.message; continue; }
        [...r.cancelled, ...(r.replaced ? [r.replaced] : [])].forEach(before);
        undo.push({ op: "end_mode", id: r.mode.id });
        cards.push({ kind: "mode", mode: card(r.mode), pausedCount: r.pausedIds.length });
      }
    }

    // What they just added may tip a day over. Magnus answered before knowing where it landed, so say it here.
    if (touched.length) {
      const { check } = await rhythm(tx, clock);
      const over = check.days.filter((d) => d.level === "over").map((d) => d.day);
      const note = touched.some((r) => r.days.some((d) => over.includes(d))) ? overNote(check) : null;
      if (note) reply = [reply, note].filter(Boolean).join("\n\n");
    }

    // What else this message told him, and what he'd like to know, on one card. Nobody is asked anything at bedtime.
    if (learn) {
      const asking = coach !== "bed" && coach !== "start";
      const likes: LearnCard["likes"] = [];
      for (const a of actions) {
        if (!asking || a.tool !== "guess_likes" || likes.length) continue;
        const [person, ...others] = await matchPeople(tx, a.input.person);
        const ask = person && !others.length ? await likesAsk(tx, person, a.input.likes) : null;
        if (ask) likes.push(ask);
      }
      const people = asking ? await personToAsk(tx, learned.people, learned.created) : [];
      const kept = await tripViews(tx, (await liveTrips(tx, today)).filter((t) => learned.trips.has(t.id)));
      if (kept.length || people.length || likes.length) cards.push({ kind: "learn", trips: kept, people, likes });
    }

    // Places come last so "for_item" can point at something saved in this same message.
    if (deps.places) {
      const forItem = (ref: string | null): Item | null => {
        if (!ref) return null;
        const key = ref.trim().toLowerCase();
        const fromCards = cards.flatMap((c) => (c.kind === "saved" || c.kind === "duplicate" || c.kind === "updated" ? [c.item] : []));
        return fromCards.find((i) => i.id === ref || i.title.trim().toLowerCase() === key) ?? null;
      };
      const forItemId = async (ref: string | null): Promise<{ id: string; title: string } | null> => {
        const here = forItem(ref);
        if (here) return { id: here.id, title: here.title };
        if (ref && /^[0-9a-f-]{36}$/i.test(ref.trim())) {
          const it = await getItem(tx, ref.trim());
          if (it) return { id: it.id, title: it.title };
        }
        return null;
      };
      for (const action of actions) {
        if (action.tool === "pin_place") {
          const a = action.input;
          const target = await forItemId(a.for_item);
          if (!input.here) {
            cards.push({ kind: "place_pin", name: a.name, note: a.note, itemId: target?.id ?? null });
            continue;
          }
          const r = await savePlace(tx, { name: a.name, note: a.note, source: "pin", kind: "pin", lat: input.here.lat, lng: input.here.lng });
          undo.push(r.created ? { op: "place_delete", id: r.place.id } : { op: "place_restore", id: r.place.id, place: r.before! });
          let item: Item | null = null;
          if (target) {
            const before = await getItem(tx, target.id);
            [item] = await tx.query<Item>(
              `update items set place_id = $2, place = coalesce(nullif(place, ''), $3), updated_at = now() where id = $1 returning *`,
              [target.id, r.place.id, r.place.name],
            );
            if (before) undo.push({ op: "restore_state", id: before.id, state: before });
          }
          cards.push({ kind: "place", place: r.place, created: r.created, ...(item ? { item } : {}) });
        } else if (action.tool === "find_place") {
          const found = searches.get(action);
          if (!found) continue;
          const target = await forItemId(action.input.for_item);
          cards.push({
            kind: "place_choices", query: action.input.query, near: action.input.near, choices: found.hits,
            itemId: target?.id ?? null, itemTitle: target?.title ?? null, ...(found.error ? { error: found.error } : {}),
          });
        }
      }
    }

    // Nothing filed and nothing answered (rare: Magnus talks by default). Typed or spoken words stay in
    // Chat as they are; a photo or link with no answer is kept as a moment so it isn't lost.
    if (!cards.length && (!reply || (makesMoment && !actions.length)) && !words && (images.length || input.sharedUrl)) {
      const item = await createItem(tx, {
        type: "moment", title: (words ?? input.sharedUrl ?? "Photo").slice(0, 120), originalText: words,
        url: input.sharedUrl ?? null, source, captureId: capture.id,
      });
      undo.push({ op: "delete", id: item.id });
      cards.push({ kind: "moment_fallback", item });
    }

    // The photos go on the first moment this message made (or, if it was already there, on that one).
    const withPhotos = photoPaths.length
      ? cards.find((c): c is Extract<Card, { kind: "saved" | "duplicate" | "moment_fallback" }> =>
          (c.kind === "saved" || c.kind === "duplicate" || c.kind === "moment_fallback") && c.item.type === "moment")
      : undefined;
    if (withPhotos) {
      const { item, added } = await attachPhotos(tx, withPhotos.item.id, photoPaths);
      if (item) withPhotos.item = item;
      if (added.length && withPhotos.kind === "duplicate") undo.push({ op: "photos_detach", id: withPhotos.item.id, paths: added });
    }

    if (!cards.length && !reply) reply = NO_ANSWER;

    // The last word on "I've added it": checked against what this message really changed, whichever model wrote it.
    // The first turn of a coaching saves nothing on purpose, and says what it will do later.
    // A card that asks (keep this? which place?) is on screen for them to answer, so it needs no note.
    // The app's own words in the reply, kept apart so Magnus never reads them back as something he said.
    let appSaid: string | null = null;
    const nothing = !cards.length && !undo.length && !journalCandidates.length && coach !== "start";
    const falseClaim = nothing && claimsSave(reply);
    if (falseClaim || (nothing && asked)) reply = [reply, NOTHING_SAVED].filter((x) => x && x !== NO_ANSWER).join("\n\n");
    else if (missing && missing.did && cards.length) {
      appSaid = someMissing(missing.asked, missing.did);
      reply = [withoutClaims(reply), appSaid].filter(Boolean).join("\n\n");
    }
    else if (cards.length && coach !== "start" && modelInfo.model !== "code") {
      // What was saved is said by the app, from the cards. Magnus's own version of it is taken out.
      // A finished coaching plan keeps its words: "done by 6" is part of the plan.
      const own = coach === "continue" ? reply : withoutClaims(reply);
      if (!own || own !== reply || coach === "continue") {
        const names = new Map(organize?.lists.map((l) => [l.slug, l.name]) ?? []);
        for (const c of cards) if (c.kind === "saved" && c.newList) names.set(c.newList.slug, c.newList.name);
        const line = confirmation(cards, (slug) => names.get(slug) ?? (STARTERS as Record<string, { name: string }>)[slug]?.name ?? null);
        appSaid = line;
        reply = [own, line].filter(Boolean).join("\n\n") || reply;
      }
    }

    // "Aman sent the deck" should bring back items paused until Aman replies.
    for (const c of cards) if (c.kind === "updated" && c.item.person) await resumeForPerson(tx, c.item.person);

    await tx.query(
      `update captures set status = 'processed', reply = $2, result = $3::jsonb, error = null,
         journal_candidates = $4::jsonb where id = $1`,
      [capture.id, reply, JSON.stringify({
        cards, undo, ...modelInfo, ...(preview ? { preview } : {}), ...(heard ? { heard } : {}),
        // "asking" keeps the coaching open for the next message; saving the plan closes it.
        ...(coach === "start" || coach === "continue" ? { coach: cards.some((c) => c.kind !== "spend" && c.kind !== "learn") ? "done" : "asking" } : {}),
        ...(coach === "start" ? { coachStart: true } : {}),
        // Kept so these can be counted: a reply that claimed a save that didn't happen.
        ...(falseClaim ? { falseClaim: true } : {}),
        // Kept so failed checks can be counted: why the first answer wasn't trusted, and what was still wrong after the second.
        ...(check ? { check } : {}),
        ...(appSaid ? { appSaid } : {}),
        // Pointed out the open load: once a day is enough.
        ...(load?.nudge && cards.some((c) => c.kind !== "spend") ? { loadNudge: today } : {}),
      }), journalCandidates.length ? JSON.stringify(journalCandidates) : null],
    );
  });

  // After the capture is saved, so a failure here never loses it: write the kept entry and let Haiku structure it.
  for (const [index, c] of journalCandidates.entries()) {
    if (c.state !== "kept") continue;
    const clientId = journalClientId(capture.id, index);
    try {
      if (deps.journaler) {
        const view = await createEntry(
          { db, journaler: deps.journaler, transcriber: null, timeZone: deps.timeZone, now: deps.now, counts: deps.counts },
          { clientId, kind: "text", text: c.text, capturedAt: now.toISOString() },
        );
        // Everything Magnus changed shows on the card, with an Undo.
        const card = cards.find((x) => x.kind === "journal" && x.text === c.text);
        if (view.counted.length && card?.kind === "journal") {
          Object.assign(card, { entryId: view.entry.id, counted: view.counted });
          await db.query(`update captures set result = jsonb_set(result, '{cards}', $2::jsonb) where id = $1`, [capture.id, JSON.stringify(cards)]);
        }
      } else {
        await db.query(
          `insert into journal_entries (client_id, entry_date, kind, original_text, captured_at)
           select $1, $2, 'text', $3, $4 where not exists (select 1 from journal_entries where client_id = $1)`,
          [clientId, today, c.text, now.toISOString()],
        );
      }
    } catch (err) {
      console.error("journal entry from chat failed", err);
    }
  }

  // Links to the photos for the cards on screen; they run out, so they're not part of what was saved.
  if (photoPaths.length) {
    for (const c of cards) if ("item" in c && c.item?.photos?.length) [c.item] = await withPhotoLinks(deps.photos?.store ?? null, [c.item]);
  }

  return { captureId: capture.id, status: "processed", transcript, reply, cards, ...(heard ? { tidied: input.text ?? undefined } : {}) };
}

/** The part of the day in their words, English or Hinglish. */
export function partSaid(words: string | null): Part | null {
  const w = (words ?? "").toLowerCase();
  if (/\b(morning|subah|savere|breakfast)\b/.test(w)) return "morning";
  if (/\b(afternoon|dopahar|lunch)\b/.test(w)) return "afternoon";
  if (/\b(evening|shaam|sham|dinner)\b/.test(w)) return "evening";
  if (/\b(night|tonight|raat|bedtime)\b/.test(w)) return "night";
  return null;
}

/**
 * A reminder they gave no time for gets a free one in the part of the day that suits it. Models reach
 * for nine in the morning when nothing is said, which piled everything up there.
 */
async function sensibleTime(db: Db, w: { item: SaveItem; guessed: boolean }, words: string | null, clock: { tz: string; now: Date }): Promise<typeof w> {
  const a = w.item;
  const part = partSaid(a.original_text ?? words);
  const minutes = a.fit?.minutes ?? (a.type === "reminder" ? 5 : guessMinutes(a.title));
  if (a.repeat) {
    const unsaid = a.when_guessed || (!a.repeat.time && !a.remind_at);
    const days = daysOf({ every: a.repeat.every, on: a.repeat.on ?? null });
    if (!unsaid || !days?.length) return w;
    const time = await freeRepeatTime(db, { title: a.title, minutes, days, part });
    return { ...w, item: { ...a, remind_at: null, repeat: { ...a.repeat, time } } };
  }
  if (!w.guessed || !a.remind_at || a.type === "event" || !Number.isFinite(Date.parse(a.remind_at))) return w;
  const at = new Date(a.remind_at);
  if (localTime(at, clock.tz) !== "09:00") return w;
  const free = await freeTimeOn(db, localDate(at, clock.tz), { title: a.title, minutes, part }, clock);
  return { ...w, item: { ...a, remind_at: free.toISOString() } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
/** Log for a locked goal from chat. Null: that goal isn't locked in, or there was nothing to log. */
async function goalLogged(db: Db, a: LogGoal, key: string, ctx: { tz: string; now: Date }): Promise<{ card: GoalCard; undo: UndoStep } | null> {
  if (!UUID.test(a.goal_id)) return null;
  const before = await pathView(db, a.goal_id, ctx);
  if (!before || before.status !== "locked") return null;
  const given = a.item_id && UUID.test(a.item_id) ? await getItem(db, a.item_id) : null;
  const itemId = given && before.tracks.some((t) => t.kind === "count" && t.list === given.list) ? given.id : null;
  const input = { key, day: a.day, itemId };
  const counts = before.tracks.some((t) => t.kind === "count");
  let logId: string | null, ticked: boolean, path: PathView, piece: GoalCard["piece"] = null;
  if (a.finished && counts) {
    // "Finished the poem" without its words: the one they were writing.
    const draft = !itemId && !a.finished.text ? before.working.at(-1)?.id ?? null : null;
    if (!itemId && !draft && !a.finished.title && !a.finished.text) return null;
    const r = await finishResult(db, a.goal_id, {
      ...input, itemId: itemId ?? draft, title: a.finished.title, ...(a.finished.text ? { text: a.finished.text } : {}), tick: a.did_step !== false,
    }, ctx);
    ({ logId, ticked, path } = r);
    piece = { id: r.item.id, title: r.item.title };
  } else {
    const note = a.note ?? a.finished?.text ?? a.finished?.title ?? null;
    const r = await logGoal(db, a.goal_id, { ...input, note, amount: a.amount, trackId: a.track, tick: a.did_step ? "step" : null, had: 0, source: "chat" }, ctx);
    ({ logId, ticked, path } = r);
    const log = path.history.flatMap((d) => d.logs).find((l) => l.id === logId);
    if (log?.item_id) piece = { id: log.item_id, title: log.item_title ?? "" };
  }
  if (!logId && !ticked) return null;
  const m = path.milestones.find((x) => x.id === path.currentId);
  const unit = before.tracks.find((t) => t.id === a.track)?.unit ?? given?.progress?.unit ?? "";
  return {
    undo: { op: "goal_log", id: logId ?? "", goalId: a.goal_id, ticked, day: a.day },
    card: {
      kind: "goal", goalId: a.goal_id, title: path.goal.title, pillar: path.goal.pillar, logId, piece, finished: !!a.finished && counts, note: a.note,
      amount: a.amount != null ? `${a.amount} ${unit}`.trim() : null, ticked, milestone: m?.title ?? null, line: m?.line ?? null,
      reached: path.milestones.filter((x) => x.reached_on && !before.milestones.find((b) => b.id === x.id)?.reached_on).map((x) => x.title),
    },
  };
}

async function undoGoalLog(db: Db, goalId: string, logId: string | null, ticked: boolean, day: string | null, ctx: { tz: string; now: Date }) {
  try {
    if (logId) await removeLog(db, goalId, logId, ctx);
    if (ticked) await tickPath(db, goalId, null, ctx, { day: day ?? undefined });
  } catch (e) { if (!(e instanceof PathError)) throw e; }
}

/** Make, change or stop a routine Magnus was told about. Saying one they already have changes it instead of doubling it. */
async function setRoutine(
  db: Db, a: SetRoutine, ctx: { tz: string; now: Date; goalIds: Set<string>; captureId: string; source: "text" | "voice"; words: string | null },
): Promise<{ routine: Routine; before: Routine | null; action: "created" | "updated" | "stopped" } | null> {
  const all = await listRoutines(db);
  const same = a.action === "create"
    ? all.find((r) => a.title && r.title.trim().toLowerCase() === a.title.trim().toLowerCase())
      ?? (a.kind === "block" && /\b(work|office|job|kaam)\b/i.test(a.title ?? "") ? all.find((r) => r.link === "work") : undefined)
    : matchRoutine(all, a.routine ?? a.title ?? "");
  const goalId = a.goal_id && ctx.goalIds.has(a.goal_id) ? a.goal_id : null;
  const fields = {
    part: a.part ?? undefined, at: a.at ?? undefined, days: a.days ?? undefined, timesPerWeek: a.times_per_week ?? undefined,
    minutes: a.minutes ?? undefined, priority: a.priority ?? undefined, remind: a.remind ?? undefined, pillar: a.pillar ?? undefined,
    ...(goalId ? { goalId } : {}),
  };
  if (a.action === "create" && !same) {
    if (!a.title) return null;
    const routine = await createRoutine(db, { ...fields, title: a.title, kind: a.kind ?? "routine", captureId: ctx.captureId, source: ctx.source, originalText: ctx.words }, ctx);
    return { routine, before: null, action: "created" };
  }
  if (!same) return null;
  const routine = a.action === "stop" ? await stopRoutine(db, same.id)
    : await updateRoutine(db, same.id, { ...fields, ...(a.action === "update" && a.title ? { title: a.title } : {}) }, ctx);
  return routine ? { routine, before: same, action: a.action === "stop" ? "stopped" : "updated" } : null;
}

const EMPTY_ASK: AskResult = { q: "", items: [], people: [], journal: [], spends: [], chat: [] };

/** Minutes within which the same words count as a re-send. */
export const REPEAT_WITHIN_MIN = 10;

const sameWords = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * An earlier capture, in the last few minutes, with the same words that filed something. Short
 * messages ("ok", "done") are left alone: saying them twice is normal.
 */
async function recentSame(db: Db, captureId: string, words: string | null): Promise<{ id: string; itemIds: string[] } | null> {
  if (!words) return null;
  const key = sameWords(words);
  if (key.length < 12) return null;
  const rows = await db.query<{ id: string; text: string | null; transcript: string | null; result: { cards?: Card[] } | null }>(
    `select id, text, transcript, result from captures
     where id <> $1 and status = 'processed' and created_at > now() - make_interval(mins => $2)
     order by created_at desc limit 20`,
    [captureId, REPEAT_WITHIN_MIN],
  );
  for (const r of rows) {
    const theirs = [r.text, r.transcript].filter(Boolean).join("\n");
    if (!theirs || sameWords(theirs) !== key) continue;
    const itemIds = (r.result?.cards ?? []).flatMap((c) => ("item" in c && c.item ? [c.item.id] : []));
    if (itemIds.length) return { id: r.id, itemIds: [...new Set(itemIds)] };
  }
  return null;
}

const NO_ANSWER = "I didn't catch what to do with that. Say it another way, or start with \"note\" if you want me to keep it.";

async function saveFromAction(
  db: Db, a: SaveItem, list: ListName | null, captureId: string, source: "text" | "voice" | "photo" | "share",
  input: CaptureInput, groupIds: Map<string, string>, goalIds: Set<string>,
): Promise<Item> {
  let groupId: string | null = null;
  if (a.group) {
    if (!groupIds.has(a.group)) groupIds.set(a.group, crypto.randomUUID());
    groupId = groupIds.get(a.group)!;
  }
  let parentId: string | null = null;
  if (a.list === "poetry" && a.poem_seed) {
    const [seed] = await db.query<{ id: string }>(
      `select id from items where list = 'poetry' and parent_id is null and deleted_at is null and lower(title) = lower($1) limit 1`,
      [a.poem_seed],
    );
    parentId = seed?.id ?? (await createItem(db, {
      type: "list_item", list: "poetry", title: a.poem_seed, pillar: "joy", source, captureId,
    })).id;
  }
  const fit = a.fit
    ? Object.fromEntries(Object.entries(a.fit).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)))
    : null;
  const progress = a.progress
    ? Object.fromEntries(Object.entries(a.progress).filter(([, v]) => v != null))
    : null;
  return createItem(db, {
    type: a.type,
    title: a.title,
    list,
    originalText: a.original_text ?? input.text ?? null,
    pillar: a.pillar ?? (list ? LIST_PILLAR[list] ?? null : null),
    dueDate: a.due_date,
    remindAt: a.remind_at,
    eventStart: a.event_start,
    eventEnd: a.event_end,
    person: a.person,
    place: a.place,
    notes: a.notes,
    url: a.url ?? input.sharedUrl ?? null,
    sourceDetail: input.sharedApp ?? null,
    fit: fit && Object.keys(fit).length ? fit : null,
    progress: progress && Object.keys(progress).length ? progress : null,
    groupId,
    parentId,
    goalId: a.goal_id && goalIds.has(a.goal_id) ? a.goal_id : null,
    source,
    captureId,
  });
}

/** Undo everything one capture did: new items removed, changed items put back, modes ended. */
/** Thumbs up or down on one of Magnus's answers, with an optional note. Kept with the capture. */
export async function rateCapture(db: Db, captureId: string, rating: "up" | "down" | null, note: string | null): Promise<boolean> {
  const rows = await db.query(
    `update captures set result = coalesce(result, '{}'::jsonb) || jsonb_build_object('feedback', $2::jsonb) where id = $1 returning id`,
    [captureId, JSON.stringify(rating ? { rating, note, at: new Date().toISOString() } : null)],
  );
  return rows.length > 0;
}

/**
 * A new day moves the reminder with it (same time of day), and a new reminder time moves the due day. Changing
 * only one left the other on the old date, and the app shows the reminder first, so the move didn't show.
 */
export function rescheduled(before: Pick<Item, "type" | "due_date" | "remind_at">, dueOn: string | null, remindAt: string | null, tz: string): { dueDate?: string; remindAt?: string } {
  const at = remindAt ? new Date(remindAt)
    : dueOn && before.remind_at && before.type !== "event" ? zonedInstant(dueOn, localTime(new Date(before.remind_at), tz), tz) : null;
  const day = dueOn ?? (at && before.due_date ? localDate(at, tz) : null);
  return { ...(day ? { dueDate: day } : {}), ...(at ? { remindAt: at.toISOString() } : {}) };
}

export async function undoCapture(db: Db, captureId: string, timeZone: string, now = new Date()): Promise<boolean> {
  const [cap] = await db.query<{ result: { undo: UndoStep[]; cards?: Card[] } | null; undone_at: string | null }>(
    `select result, undone_at from captures where id = $1`, [captureId],
  );
  if (!cap?.result?.undo || cap.undone_at) return false;
  const today = localDate(now, timeZone);
  await db.transaction(async (tx) => {
    // A "yes, she likes them" given on this message's card goes too.
    for (const c of cap.result!.cards ?? []) {
      if (c.kind === "learn") for (const l of c.likes) if (l.answer === "yes") await removeLike(tx, l.personId, l.text);
    }
    for (const step of [...cap.result!.undo].reverse()) {
      if (step.op === "delete") await softDelete(tx, step.id);
      else if (step.op === "spend_delete") await setSpendDeleted(tx, step.id, true);
      else if (step.op === "spend_undelete") await setSpendDeleted(tx, step.id, false);
      else if (step.op === "spend_restore" && step.spend) {
        await restoreSpend(tx, step.spend, step.evidenceId);
      }
      else if (step.op === "end_mode") await endMode(tx, step.id, today);
      else if (step.op === "mode_restore" && step.endsOn) await restoreMode(tx, { id: step.id, ends_on: step.endsOn }, today);
      else if (step.op === "journal_delete") await deleteJournalByClientId(tx, step.id, { tz: timeZone, now });
      else if (step.op === "routine_delete") await removeRoutine(tx, step.id);
      else if (step.op === "routine_restore" && step.routine) await restoreRoutine(tx, step.routine, { tz: timeZone, now });
      else if (step.op === "photos_detach" && step.paths) await detachPhotos(tx, step.id, step.paths);
      else if (step.op === "place_delete") await deletePlace(tx, step.id);
      else if (step.op === "place_restore" && step.place) {
        await restorePlace(tx, step.id);
        await tx.query(`update places set lat = $2, lng = $3, note = $4, updated_at = now() where id = $1`, [step.id, step.place.lat, step.place.lng, step.place.note]);
      }
      else if (step.op === "trip_delete") await deleteTrip(tx, step.id);
      else if (step.op === "trip_restore" && step.trip) await restoreTrip(tx, step.trip);
      else if (step.op === "goal_log" && step.goalId) await undoGoalLog(tx, step.goalId, step.id || null, !!step.ticked, step.day ?? null, { tz: timeZone, now });
      else if (step.op === "list_archive") await archiveList(tx, step.id);
      else if (step.op === "person_delete") await tx.query(`delete from people where id = $1`, [step.id]);
      else if (step.op === "person_restore" && step.person) {
        const p = step.person;
        await tx.query(
          `update people set name = $2, aliases = $3, relation = $4, birthday = $5, notes = $6, tastes = $7, updated_at = now() where id = $1`,
          [p.id, p.name, p.aliases, p.relation, p.birthday, p.notes, p.tastes],
        );
      }
      else if (step.op === "untag" && step.personId && step.role) await untagPerson(tx, step.id, step.personId, step.role);
      else if (step.op === "retag" && step.personId && step.role) await tagPerson(tx, step.id, step.personId, step.role);
      else if (step.op === "placement" && step.state) await restorePlacement(tx, step.state as Item);
      else if (step.op === "restore_state" && step.state) {
        const s = step.state;
        await tx.query(
          `update items set status = $2, progress = $3::jsonb, rating = $4, done_note = $5, pause_reason = $6,
             pause_note = $7, resume_trigger = $8::jsonb, paused_at = $9, completed_at = $10, updated_at = now()
           where id = $1`,
          [step.id, s.status, s.progress == null ? null : JSON.stringify(s.progress), s.rating ?? null, s.done_note ?? null,
           s.pause_reason ?? null, s.pause_note ?? null, s.resume_trigger == null ? null : JSON.stringify(s.resume_trigger),
           s.paused_at ?? null, s.completed_at ?? null],
        );
        // A routine ticked in this message isn't done after all.
        await tx.query(`delete from routine_log where day = $2 and routine_id in (select id from routines where item_id = $1)`, [step.id, today]);
        // A reschedule moved the day: put it back (older undo states may not carry it).
        if ("due_date" in s) {
          await tx.query(`update items set due_date = $2::date, moved_count = coalesce($3, moved_count) where id = $1`,
            [step.id, s.due_date ?? null, s.moved_count ?? null]);
        }
        if ("remind_at" in s) await tx.query(`update items set remind_at = $2 where id = $1`, [step.id, s.remind_at ?? null]);
      }
    }
    await tx.query(`update captures set undone_at = now() where id = $1`, [captureId]);
    await syncPaths(tx, { tz: timeZone, now });
  });
  return true;
}

/** The journal entry a chat message's candidate becomes: the same id a keep tap would use. */
const plainWords = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
export const journalClientId = (captureId: string, index: number) => `chat-${captureId}-${index}`;

/** Removes an entry by its client id, and any thread it started that nothing else mentions. */
async function deleteJournalByClientId(tx: Db, clientId: string, ctx: { tz: string; now: Date }) {
  const [e] = await tx.query<{ id: string }>(`select id from journal_entries where client_id = $1`, [clientId]);
  if (e) await deleteEntry(tx, e.id, ctx);
}

/** Kinds that are "the thing itself" (go on the picked list); reminders, todos and events stay as they are. */
const LISTABLE = new Set(["list_item", "moment", "idea", "shopping", "memory"]);

/**
 * The share sheet's list chip wins: the shared thing goes on that list, sure. If Magnus saved
 * nothing listable (he only answered, or only made the reminder), the thing is added anyway.
 */
export function onChosenList(
  actions: BrainAction[], slug: string,
  shared: { url: string | null; preview: LinkPreview | null; words: string | null },
): BrainAction[] {
  let placed = false;
  const out = actions.map((a): BrainAction => {
    if (a.tool !== "save_item" || !LISTABLE.has(a.input.type)) return a;
    if (placed) return a;
    placed = true;
    return { ...a, input: { ...a.input, type: "list_item", list: slug, new_list: null, confidence: 1, alternatives: null, url: a.input.url ?? shared.url } };
  });
  if (placed) return out;
  const title = (shared.preview?.title ?? shared.words?.split("\n")[0] ?? shared.url ?? "Photo").slice(0, 120);
  const item: SaveItem = {
    type: "list_item", title, list: slug, original_text: shared.words, pillar: null, due_date: null, remind_at: null,
    event_start: null, event_end: null, person: null, place: null,
    notes: shared.preview?.caption && shared.preview.caption !== title ? shared.preview.caption.slice(0, 500) : null,
    group: null, poem_seed: null, url: shared.url, goal_id: null, fit: null, progress: null, confidence: 1,
  };
  return [{ tool: "save_item", input: item }, ...out];
}

/** Names and words to spell right in a voice note: his people, the places and people on his items, his lists. */
async function voiceTerms(db: Db): Promise<string[]> {
  const rows = await db.query<{ t: string }>(
    `(select name as t from people where deleted_at is null order by updated_at desc limit 80)
     union (select unnest(aliases) from people where deleted_at is null)
     union (select name from lists where archived_at is null)
     union (select person from items where person is not null and deleted_at is null and updated_at > now() - interval '90 days')
     union (select place from items where place is not null and deleted_at is null and updated_at > now() - interval '90 days')`,
  );
  return rows.map((r) => r.t).filter(Boolean);
}

/** Tools held back on the dump turn, so nothing is saved before the plan is talked through. */
const COACH_HOLD = new Set<BrainAction["tool"]>(["save_item", "update_item", "move_item", "tag_people", "set_routine"]);

/** How long a coaching conversation stays open after Magnus's last question. */
export const COACH_OPEN_HOURS = 12;

/** Is a task-dump coaching still waiting on answers? True when the latest message before this one left it asking. */
export async function coachOpen(db: Db, excludeCaptureId: string): Promise<boolean> {
  const [last] = await db.query<{ coach: string | null }>(
    `select result ->> 'coach' as coach from captures
     where status = 'processed' and undone_at is null and id <> $1
       and captured_at > now() - ($2 || ' hours')::interval
     order by captured_at desc limit 1`,
    [excludeCaptureId, String(COACH_OPEN_HOURS)],
  );
  return last?.coach === "asking";
}

/**
 * What's already on their plate today, for a task-dump plan: open things due today or slipped,
 * things in progress, today's events (LifeOS and the phone's calendar). One line each, with ids so
 * the plan can move them instead of saving them again.
 */
export async function onThePlate(
  db: Db, today: string, timeZone: string,
  calendar: CaptureInput["calendar"],
): Promise<string[]> {
  const rows = await db.query<{ id: string; type: string; title: string; status: string; due_date: string | null; at: string | null }>(
    `select id, type, title, status, due_date::text, coalesce(event_start, remind_at) as at from items
     where deleted_at is null and status in ('active','doing') and not someday
       and (status = 'doing'
            or (type <> 'event' and coalesce(due_date, (remind_at at time zone $2)::date) <= $1::date)
            or (type = 'event' and (event_start at time zone $2)::date = $1::date))
     order by coalesce(event_start, remind_at, due_date::timestamptz) nulls last limit 30`,
    [today, timeZone],
  );
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
  const lines = rows.map((r) => {
    const when = r.at ? time.format(new Date(r.at))
      : r.due_date && r.due_date < today ? `slipped, was due ${r.due_date}` : r.due_date ? "due today" : r.status;
    return `${r.id} | ${r.type} | ${when} | ${r.title}`;
  });
  for (const e of (calendar ?? []).slice(0, 30)) {
    const start = new Date(e.start);
    if (Number.isNaN(start.getTime())) continue;
    const end = e.end ? new Date(e.end) : null;
    const when = e.allDay ? "all day" : `${time.format(start)}${end && !Number.isNaN(end.getTime()) ? `-${time.format(end)}` : ""}`;
    lines.push(`calendar | event | ${when} | ${e.title.slice(0, 120)}`);
  }
  return lines;
}

/** A dump this long always gets the calming opener. */
export const CALM_ASKS = 8;
/** Their first this-many dumps get it too. */
export const CALM_FIRST = 2;
/** Past this many things for today (due plus slipped), or this many open in all, Magnus points it out once a day. */
export const HEAVY_TODAY = 8;
export const HEAVY_OPEN = 25;

async function coachStarts(db: Db): Promise<number> {
  const [r] = await db.query<{ n: number }>(`select count(*)::int as n from captures where (result ->> 'coachStart') = 'true' and undone_at is null`);
  return r?.n ?? 0;
}

/** Open to-dos in all, for today, and slipped; nudge when it's too much and they haven't been told today. */
export async function openLoad(db: Db, today: string, timeZone: string, mayNudge: boolean): Promise<NonNullable<BrainInput["load"]>> {
  const [r] = await db.query<{ open: number; today: number; slipped: number }>(
    `select count(*)::int as open,
       count(*) filter (where coalesce(due_date, (remind_at at time zone $2)::date) = $1::date)::int as today,
       count(*) filter (where coalesce(due_date, (remind_at at time zone $2)::date) < $1::date)::int as slipped
     from items where deleted_at is null and status in ('active','doing') and not someday
       and type in ('todo','follow_up','reminder','waiting_on')`,
    [today, timeZone],
  );
  const load = { open: r?.open ?? 0, today: r?.today ?? 0, slipped: r?.slipped ?? 0 };
  const heavy = load.today + load.slipped >= HEAVY_TODAY || load.open >= HEAVY_OPEN;
  let nudge = false;
  if (heavy && mayNudge) {
    const [told] = await db.query(`select 1 from captures where (result ->> 'loadNudge') = $1 and undone_at is null limit 1`, [today]);
    nudge = !told;
  }
  return { ...load, nudge };
}

type FindPlaceAction = Extract<BrainAction, { tool: "find_place" }>;

/** One map search for find_place: near the area they named, else near them. Never throws: an error shows on the card. */
async function searchPlaces(
  db: Db, deps: CaptureDeps, query: string, near: string | null, here: LatLng | null, today: string,
): Promise<{ hits: PlaceHit[]; error: string | null }> {
  const finder = deps.places?.finder;
  if (!finder) return { hits: [], error: "Map search isn't set up yet." };
  if (deps.places?.allowSearch && !(await deps.places.allowSearch())) return { hits: [], error: "That's enough map searches for today. Try again tomorrow." };
  try {
    // "Toit" + "Indiranagar" reads better to Google as one query; their own position biases the rest.
    const q = near && !query.toLowerCase().includes(near.toLowerCase()) ? `${query} ${near}` : query;
    const hits = await finder.search(q, near ? null : here, 3);
    await recordUsage(db, "place_search", "google-places", { input: 1, output: 0 }, today);
    return { hits, error: hits.length ? null : "Nothing matched on the map." };
  } catch (e) {
    return { hits: [], error: e instanceof Error ? e.message : String(e) };
  }
}
