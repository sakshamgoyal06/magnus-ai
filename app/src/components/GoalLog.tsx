import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { getKv, setKv } from "../lib/db";
import {
  canCatchUp, dayName, justReached, logAmount, logShape, num, oneOf, readNumber, ticked, trackLine, withUnit, type GoalItem, type GoalLog, type HistoryDay, type PathView,
} from "../lib/path";
import { pathApi, type LogBody } from "../lib/pathApi";
import { font, tabular, useTheme } from "../lib/theme";
import { Icon } from "./Icon";
import { Body, Button, Chip, Few, Field, H3, Label, Muted, Row, Sheet } from "./ui";

/** What was typed stays on the phone until it's saved, so closing the sheet by mistake loses nothing. */
const keptAt = (goalId: string, what: string) => `goal.${what}.${goalId}`;
const failed = (e: unknown) => Alert.alert("That didn't save", e instanceof Error ? e.message : String(e));
const LATER = "You're offline, so it's kept on this phone and sent when you're back.";

/** Says it out loud when what was logged reached a milestone, with a way to say not yet. */
export function sayReached(before: PathView, after: PathView, onChange: (p: PathView) => void) {
  const m = justReached(before, after).at(-1);
  if (!m) return;
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  const next = after.milestones.find((x) => x.id === after.currentId);
  Alert.alert(`Milestone reached: ${m.title}`, next ? `Next stop: ${next.title}.` : undefined, [
    { text: "Not yet", style: "cancel", onPress: () => void pathApi.reopen(after.goal.id, m.id).then(onChange).catch(failed) }, { text: "Good" },
  ]);
}

type Counts = "step" | "small" | null;

