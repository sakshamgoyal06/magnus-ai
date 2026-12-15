import { randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";
import type { PhotoStore } from "./boardPhotos.js";
import { addDays } from "./time.js";
import type { Pillar } from "./types.js";

/** At most this many cards per pillar on the board, so it stays a choice, not a scrapbook. */
export const PER_PILLAR = 3;
/** Signed picture links last this long; the app asks for the board again well before. */
export const LINK_SECONDS = 6 * 60 * 60;

export type CardState = "board" | "later" | "came_true" | "let_go";

export interface Woop {
  obstacle?: string | null;
  plan?: string | null;
  /** What they typed or said, kept as they said it (Hindi stays Hindi). */
  obstacleWords?: string | null;
  planWords?: string | null;
}

export interface CardRow {
  id: string; client_id: string; goal_id: string | null; pillar: Pillar; title: string; was_goal: string | null;
  image_path: string | null; woop: Woop; state: CardState; came_true_kind: "came_true" | "close_enough" | null;
  came_true_at: string | null; last_shown_on: string | null; shown_count: number; answered_on: string | null;
  skips_in_row: number; hidden_until: string | null; last_tap_at: string | null; last_step: string | null;
  last_step_on: string | null; overdue_asked_at: string | null; created_at: string; updated_at: string;
}

interface GoalBits {
  goal_title: string | null; goal_status: string | null; goal_due: string | null; goal_measure: string | null;
  goal_current: number | null; goal_target: number | null; goal_unit: string | null;
}

export interface CardView extends CardRow {
  imageUrl: string | null;
  goal: { id: string; title: string; status: string; due_date: string | null; measure: string | null; current: number | null; target: number | null; unit: string | null } | null;
  /** The goal is done but the card is still up: the app offers the Came true moment. */
  goalDone: boolean;
  /** The goal's date passed and we haven't asked what now yet. */
  overdue: boolean;
  /** Skipped, or never answered the two questions. */
  needsPlan: boolean;
}

export class BoardError extends Error {
  constructor(message: string, public status = 400, public extra: Record<string, unknown> = {}) { super(message); }
}

const COLS = `c.*, g.title as goal_title, g.status as goal_status, g.due_date::text as goal_due, g.measure as goal_measure,
  g.current as goal_current, g.target as goal_target, g.unit as goal_unit`;

/** False until board.sql has been run on this database. */
export async function boardReady(db: Db): Promise<boolean> {
  const [t] = await db.query<{ ok: boolean }>(`select to_regclass('public.board_cards') is not null as ok`);
  return !!t?.ok;
}

function view(r: CardRow & GoalBits, links: Record<string, string>, today: string): CardView {
  const { goal_title, goal_status, goal_due, goal_measure, goal_current, goal_target, goal_unit, ...card } = r;
  const goal = card.goal_id && goal_title
    ? { id: card.goal_id, title: goal_title, status: goal_status!, due_date: goal_due, measure: goal_measure, current: goal_current, target: goal_target, unit: goal_unit }
    : null;
  const woop = (card.woop ?? {}) as Woop;
  return {
    ...card,
    woop,
    imageUrl: card.image_path ? links[card.image_path] ?? null : null,
    goal,
    goalDone: card.state === "board" && goal?.status === "done",
    overdue: card.state === "board" && !!goal && (goal.status === "focus" || goal.status === "waiting")
      && !!goal.due_date && goal.due_date < today && !card.overdue_asked_at,
    needsPlan: !woop.plan,
  };
}

async function views(db: Db, photos: PhotoStore | null, rows: (CardRow & GoalBits)[], today: string): Promise<CardView[]> {
  const paths = rows.map((r) => r.image_path).filter((p): p is string => !!p);
  let links: Record<string, string> = {};
  if (photos && paths.length) {
    try { links = await photos.sign(paths, LINK_SECONDS); } catch { links = {}; }
  }
  return rows.map((r) => view(r, links, today));
}

async function rowsWhere(db: Db, where: string, params: unknown[] = []) {
  return db.query<CardRow & GoalBits>(
    `select ${COLS} from board_cards c left join goals g on g.id = c.goal_id where ${where} order by c.created_at`, params,
  );
}

async function one(db: Db, id: string): Promise<CardRow> {
  const [c] = await db.query<CardRow>(`select * from board_cards where id = $1`, [id]);
  if (!c) throw new BoardError("Card not found", 404);
  return c;
}

export async function getCard(db: Db, photos: PhotoStore | null, id: string, today: string): Promise<CardView> {
  const rows = await rowsWhere(db, `c.id = $1`, [id]);
  if (!rows.length) throw new BoardError("Card not found", 404);
  return (await views(db, photos, rows, today))[0]!;
}

/**
 * A dropped goal's card stays, as a dream: it keeps its picture and plan and remembers what the goal was.
 * Done lazily when the board is read, so nothing in Goals had to change.
 */
export async function dreamsFromDroppedGoals(db: Db): Promise<void> {
  await db.query(
    `update board_cards c set was_goal = coalesce(c.was_goal, g.title), goal_id = null, updated_at = now()
     from goals g where g.id = c.goal_id and g.status = 'dropped' and c.state in ('board', 'later')`,
  );
}

export interface Board {
  cards: CardView[];
  later: CardView[];
  cameTrue: CardView[];
  letGo: CardView[];
  perPillar: number;
  photosReady: boolean;
}

export async function getBoard(db: Db, photos: PhotoStore | null, today: string): Promise<Board> {
  await dreamsFromDroppedGoals(db);
  const all = await views(db, photos, await rowsWhere(db, `true`), today);
  const by = (s: CardState) => all.filter((c) => c.state === s);
  return {
    cards: by("board"),
    later: by("later"),
    cameTrue: by("came_true").sort((a, b) => (b.came_true_at ?? "").localeCompare(a.came_true_at ?? "")),
    letGo: by("let_go"),
    perPillar: PER_PILLAR,
    photosReady: !!photos,
  };
}

async function onBoard(db: Db, pillar: Pillar, except?: string) {
  return db.query<CardRow>(
    `select * from board_cards where state = 'board' and pillar = $1 and ($2::uuid is null or id <> $2) order by created_at`,
    [pillar, except ?? null],
  );
}

/** Throw 409 with the pillar's cards when it's full, so the app can offer Swap or Later. */
async function roomFor(db: Db, pillar: Pillar, opts: { except?: string; swapOutId?: string | null }) {
  const cards = await onBoard(db, pillar, opts.except);
  if (opts.swapOutId) {
    const out = cards.find((c) => c.id === opts.swapOutId);
    if (!out) throw new BoardError("That card isn't on this pillar any more", 409);
    await db.query(`update board_cards set state = 'later', updated_at = now() where id = $1`, [out.id]);
    return;
  }
  if (cards.length >= PER_PILLAR) {
    throw new BoardError(`${pillar[0]!.toUpperCase()}${pillar.slice(1)} is full`, 409, {
      full: true, pillar, cards: cards.map((c) => ({ id: c.id, title: c.title })),
    });
  }
}

export interface Picture { data: Buffer; mimeType: string }

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

async function storePicture(photos: PhotoStore | null, userId: string, cardId: string, pic: Picture | null): Promise<string | null> {
  if (!pic) return null;
  if (!photos) throw new BoardError("Pictures aren't set up on the server yet", 503);
  const path = `${userId}/${cardId}-${randomUUID().slice(0, 8)}.${EXT[pic.mimeType] ?? "jpg"}`;
  await photos.put(path, pic.data, pic.mimeType);
  return path;
}

export interface NewCard {
  clientId: string;
  goalId?: string | null;
  pillar?: Pillar | null;
  title?: string | null;
  woop?: Woop | null;
  /** Where it goes: on the board (default) or straight to the Later shelf. */
  placement?: "board" | "later";
  /** When the pillar is full: this card moves to Later to make room. */
  swapOutId?: string | null;
}

export async function addCard(
  db: Db, photos: PhotoStore | null, userId: string, input: NewCard, pic: Picture | null, today: string,
): Promise<CardView> {
  const [seen] = await db.query<{ id: string }>(`select id from board_cards where client_id = $1`, [input.clientId]);
  if (seen) return getCard(db, photos, seen.id, today);

  let pillar = input.pillar ?? null;
  let title = input.title?.trim() || null;
  if (input.goalId) {
    const [g] = await db.query<{ pillar: Pillar; title: string; status: string }>(`select pillar, title, status from goals where id = $1`, [input.goalId]);
    if (!g) throw new BoardError("Goal not found", 404);
    pillar = g.pillar;
    title = title ?? g.title;
  }
  if (!pillar) throw new BoardError("Pick a pillar for this dream");
  if (!title) throw new BoardError("Give this dream a name");

  const placement = input.placement ?? "board";
  if (placement === "board") await roomFor(db, pillar, { swapOutId: input.swapOutId });

  const id = randomUUID();
  const path = await storePicture(photos, userId, id, pic);
  try {
    await db.query(
      `insert into board_cards (id, client_id, goal_id, pillar, title, image_path, woop, state)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [id, input.clientId, input.goalId ?? null, pillar, title, path, cleanWoop(input.woop ?? {}), placement],
    );
  } catch (e) {
    if (path && photos) await photos.remove([path]).catch(() => {});
    throw e;
  }
  return getCard(db, photos, id, today);
}

/** As JSON text, like every other jsonb parameter (see db.ts). */
function cleanWoop(w: Woop): string {
  const t = (s: string | null | undefined) => (s == null ? null : s.trim().slice(0, 300) || null);
  return JSON.stringify({ obstacle: t(w.obstacle), plan: t(w.plan), obstacleWords: t(w.obstacleWords), planWords: t(w.planWords) });
}

export interface CardPatch {
  title?: string;
  goalId?: string | null;
  pillar?: Pillar;
  woop?: Woop;
  state?: "board" | "later";
  swapOutId?: string | null;
}

export async function updateCard(db: Db, photos: PhotoStore | null, id: string, p: CardPatch, today: string): Promise<CardView> {
  const c = await one(db, id);
  let pillar = p.pillar ?? c.pillar;
  let goalId = p.goalId === undefined ? c.goal_id : p.goalId;
  let wasGoal = c.was_goal;
  if (p.goalId) {
    const [g] = await db.query<{ pillar: Pillar }>(`select pillar from goals where id = $1`, [p.goalId]);
    if (!g) throw new BoardError("Goal not found", 404);
    pillar = g.pillar; // the card moves with its goal
    wasGoal = null;
  }
  const state = p.state ?? c.state;
  if (state === "board" && (c.state !== "board" || pillar !== c.pillar)) {
    await roomFor(db, pillar, { except: id, swapOutId: p.swapOutId });
  }
  const woop = cleanWoop(p.woop ? { ...(c.woop ?? {}), ...p.woop } : c.woop ?? {});
  await db.query(
    `update board_cards set title = $2, goal_id = $3, pillar = $4, woop = $5::jsonb, state = $6, was_goal = $7, updated_at = now() where id = $1`,
    [id, p.title?.trim() || c.title, goalId, pillar, woop, state, wasGoal],
  );
  return getCard(db, photos, id, today);
}

export async function replacePicture(
  db: Db, photos: PhotoStore | null, userId: string, id: string, pic: Picture, today: string,
): Promise<CardView> {
  const c = await one(db, id);
  const path = await storePicture(photos, userId, id, pic);
  await db.query(`update board_cards set image_path = $2, updated_at = now() where id = $1`, [id, path]);
  if (c.image_path && photos) await photos.remove([c.image_path]).catch(() => {});
  return getCard(db, photos, id, today);
}

/** Deleting a card removes its picture from storage too. The goal and its journal lines stay. */
export async function deleteCard(db: Db, photos: PhotoStore | null, id: string): Promise<void> {
  const c = await one(db, id);
  if (c.image_path) {
    if (!photos) throw new BoardError("Pictures aren't set up on the server, so this one can't be removed yet", 503);
    await photos.remove([c.image_path]);
  }
  await db.query(`delete from board_cards where id = $1`, [id]);
}

/** Every picture this person has, for deleting their account. */
export async function removeAllPictures(db: Db, photos: PhotoStore | null): Promise<void> {
  if (!photos || !(await boardReady(db))) return;
  const rows = await db.query<{ image_path: string }>(`select image_path from board_cards where image_path is not null`);
  if (rows.length) await photos.remove(rows.map((r) => r.image_path));
}

export async function cameTrue(db: Db, photos: PhotoStore | null, id: string, kind: "came_true" | "close_enough", today: string): Promise<CardView> {
  const c = await one(db, id);
  if (c.state === "came_true") {
    await db.query(`update board_cards set came_true_kind = $2, updated_at = now() where id = $1`, [id, kind]);
  } else {
    await db.query(
      `update board_cards set state = 'came_true', came_true_kind = $2, came_true_at = now(), updated_at = now() where id = $1`, [id, kind],
    );
  }
  return getCard(db, photos, id, today);
}

/** Came true by mistake: back on the board, even if the pillar filled up meanwhile. */
export async function undoCameTrue(db: Db, photos: PhotoStore | null, id: string, today: string): Promise<CardView> {
  const c = await one(db, id);
  if (c.state !== "came_true") throw new BoardError("This card isn't in Came true", 409);
  await db.query(
    `update board_cards set state = 'board', came_true_kind = null, came_true_at = null, updated_at = now() where id = $1`, [id],
  );
  return getCard(db, photos, id, today);
}

// ---------- Today: one card a day ----------

/**
 * Which card goes on Today. It stays the same all day once shown; the next day it rotates, least
 * recently shown first (focus goals before others). A card skipped twice in a row rests a week; a
 * card nobody has tapped in three weeks comes up at most weekly. Once you answer, nothing more today.
 */
export function pickToday(cards: CardRow[], today: string, focusGoalIds: string[]): CardRow | null {
  const up = cards.filter((c) => c.state === "board");
  if (up.some((c) => c.answered_on === today)) return null;
  const shown = up.find((c) => c.last_shown_on === today);
  if (shown) return shown;
  const weekAgo = addDays(today, -7);
  const threeWeeksAgo = addDays(today, -21);
  const eligible = up.filter((c) => {
    if (c.hidden_until && c.hidden_until > today) return false;
    const ignored = c.shown_count >= 3 && (!c.last_tap_at || c.last_tap_at.slice(0, 10) < threeWeeksAgo);
    if (ignored && c.last_shown_on && c.last_shown_on > weekAgo) return false;
    return true;
  });
  const focus = new Set(focusGoalIds);
  eligible.sort((a, b) =>
    (a.last_shown_on ?? "").localeCompare(b.last_shown_on ?? "")
    || Number(!!b.goal_id && focus.has(b.goal_id)) - Number(!!a.goal_id && focus.has(a.goal_id))
    || a.created_at.localeCompare(b.created_at));
  return eligible[0] ?? null;
}

export async function todayCard(db: Db, photos: PhotoStore | null, today: string): Promise<CardView | null> {
  // Minimum viable day: no board card.
  const [mvd] = await db.query(
    `select 1 from modes where ended_at is null and kind = 'mvd' and starts_on <= $1 and ends_on >= $1 limit 1`, [today],
  );
  if (mvd) return null;
  await dreamsFromDroppedGoals(db);
  const cards = await db.query<CardRow>(`select * from board_cards where state = 'board'`);
  const focus = (await db.query<{ id: string }>(`select id from goals where status = 'focus'`)).map((g) => g.id);
  const pick = pickToday(cards, today, focus);
  if (!pick) return null;
  if (pick.last_shown_on !== today) {
    await db.query(`update board_cards set last_shown_on = $2, shown_count = shown_count + 1 where id = $1`, [pick.id, today]);
  }
  return getCard(db, photos, pick.id, today);
}

export async function answerToday(
  db: Db, photos: PhotoStore | null, id: string, a: { action: "did" | "not_today"; step?: string | null }, today: string,
): Promise<CardView> {
  const c = await one(db, id);
  if (a.action === "did") {
    await db.query(
      `update board_cards set answered_on = $2, skips_in_row = 0, last_tap_at = now(), last_step = $3, last_step_on = $2, updated_at = now() where id = $1`,
      [id, today, a.step?.trim().slice(0, 300) || "Did a step"],
    );
  } else {
    const skips = c.skips_in_row + 1;
    await db.query(
      `update board_cards set answered_on = $2, skips_in_row = $3, hidden_until = $4, last_tap_at = now(), updated_at = now() where id = $1`,
      [id, today, skips >= 2 ? 0 : skips, skips >= 2 ? addDays(today, 7) : c.hidden_until],
    );
  }
  return getCard(db, photos, id, today);
}

// ---------- the goal's date passed ----------

export type OverdueAnswer =
  | { action: "push"; dueDate: string }
  | { action: "change_plan" }
  | { action: "let_go"; note?: string | null }
  | { action: "not_now" };

/** Asked once: whatever the answer, we don't ask again for this date. */
export async function answerOverdue(db: Db, photos: PhotoStore | null, id: string, a: OverdueAnswer, today: string): Promise<CardView> {
  const c = await one(db, id);
  if (a.action === "push") {
    if (!c.goal_id) throw new BoardError("This card has no goal to move");
    if (a.dueDate <= today) throw new BoardError("Pick a date after today");
    await db.query(`update goals set due_date = $2, updated_at = now() where id = $1`, [c.goal_id, a.dueDate]);
    // A new date: ask again if that one passes too.
    await db.query(`update board_cards set overdue_asked_at = null, updated_at = now() where id = $1`, [id]);
    return getCard(db, photos, id, today);
  }
  if (a.action === "let_go") {
    if (c.goal_id) {
      const [g] = await db.query<{ title: string; pillar: string }>(
        `update goals set status = 'dropped', updated_at = now() where id = $1 and status in ('focus','waiting') returning title, pillar`, [c.goal_id],
      );
      // Same record a dropped goal gets in Goals: a decision worth keeping, with its note.
      if (g) {
        await db.query(
          `insert into items (type, title, notes, pillar, source, goal_id) values ('decision', $1, $2, $3, 'app', $4)`,
          [`Dropped goal: ${g.title}`, a.note?.trim() || "Let go from the Board", g.pillar, c.goal_id],
        );
      }
    }
    await db.query(`update board_cards set state = 'let_go', overdue_asked_at = now(), updated_at = now() where id = $1`, [id]);
    return getCard(db, photos, id, today);
  }
  await db.query(`update board_cards set overdue_asked_at = now(), updated_at = now() where id = $1`, [id]);
  return getCard(db, photos, id, today);
}
