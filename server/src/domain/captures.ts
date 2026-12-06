import { recordUsage } from "./usage.js";
import type { Brain, BrainAction, BrainStream, SaveItem } from "../ai/brain.js";
import type { Transcriber } from "../ai/transcribe.js";
import type { Db } from "../db/db.js";
import { changeStatus, createItem, findDuplicate, getItem, logProgress, softDelete } from "./items.js";
import { activeMode, endMode, MODE_RULES, startMode } from "./modes.js";
import { resumeForPerson } from "./resume.js";
import { todayMood } from "./journal.js";
import { chatContext } from "./chatContext.js";
import { moneyContext } from "./money.js";
import { editSpend, getSpend, logSpend, restoreSpend, setSpendDeleted, type Spend } from "./spends.js";
import { describeNow, localDate } from "./time.js";
import { LIST_PILLAR, type Item, type ListName } from "./types.js";

export interface CaptureInput {
  clientId: string;
  kind: "text" | "voice" | "photo" | "share";
  text?: string | null;
  audio?: { data: Buffer; mimeType: string } | null;
  images?: { data: Buffer; mimeType: string }[];
  sharedUrl?: string | null;
  sharedApp?: string | null;
  capturedAt?: string | null;
}

/** One action card in the app. Edit opens the item; Undo reverses the whole capture. */
export type Card =
  | { kind: "saved"; item: Item }
  | { kind: "duplicate"; item: Item; existing: Item }
  | { kind: "updated"; item: Item; action: string }
  | { kind: "mode"; mode: { id: string; kind: string; ends_on: string; label: string }; pausedCount: number }
  | { kind: "moment_fallback"; item: Item }
  | {
      kind: "spend"; spend: Spend; outcome: "added" | "merged" | "possible_duplicate" | "edited" | "deleted";
      /** merged: what the bank said vs what they said, and which bank */
      bankAmount?: number; saidAmount?: number; sender?: string | null;
      /** possible_duplicate: the earlier spend it may be the same as */
      duplicateOf?: Spend | null;
    };

interface UndoStep {
  op: "delete" | "restore_state" | "end_mode" | "spend_delete" | "spend_restore" | "spend_undelete";
  id: string;
  state?: Partial<Item>;
  spend?: Spend;
  evidenceId?: string | null;
}

export interface CaptureResult {
  captureId: string;
  status: "processed" | "failed";
  transcript: string | null;
  reply: string | null;
  cards: Card[];
  error?: string;
}

export interface CaptureDeps {
  db: Db;
  brain: Brain;
  transcriber: Transcriber | null;
  timeZone: string;
  now?: () => Date;
}

/**
 * The capture pipeline. Idempotent on clientId: the app's offline queue may send the same
 * capture again, and the second call returns the first call's cards without saving twice.
 * A capture that Claude can't place is still saved, as a moment with the original words.
 */