/** What they did: a line of the poem, pages of the book, a number, or a few words. It can tick the day's step too. */
export function LogSheet({ path, today, day = today, onClose, onChange }: { path: PathView; today: string; day?: string; onClose: () => void; onChange: (p: PathView) => void }) {
  const t = useTheme();
  const shape = logShape(path);
  const id = path.goal.id;
  const on = path.history?.find((h) => h.day === day);
  const did = day === today ? path.today.did.length : on?.did.length ?? 0;
  const canTick = !did && path.state === "step";
  const [note, setNote] = useState(() => getKv<string>(keptAt(id, "note")) ?? "");
  const [amount, setAmount] = useState("");
  const [trackId, setTrackId] = useState<string | null>(shape.kind === "number" ? shape.numbers[0]!.id : null);
  const books = [...(path.working ?? []).map((w) => ({ id: w.id, title: w.title, progress: w.progress })), ...(path.waiting ?? []).map((w) => ({ id: w.id, title: w.title, progress: null as GoalItem["progress"] }))];
  const [itemId, setItemId] = useState<string | null>(shape.kind === "pick" ? books[0]?.id ?? null : null);
  const [all, setAll] = useState(false);
  const [counts, setCounts] = useState<Counts>(canTick ? (path.today.leadSmall && path.small && day === today ? "small" : "step") : null);
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  useEffect(() => { setKv(keptAt(id, "note"), note || null); }, [id, note]);

  const track = shape.numbers.find((x) => x.id === trackId) ?? null;
  const book = books.find((b) => b.id === itemId) ?? null;
  const draft = shape.kind === "write" ? path.working?.at(-1) ?? null : null;
  const n = readNumber(amount);
  const wrong = !!amount.trim() && n == null;
  // A weigh-in isn't a workout: only what they did ticks the step by default.
  const pick = (x: string | null) => { setTrackId(x); if (canTick && shape.numbers.find((y) => y.id === x)?.kind === "latest") setCounts(null); };

  const body: LogBody = { note: note.trim() || null, amount: n, trackId: track?.id ?? null, itemId: shape.kind === "pick" ? itemId : null, day, tick: counts, had: did };
  async function save() {
    setBusy(true);
    try {
      const after = await pathApi.log(id, body);
      setKv(keptAt(id, "note"), null); setNote("");
      onChange(after ?? (counts && day === today ? ticked(path, counts) : path));
      onClose();
      if (after) sayReached(path, after, onChange); else Alert.alert("Saved", LATER);
    } catch (e) { failed(e); } finally { setBusy(false); }
  }
  if (finishing) {
    return <FinishSheet path={path} today={today} day={day} item={shape.kind === "pick" ? (book ? { id: book.id, title: book.title, notes: null } : null) : draft}
      extra={shape.kind === "write" ? note : ""} first={shape.kind !== "write" && (n != null || note.trim()) ? body : undefined} onClose={() => setFinishing(false)} onChange={(p) => { onChange(p); onClose(); }} />;
  }
  return (
    <Sheet visible onClose={onClose} title={day === today ? "What did you do?" : `What did you do on ${dayName(day, today)}?`}>
      {shape.kind === "write" ? (
        <>
          {draft?.notes ? (
            <View style={{ backgroundColor: t.raised, borderRadius: 14, padding: 14, gap: 4 }}>
              <Label>So far</Label>
              <Text style={{ fontFamily: font.body, fontSize: 16, lineHeight: 25, color: t.ink }}>{draft.notes.split("\n").slice(-6).join("\n")}</Text>
            </View>
          ) : null}
          <Field label={draft?.notes ? "Next line" : "Your line"} value={note} onChangeText={setNote} placeholder="Just as it came to you" multiline autoFocus style={{ minHeight: 96, textAlignVertical: "top", fontSize: 18, lineHeight: 27 }} />
        </>
      ) : null}

      {shape.kind === "pick" ? (
        <>
          <Label>Which one</Label>
          {books.length ? (
            <Row gap={8} style={{ flexWrap: "wrap" }}>
              {(all ? books : books.slice(0, 5)).map((b) => <Chip key={b.id} label={b.title} selected={itemId === b.id} onPress={() => setItemId(itemId === b.id ? null : b.id)} />)}
              {books.length > 5 && !all ? <Chip label={`${books.length - 5} more`} onPress={() => setAll(true)} /> : null}
            </Row>
          ) : <Muted>Nothing on that list yet. Say what you did below, or save one you've finished.</Muted>}
          {book ? <Field label={`How many ${book.progress?.unit ?? "pages"}`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="20"
            hint={wrong ? "A number, like 20" : book.progress?.current != null ? `You're at ${num(book.progress.current)}${book.progress.total ? ` of ${num(book.progress.total)}` : ""}` : undefined} /> : null}
        </>
      ) : null}

      {shape.numbers.length ? (
        <>
          {shape.numbers.length > 1 || shape.kind !== "number" ? (
            <Row gap={8} style={{ flexWrap: "wrap" }}>{shape.numbers.map((x) => <Chip key={x.id} label={x.label} selected={trackId === x.id} onPress={() => pick(trackId === x.id ? null : x.id)} />)}</Row>
          ) : null}
          {track && shape.kind !== "pick" ? <Field label={track.label} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder={track.unit || "How many"} hint={wrong ? "A number, like 2.5" : lastOf(track)} /> : null}
        </>
      ) : null}
      {shape.kind !== "write" ? <Field label="A few words, if you like" value={note} onChangeText={setNote} placeholder="How it went" multiline /> : null}

      {canTick ? (
        <View style={{ gap: 8 }}>
          <Label>Counts as</Label>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <Chip label="The step" selected={counts === "step"} onPress={() => setCounts("step")} />
            {path.small ? <Chip label="The small one" selected={counts === "small"} onPress={() => setCounts("small")} /> : null}
            <Chip label="Just keep it" selected={counts === null} onPress={() => setCounts(null)} />
          </Row>
        </View>
      ) : null}
      <Button title="Save" busy={busy} disabled={wrong || (!note.trim() && n == null && !counts && !(shape.kind === "pick" && itemId))} onPress={() => void save()} />
      {shape.list ? <Button kind="secondary" icon="check-circle" title={shape.kind === "write" ? `This ${oneOf(shape.list.unit)} is finished` : book ? "I finished it" : `I finished another ${oneOf(shape.list.unit)}`} disabled={busy} onPress={() => setFinishing(true)} /> : null}
    </Sheet>
  );
}
const lastOf = (x: { kind: string; value?: number | null; unit: string }) => (x.value == null ? undefined : `${x.kind === "best" ? "Best so far" : x.kind === "total" ? "So far" : "Last time"}: ${withUnit(x.value, x.unit)}`);

/** A finished poem with all its words, or a finished book. It lives on its list from here, open to edit any time. */
export function FinishSheet({ path, today, day = today, item, extra = "", first, onClose, onChange }: {
  path: PathView; today: string; day?: string; item: { id: string; title: string; notes: string | null } | null; /** A last line typed but not saved yet. */ extra?: string; /** Pages and words typed on the way here: saved before it's finished. */ first?: LogBody;
  onClose: () => void; onChange: (p: PathView) => void;
}) {
  const shape = logShape(path);
  const writing = shape.kind === "write";
  const one = oneOf(shape.list?.unit ?? "one");
  const id = path.goal.id;
  const key = keptAt(id, `finish.${item?.id ?? "new"}`);
  const from = item?.notes ?? "";
  // Only while the lines underneath are the same: ones added since must never be written over by an older copy.
  const kept = useRef(((k) => (k && k.from === from ? k : null))(getKv<{ title: string; text: string; from: string }>(key))).current;
  const last = extra.trim();
  const sent = useRef(false);
  const [title, setTitle] = useState(kept?.title ?? item?.title ?? "");
  const [text, setText] = useState(() => { const was = kept?.text ?? from; return [was, last && !was.split("\n").includes(last) ? last : ""].filter(Boolean).join("\n"); });
  const [rating, setRating] = useState<"loved" | "fine" | "not_for_me" | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setKv(key, { title, text, from }); }, [key, title, text, from]);
  async function save() {
    setBusy(true);
    try {
      if (first && !sent.current) { await pathApi.log(id, first); sent.current = true; setKv(keptAt(id, "note"), null); }
      const r = await pathApi.finish(id, { itemId: item?.id ?? null, title: title.trim() || null, ...(writing ? { text: text.trim() || null } : {}), rating, day, tick: true });
      setKv(key, null); if (last) setKv(keptAt(id, "note"), null);
      onChange(r?.path ?? path); onClose();
      if (!r) Alert.alert("Saved", LATER);
      else { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); sayReached(path, r.path, onChange); }
    } catch (e) { failed(e); } finally { setBusy(false); }
  }
  return (
    <Sheet visible onClose={onClose} title={item || writing ? "Finished. Well done" : `Another finished ${one}`}>
      <Field label="Its name" value={title} onChangeText={setTitle} placeholder={writing ? "The first line works too" : `Which ${one}?`} />
      {writing ? <Field label={`The whole ${one}`} value={text} onChangeText={setText} placeholder="Write or paste it here, line by line" multiline style={{ minHeight: 220, textAlignVertical: "top", fontSize: 17, lineHeight: 27 }} hint="You can open and change it any time." />
        : <Row gap={8} style={{ flexWrap: "wrap" }}>{([["loved", "Loved it"], ["fine", "It was fine"], ["not_for_me", "Not for me"]] as const).map(([r, l]) => <Chip key={r} label={l} selected={rating === r} onPress={() => setRating(rating === r ? null : r)} />)}</Row>}
      <Button title="Save it" icon="check" busy={busy} disabled={!title.trim() && !text.trim()} onPress={() => void save()} />
    </Sheet>
  );
}