export async function processCapture(deps: CaptureDeps, input: CaptureInput, stream?: BrainStream | null): Promise<CaptureResult> {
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

  const [capture] = existing
    ? await db.query<{ id: string }>(`update captures set attempts = attempts + 1 where id = $1 returning id`, [existing.id])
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
  const mode = await activeMode(db, today);
  const openItems = await db.query<{ id: string; title: string; type: string; list: string | null; status: string }>(
    `select id, title, type, list, status from items where deleted_at is null and status in ('active','doing','paused')
     order by updated_at desc limit 150`,
  );
  const seeds = await db.query<{ title: string }>(
    `select title from items where list = 'poetry' and parent_id is null and deleted_at is null order by updated_at desc limit 40`,
  );

  let actions: BrainAction[] = [];
  let reply: string | null = null;
  let modelInfo: { model: string | null; usage: unknown } = { model: null, usage: null };
  try {
    const out = await deps.brain.process({
      text: words,
      images: (input.images ?? []).map((i) => ({ mediaType: i.mimeType as "image/jpeg", base64: i.data.toString("base64") })),
      sharedUrl: input.sharedUrl ?? null,
      sharedApp: input.sharedApp ?? null,
      now: describeNow(now, deps.timeZone),
      today,
      timeZone: deps.timeZone,
      activeMode: mode ? `${MODE_RULES[mode.kind].label} until ${mode.ends_on}` : null,
      openItems,
      poemSeeds: seeds.map((s) => s.title),
      mood: await todayMood(db, today),
      via: input.kind,
      context: await chatContext(db, { today, timeZone: deps.timeZone, excludeCaptureId: capture.id }),
      money: await moneyContext(db, today, deps.timeZone).catch(() => null),
      stream: stream ?? null,
    });
    actions = out.actions;
    reply = out.reply;
    modelInfo = { model: out.model ?? null, usage: out.usage ?? null };
    await recordUsage(db, "capture", out.model, out.usage, today);
  } catch (err) {
    // Claude unreachable: keep the capture as a failed attempt so the app retries it later.
    const message = err instanceof Error ? err.message : String(err);
    await db.query(`update captures set status = 'failed', error = $2 where id = $1`, [capture.id, message]);
    return { captureId: capture.id, status: "failed", transcript, reply: null, cards: [], error: message };
  }

  const source = input.kind === "share" ? "share" : input.kind;
  const cards: Card[] = [];
  const undo: UndoStep[] = [];
  const groupIds = new Map<string, string>();
  // Only real goals can be linked; a made-up id is dropped, the item is still saved.
  const goalIds = new Set(
    actions.some((a) => a.tool === "save_item" && a.input.goal_id)
      ? (await db.query<{ id: string }>(`select id from goals`)).map((g) => g.id)
      : [],
  );

  await db.transaction(async (tx) => {
    for (const action of actions) {
      if (action.tool === "save_item") {
        const a = action.input;
        const dup = await findDuplicate(tx, { type: a.type, list: a.list, title: a.title });
        if (dup) {
          const kept = await saveFromAction(tx, a, capture.id, source, input, groupIds, goalIds);
          // Saved anyway but shown as a duplicate card: Undo removes it, keeping the original.
          undo.push({ op: "delete", id: kept.id });
          cards.push({ kind: "duplicate", item: kept, existing: dup });
          continue;
        }
        const item = await saveFromAction(tx, a, capture.id, source, input, groupIds, goalIds);
        undo.push({ op: "delete", id: item.id });
        cards.push({ kind: "saved", item });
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
          } else {
            after = await changeStatus(tx, before.id, { action: a.action, note: a.note ?? undefined } as never);
          }
          undo.push({ op: "restore_state", id: before.id, state: before });
          cards.push({ kind: "updated", item: after, action: a.action });
        } catch {
          // An impossible change (e.g. resume an active item) is skipped, not an error for the person.
        }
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
      } else if (action.tool === "set_mode") {
        const a = action.input;
        const r = await startMode(tx, today, a.kind, { endsOn: a.ends_on ?? undefined, place: a.place ?? undefined });
        undo.push({ op: "end_mode", id: r.mode.id });
        cards.push({
          kind: "mode",
          mode: { id: r.mode.id, kind: r.mode.kind, ends_on: r.mode.ends_on, label: MODE_RULES[r.mode.kind].label },
          pausedCount: r.pausedIds.length,
        });
      }
    }

    // Nothing filed and nothing answered (rare: Magnus talks by default). Typed or spoken words stay in
    // Chat as they are; a photo or link with no answer is kept as a moment so it isn't lost.
    if (!cards.length && !reply && !words && (input.images?.length || input.sharedUrl)) {
      const item = await createItem(tx, {
        type: "moment", title: (words ?? input.sharedUrl ?? "Photo").slice(0, 120), originalText: words,
        url: input.sharedUrl ?? null, source, captureId: capture.id,
      });
      undo.push({ op: "delete", id: item.id });
      cards.push({ kind: "moment_fallback", item });
    }

    if (!cards.length && !reply) reply = NO_ANSWER;

    // "Aman sent the deck" should bring back items paused until Aman replies.
    for (const c of cards) if (c.kind === "updated" && c.item.person) await resumeForPerson(tx, c.item.person);

    await tx.query(
      `update captures set status = 'processed', reply = $2, result = $3::jsonb, error = null where id = $1`,
      [capture.id, reply, JSON.stringify({ cards, undo, ...modelInfo })],
    );
  });

  return { captureId: capture.id, status: "processed", transcript, reply, cards };
}

const NO_ANSWER = "I didn't catch what to do with that. Say it another way, or start with \"note\" if you want me to keep it.";

async function saveFromAction(
  db: Db, a: SaveItem, captureId: string, source: "text" | "voice" | "photo" | "share",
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
  const list = (a.type === "idea" ? "ideas" : a.list) as ListName | null;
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
    pillar: a.pillar ?? (list ? LIST_PILLAR[list] : null),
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

export async function undoCapture(db: Db, captureId: string, timeZone: string, now = new Date()): Promise<boolean> {
  const [cap] = await db.query<{ result: { undo: UndoStep[] } | null; undone_at: string | null }>(
    `select result, undone_at from captures where id = $1`, [captureId],
  );
  if (!cap?.result?.undo || cap.undone_at) return false;
  const today = localDate(now, timeZone);
  await db.transaction(async (tx) => {
    for (const step of [...cap.result!.undo].reverse()) {
      if (step.op === "delete") await softDelete(tx, step.id);
      else if (step.op === "spend_delete") await setSpendDeleted(tx, step.id, true);
      else if (step.op === "spend_undelete") await setSpendDeleted(tx, step.id, false);
      else if (step.op === "spend_restore" && step.spend) {
        await restoreSpend(tx, step.spend, step.evidenceId);
      }
      else if (step.op === "end_mode") await endMode(tx, step.id, today);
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
      }
    }
    await tx.query(`update captures set undone_at = now() where id = $1`, [captureId]);
  });
  return true;
}