/** The numbers the goal moves by. */
export function Numbers({ path }: { path: PathView }) {
  const t = useTheme();
  const tracks = path.tracks ?? [];
  if (!tracks.length) return null;
  return (
    <Row gap={10} style={{ flexWrap: "wrap", alignItems: "stretch" }}>
      {tracks.map((x) => {
        const l = trackLine(x);
        return (
          <View key={x.id} accessible accessibilityLabel={`${x.label}: ${l.big} ${l.small}`} style={{ flexGrow: 1, flexBasis: "45%", backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.line, borderRadius: 18, padding: 14, gap: 2 }}>
            <Muted>{x.label}</Muted>
            <Text style={{ fontFamily: font.headingBold, fontSize: 28, lineHeight: 34, color: t.ink, ...tabular }}>{l.big}<Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: t.muted }}> {l.small}</Text></Text>
            {x.health ? <Muted>From Magnus Health</Muted> : null}
          </View>
        );
      })}
    </Row>
  );
}

/** Finished and half-finished things. Each opens like any item on its list, to read or change. */
export function Results({ path, today, onFinish, live }: { path: PathView; today: string; onFinish: (item: GoalItem | null) => void; live: boolean }) {
  const t = useTheme();
  const { list } = logShape(path);
  if (!list) return null;
  const done = path.results ?? [], going = path.working ?? [];
  const row = (x: GoalItem) => (
    <Row key={x.id} gap={10} style={{ minHeight: 52 }}>
      <Pressable onPress={() => router.push(`/item/${x.id}`)} accessibilityRole="button" accessibilityLabel={`${x.title}. Open it to read or change it`} style={({ pressed }) => ({ flex: 1, flexDirection: "row", gap: 12, alignItems: "center", paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
        <Icon name={x.status === "done" ? "check-circle" : "pencil-simple"} size={22} color={x.status === "done" ? t.pillar[path.goal.pillar] : t.muted} />
        <View style={{ flex: 1 }}>
          <Body numberOfLines={1}>{x.title}</Body>
          <Muted numberOfLines={1}>{x.status === "done" ? (x.on ? `Finished ${dayName(localDay(x.on), today)}` : "Finished") : x.progress?.total ? `${num(x.progress.current ?? 0)} of ${num(x.progress.total)}${x.progress.unit ? ` ${x.progress.unit}` : ""}` : "On it now"}</Muted>
        </View>
        {x.status === "done" ? <Icon name="caret-right" size={16} color={t.muted} /> : null}
      </Pressable>
      {x.status !== "done" && live ? <Button small kind="secondary" title="It's finished" onPress={() => onFinish(x)} /> : null}
    </Row>
  );
  return (
    <View style={{ gap: 2 }}>
      {going.map(row)}
      {done.length ? <Few items={done} max={6}>{row}</Few> : null}
      {!done.length && !going.length ? <Muted>Nothing yet. The first one you finish shows here, to read and change whenever you like.</Muted> : null}
      {live ? <Button small kind="ghost" icon="plus" title={`Add a finished ${oneOf(list.unit)}`} onPress={() => onFinish(null)} style={{ alignSelf: "flex-start", marginTop: 6 }} /> : null}
    </View>
  );
}
const localDay = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** Day by day, newest first: what was done, what wasn't, and what was logged. */
export function History({ path, today, onCatchUp, onEdit }: { path: PathView; today: string; onCatchUp?: (day: string) => void; onEdit?: (l: GoalLog) => void }) {
  const t = useTheme();
  const c = t.pillar[path.goal.pillar];
  const days = (path.history ?? []).filter((h) => h.state !== "ahead" || h.logs.length || h.finished.length);
  if (!days.length) return <Muted>Your days show here from the first one on.</Muted>;
  return (
    <Few items={days} max={7}>
      {(h: HistoryDay, i) => {
        const done = h.state === "step" || h.state === "small";
        return (
          <Row key={h.day} gap={12} style={{ alignItems: "flex-start", paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderColor: t.line }}>
            <View style={{ width: 22, height: 24, alignItems: "center", justifyContent: "center" }}>
              {done ? <Icon name="check-circle" size={22} color={c} /> : h.state === "missed" ? <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: t.muted }} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.line }} />}
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Row gap={8} style={{ minHeight: 24 }}>
                <Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 16, lineHeight: 22, color: done ? t.ink : t.muted }}>{dayName(h.day, today)}</Text>
                {canCatchUp(h, today) && onCatchUp ? <Button small kind="secondary" title="I did it" onPress={() => onCatchUp(h.day)} /> : null}
              </Row>
              <Muted>{h.did.length ? `${h.did.join(", ")}${h.state === "small" ? " (the small one)" : ""}` : h.state === "missed" ? "Not done" : h.state === "ahead" ? "Still open" : "Day off"}</Muted>
              {h.logs.map((l) => (
                <Pressable key={l.id} disabled={!onEdit} onPress={() => onEdit?.(l)} accessibilityRole="button" accessibilityLabel={`${[logAmount(l, path.tracks), l.note].filter(Boolean).join(", ")}. Tap to change it`} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, minHeight: 32, justifyContent: "center" })}>
                  <Body>{[logAmount(l, path.tracks), l.note, l.item_title && l.note !== l.item_title && !l.note ? l.item_title : null].filter(Boolean).join(" · ")}</Body>
                  {l.source === "health" ? <Muted>From Magnus Health</Muted> : l.source === "journal" ? <Muted>From your journal</Muted> : null}
                </Pressable>
              ))}
              {h.finished.map((f) => <Pressable key={f.id} onPress={() => router.push(`/item/${f.id}`)} accessibilityRole="button" style={{ minHeight: 32, justifyContent: "center" }}><H3>Finished: {f.title}</H3></Pressable>)}
            </View>
          </Row>
        );
      }}
    </Few>
  );
}

/** Change one log, or take it out. */
export function EditLogSheet({ path, log, onClose, onChange }: { path: PathView; log: GoalLog; onClose: () => void; onChange: (p: PathView) => void }) {
  const [note, setNote] = useState(log.note ?? "");
  const [amount, setAmount] = useState(log.amount == null ? "" : String(log.amount));
  const [busy, setBusy] = useState(false);
  const n = readNumber(amount);
  const run = async (job: () => Promise<PathView>) => { setBusy(true); try { onChange(await job()); onClose(); } catch (e) { failed(e); } finally { setBusy(false); } };
  const track = path.tracks?.find((x) => x.id === log.track_id);
  return (
    <Sheet visible onClose={onClose} title="Change this">
      {log.amount != null ? <Field label={track?.label ?? "How many"} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" /> : null}
      <Field label="Words" value={note} onChangeText={setNote} multiline />
      <Button title="Save" busy={busy} disabled={log.amount != null && n == null} onPress={() => void run(() => pathApi.editLog(path.goal.id, log.id, { note: note.trim() || null, ...(log.amount != null ? { amount: n } : {}) }))} />
      {log.item_id ? <Button kind="secondary" title={`Open ${log.item_title ?? "it"}`} onPress={() => { onClose(); router.push(`/item/${log.item_id}`); }} /> : null}
      <Button kind="ghost" icon="trash" title="Take it out" disabled={busy} onPress={() => void run(() => pathApi.removeLog(path.goal.id, log.id))} />
    </Sheet>
  );
}
