import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Alert, Linking, Pressable, View } from "react-native";
import { Icon, Tile } from "../../components/Icon";
import { textLanded, saveText, withWaitingText } from "../../lib/sync";
import { useAutosave } from "../../lib/useAutosave";
import { GmailDraftButton } from "../../components/GmailDraftButton";
import { ItemGoal } from "../../components/ItemGoal";
import { ItemPhotosCard } from "../../components/ItemPhotos";
import { MoveSheet } from "../../components/MoveSheet";
import { PeopleCard } from "../../components/PeopleCard";
import { ItemPlaceRow } from "../../components/PlaceCards";
import { WhenSheet } from "../../components/WhenSheet";
import { listMeta as metaFor, TEMPLATE_TONE } from "../../lib/lists";
import { itemIcon, ItemRow } from "../../components/ItemRow";
import { Body, Button, Card, Chip, Few, Field, Label, Muted, Panel, ProgressBar, Row, Screen, Sheet, TapRow } from "../../components/ui";
import { dropItem, editItem, logProgress, markDone, moveToSomeday, pauseItem, reopenItem, resumeItem, startItem } from "../../lib/actions";
import { api } from "../../lib/api";
import { emit, useTopic } from "../../lib/bus";
import { cachedItem, patchCachedItem, removeCachedItem } from "../../lib/db";
import { askGoogle, cachedGoogle, googleStatus } from "../../lib/google";
import { addDaysYmd, doneForToday, playUrl, whenLabel, ymd } from "../../lib/logic";
import { cancelReminder, scheduleReminder } from "../../lib/notify";
import { comebacksApi, type Repeat, type RepeatEvery } from "../../lib/comebacks";
import { hhmm, pickDateTime } from "../../lib/pickTime";
import { pickFrom, repeatFallsOn, repeatFrom, whenPatch, withWhen } from "../../lib/when";
import { font, PILLAR_LABEL, PILLARS, useTheme, type Tone } from "../../lib/theme";
import { PAUSE_LABEL, TYPE_LABEL, type Item, type PauseReason, type Rating, type ResumeTrigger } from "../../lib/types";

export default function ItemScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  useTopic("items");
  const [item, setItem] = useState<Item | null>(() => cachedItem(id));
  const [children, setChildren] = useState<Item[]>([]);
  const [sheet, setSheet] = useState<null | "pause" | "done" | "when" | "more" | "move">(null);
  const [repeat, setRepeatState] = useState<Repeat | null>(null);

  // The name and Notes save themselves: there's nothing to tap, and going straight back keeps every word.
  const path = `/v1/items/${id}`;
  const words = useAutosave({ title: item?.title ?? "", notes: item?.notes ?? "" }, (p) => {
    const patch: Partial<Pick<Item, "title" | "notes">> = {};
    if (p.title?.trim()) patch.title = p.title.trim();
    if (p.notes !== undefined) patch.notes = p.notes || null;
    const cur = cachedItem(id) ?? item;
    if (!cur || !Object.keys(patch).length) return;
    const next = { ...cur, ...patch };
    patchCachedItem(next); setItem(next);
    return saveText(path, patch);
  }, () => emit("today", "items"));

  const load = useCallback(async () => {
    try {
      await textLanded(path).catch(() => {});
      const r = await api.item(id);
      r.item = withWaitingText(path, r.item);
      patchCachedItem(r.item);
      setItem(r.item); setChildren(r.children);
      setRepeatState((await comebacksApi.repeat(id).catch(() => ({ repeat: null }))).repeat);
    } catch { const c = cachedItem(id); if (c) setItem(c); /* offline: cached copy */ }
  }, [id, path]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const c = cachedItem(id); if (c) setItem(c); }, [id, sheet]);

  if (!item) return <Screen><Header /><Muted>Loading…</Muted></Screen>;

  const listMeta = item.list ? metaFor(item.list) : null;
  const isList = !!item.list;
  const tone: Tone = listMeta ? TEMPLATE_TONE[listMeta.template] : item.pillar ?? "plain";
  const p = item.progress;
  const when = whenLabel(item, new Date());
  const didToday = doneForToday(item, new Date());

  /** Show the change at once (the cache is patched before the server answers), so a slow reply doesn't invite a second tap. */
  async function act(fn: () => Promise<void>) {
    const sent = fn();
    const c = cachedItem(id); if (c) setItem(c);
    await sent; await load(); setSheet(null);
  }

  async function remove() {
    await words.flush(); // Undo brings it back with the last words
    await api.deleteItem(item!.id).catch(() => {});
    removeCachedItem(item!.id);
    void cancelReminder(item!.id);
    emit("items", "today");
    router.back();
    Alert.alert("Deleted", item!.title, [{ text: "Undo", onPress: () => void api.restoreItem(item!.id).then(() => emit("items", "today")) }, { text: "OK" }]);
  }

  /** Set the one date and time (or clear it), here and on the phone's copy first so it shows even with no signal. */
  async function setWhen(at: Date | null) {
    const patch = whenPatch(item!, at, !!repeat);
    const moved = withWhen(item!, patch);
    patchCachedItem(moved); setItem(moved); setSheet(null);
    if (!moved.remind_at || new Date(moved.remind_at).getTime() < Date.now()) void cancelReminder(moved.id);
    else void scheduleReminder(moved);
    await editItem(moved.id, { ...patch });
    // On one of its usual days, the picked time becomes the repeat's time. On another day only this once moves.
    if (at && repeat && repeatFallsOn(repeat, at)) {
      await comebacksApi.setRepeat(moved.id, { every: repeat.every, on: repeat.on ?? null, day_of_month: repeat.day_of_month ?? null, time: hhmm(at) }).catch(() => null);
    }
    await load();
    if (item!.event_start && item!.google_event_id) Alert.alert("Moved here", "The copy in Google Calendar stays where it was. Change it there too.");
  }
  async function pickWhen() {
    const at = await pickDateTime(pickFrom(item!, new Date()));
    if (!at) return;
    if (at.getTime() < Date.now()) { Alert.alert("That time has passed", "Pick a time later than now."); return; }
    await setWhen(at);
  }

  /** Repeat: same day and time as now (or 9:00). The reminder moves to the next time. */
  async function changeRepeat(every: RepeatEvery | null) {
    if (every && every === repeat?.every) { setSheet(null); return; }
    if (!every) {
      const r = await comebacksApi.stopRepeat(item!.id).catch(() => null);
      if (!r) { Alert.alert("Couldn't stop the repeat", "Check your connection and try again."); return; }
    } else {
      const r = await comebacksApi.setRepeat(item!.id, repeatFrom(item!, every, new Date())).catch(() => null);
      if (!r) { Alert.alert("Couldn't set the repeat", "Check your connection and try again."); return; }
      patchCachedItem(r.item); void scheduleReminder(r.item);
      // The due day follows the reminder to its first time.
      const day = r.item.remind_at ? ymd(new Date(r.item.remind_at)) : null;
      if (r.item.due_date && day && day !== r.item.due_date) await editItem(r.item.id, { dueDate: day });
    }
    emit("items", "today");
    await load(); setSheet(null);
  }

  return (
    <Screen header={<Header />}>
      <Row gap={12}><Tile name={itemIcon(item)} tone={tone} kind="solid" size={44} /><Label onPress={() => setSheet("move")}>{[listMeta?.label ?? TYPE_LABEL[item.type] ?? item.type.replace("_", " "), item.pillar ? PILLAR_LABEL[item.pillar] : null, item.status !== "active" ? item.status : null].filter(Boolean).join(" · ")}</Label></Row>
      <Field {...words.box("title")} maxLength={300} accessibilityLabel="Name" multiline style={{ fontSize: 24, lineHeight: 32, fontFamily: font.heading, borderWidth: 0, paddingHorizontal: 0, backgroundColor: "transparent" }} />
      {item.needs_sort || (item.confidence != null && item.confidence < 0.8 && item.routed_by !== "you") ? (
        <Card>
          <Muted>{item.needs_sort ? "Magnus wasn't sure where this goes." : `Magnus guessed ${listMeta?.label ?? TYPE_LABEL[item.type]}.`}</Muted>
          <Row gap={8}>
            <Button small title="Move" onPress={() => setSheet("move")} />
            {!item.needs_sort ? <Button small kind="secondary" title="That's right" onPress={() => void api.confirmItem(item.id).then((i) => { patchCachedItem(i); setItem(i); })} /> : null}
          </Row>
        </Card>
      ) : null}
      <View style={{ gap: 8 }}>
        {didToday ? (
          <Card>
            <Row gap={10}>
              <Icon name="check-circle" size={24} color={t.ink} />
              <Body style={{ flex: 1 }}>Done for today{when ? `. Back ${when.startsWith("Tomorrow") ? when.toLowerCase() : when}` : ""}</Body>
              <Button small kind="ghost" icon="arrow-counter-clockwise" title="Undo" onPress={() => void act(() => reopenItem(item.id))} />
            </Row>
          </Card>
        ) : null}
        {item.status === "active" && !didToday ? (
          <Row gap={8}>
            <Button title={isList ? `Start ${listMeta?.verb.toLowerCase() ?? ""}` : "Start"} kind="secondary" style={{ flex: 1 }} onPress={() => void act(() => startItem(item.id))} />
            <Button icon="check" title="Done" style={{ flex: 1 }} onPress={() => (isList ? setSheet("done") : void act(() => markDone(item)))} />
          </Row>
        ) : null}
        {item.status === "doing" ? (
          <Row gap={8}>
            <Button icon="pause" title="Pause" kind="secondary" style={{ flex: 1 }} onPress={() => setSheet("pause")} />
            <Button icon="check" title="Done" style={{ flex: 1 }} onPress={() => (isList ? setSheet("done") : void act(() => markDone(item)))} />
          </Row>
        ) : null}
        {item.status === "paused" ? <Button title="Resume" onPress={() => void act(() => resumeItem(item.id))} /> : null}
        {item.status === "done" || item.status === "dropped" ? <Button title="Reopen" kind="secondary" onPress={() => void act(() => reopenItem(item.id))} /> : null}
      </View>

      {item.type === "moment" || item.photos?.length ? <ItemPhotosCard item={item} onChange={setItem} /> : null}

      {p && (p.total || p.stage || p.current != null) ? (
        <Panel tone={tone} icon="chart-bar" title="Progress">
          {p.total ? <><Body>{p.current ?? 0} of {p.total}{p.unit ? ` ${p.unit}` : ""}</Body><ProgressBar value={(p.current ?? 0) / p.total} color={t.tone[tone].fg} /></> : null}
          {p.stage ? <Body>{p.stage}</Body> : null}
          <Row gap={8}>
            {[1, 5, 10].map((n) => <Button key={n} small kind="secondary" title={`+${n}`} onPress={() => void act(() => logProgress(item.id, { add: n }))} />)}
          </Row>
        </Panel>
      ) : null}

      <Panel tone="time" icon="calendar-dots" title={`${when ?? "No date"}${item.someday ? " · Someday" : ""}`} right={<Button small kind="secondary" title="Change" onPress={() => setSheet("when")} />}>
        {repeat ? (
          <Row style={{ justifyContent: "space-between" }}>
            <Body style={{ flex: 1 }}>Repeats {repeat.describe}</Body>
            <Button small kind="ghost" title="Stop" onPress={() => void changeRepeat(null)} />
          </Row>
        ) : null}
        {item.person ? <Body>With {item.person}</Body> : null}
        <ItemPlaceRow item={item} />
        {item.status === "paused" ? <Muted>Paused: {item.pause_reason ? PAUSE_LABEL[item.pause_reason] : ""}{item.pause_note ? ` · ${item.pause_note}` : ""}{resumeText(item.resume_trigger)}</Muted> : null}
        {item.fit?.minutes || item.fit?.energy || item.fit?.with ? <Muted>{[item.fit.minutes ? `${item.fit.minutes} min` : null, item.fit.energy ? `${item.fit.energy} energy` : null, item.fit.with ? `with ${item.fit.with}` : null, item.fit.where].filter(Boolean).join(" · ")}</Muted> : null}
        {item.url?.startsWith("lifeos://path/") ? (
          <Button small kind="secondary" icon="path" title="See the whole path" onPress={() => router.push(item.url!.replace("lifeos://", "/") as never)} style={{ alignSelf: "flex-start" }} />
        ) : item.url ? (
          <Pressable onPress={() => void Linking.openURL(item.url!)}><Row><Icon name="arrow-square-out" size={18} color={t.ink} /><Body numberOfLines={1} style={{ textDecorationLine: "underline", flex: 1 }}>{item.source_detail ?? item.url}</Body></Row></Pressable>
        ) : null}
        {item.rating ? <Muted>Rated: {item.rating === "loved" ? "Loved it" : item.rating === "fine" ? "It was fine" : "Not for me"}</Muted> : null}
      </Panel>

      <PeopleCard item={item} />
      <ItemGoal item={item} onChange={() => void load()} />

      {item.list === "watch" || item.list === "songs" ? <YouTubeCard item={item} onChange={(i) => { patchCachedItem(i); setItem(i); emit("items"); }} /> : null}

      <Field label="Notes" {...words.box("notes")} placeholder="Anything to remember" hint={words.hint} multiline />

      {children.length ? (
        <Panel tone={tone} icon="list-checks" title={item.list === "poetry" ? "Lines and drafts" : "Inside"} right={String(children.length)}>
          <Few items={children} max={5}>{(c) => <ItemRow key={c.id} item={c} />}</Few>
        </Panel>
      ) : null}

      {item.original_text && item.original_text !== item.title ? (
        <Panel icon="chat-circle" title="In your words"><Body>{item.original_text}</Body></Panel>
      ) : null}

      <View style={{ gap: 8 }}>
        <TapRow cols={3} taps={[
          ...(item.status === "active" || item.status === "doing" ? [
            { icon: "timer" as const, label: "Focus", onPress: () => router.push({ pathname: "/focus", params: { itemId: item.id } }) },
            ...(item.status === "active" ? [{ icon: "pause" as const, label: "Pause", onPress: () => setSheet("pause") }] : []),
            { icon: "hourglass-medium" as const, label: item.someday ? "Back to active" : "Someday", onPress: () => void act(() => moveToSomeday(item.id, !item.someday)) },
            { icon: "wind" as const, label: "Let go", onPress: () => void act(() => dropItem(item.id)) },
          ] : []),
          { icon: "folder" as const, label: "Move", onPress: () => setSheet("move") },
          { icon: "sliders-horizontal" as const, label: "Pillar, delete", onPress: () => setSheet("more") },
        ]} />
        <GmailDraftButton item={item} onChange={setItem} />
      </View>

      <MoveSheet item={item} open={sheet === "move"} onClose={() => setSheet(null)} onMoved={(i) => setItem(i)} />
      <PauseSheet open={sheet === "pause"} onClose={() => setSheet(null)} person={item.person}
        onPause={(r, note, resume) => void act(() => pauseItem(item.id, r, note, resume))} />
      <Sheet visible={sheet === "done"} onClose={() => setSheet(null)} title="How was it?">
        {([["loved", "Loved it"], ["fine", "It was fine"], ["not_for_me", "Not for me"]] as [Rating, string][]).map(([r, l]) => (
          <Button key={r} kind={r === "loved" ? "primary" : "secondary"} title={l} onPress={() => void act(() => markDone(item, r))} />
        ))}
        <Muted>Ratings shape your Free time picks.</Muted>
      </Sheet>
      <WhenSheet item={item} repeat={repeat} open={sheet === "when"} onClose={() => setSheet(null)}
        onSet={(at) => void setWhen(at)} onPick={() => void pickWhen()} onRepeat={(every) => void changeRepeat(every)} />
      <Sheet visible={sheet === "more"} onClose={() => setSheet(null)} title="More">
        <Label>Pillar</Label>
        <Row style={{ flexWrap: "wrap" }}>
          {PILLARS.map((pl) => <Chip key={pl} icon={pl} label={PILLAR_LABEL[pl]} selected={item.pillar === pl} pillar={pl} onPress={() => void act(() => editItem(item.id, { pillar: pl }))} />)}
        </Row>
        <Button kind="danger" title="Delete" onPress={() => void remove()} />
      </Sheet>
    </Screen>
  );
}

/** Play on YouTube / YT Music, and keep it on the private LifeOS playlist. */
function YouTubeCard({ item, onChange }: { item: Item; onChange: (i: Item) => void }) {
  const music = item.list === "songs";
  const [ytOn, setYtOn] = useState(() => !!cachedGoogle()?.features.youtube);
  const [busy, setBusy] = useState(false);
  const onPlaylist = !!item.youtube_playlist_item_id;
  useEffect(() => { void googleStatus().then((s) => setYtOn(s.connected && !!s.features.youtube)).catch(() => {}); }, []);

  async function toggle() {
    setBusy(true);
    try { onChange(onPlaylist ? await api.removeFromYouTube(item.id) : await api.addToYouTube(item.id)); }
    catch (e) { Alert.alert(music ? "YouTube Music" : "YouTube", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <Panel tone="joy" icon="play" title={music ? "YouTube Music" : "YouTube"}>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        <Button small title={music ? "Play in YT Music" : "Play on YouTube"} onPress={() => void Linking.openURL(playUrl(item))} />
        {ytOn ? <Button small kind="secondary" busy={busy} title={onPlaylist ? "Remove from playlist" : "Add to YouTube playlist"} onPress={() => void toggle()} /> : null}
      </Row>
      {ytOn ? (onPlaylist ? <Muted>On your LifeOS {music ? "Songs" : "Watch"} playlist.</Muted> : null)
        : <Button small kind="ghost" title="Allow YouTube to keep this on a playlist" onPress={() => void askGoogle("youtube").then(setYtOn)} />}
    </Panel>
  );
}

function resumeText(r: ResumeTrigger | null): string {
  if (!r) return "";
  if (r.kind === "date") return ` · back on ${r.on}`;
  if (r.kind === "person") return ` · back when ${r.who} replies`;
  return " · back when the mode ends";
}

function Header() {
  const t = useTheme();
  return (
    <Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
      <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Icon name="arrow-left" size={24} color={t.ink} /></Pressable>
    </Row>
  );
}

function PauseSheet({ open, onClose, onPause, person }: { open: boolean; onClose: () => void; person: string | null; onPause: (r: PauseReason, note?: string, resume?: ResumeTrigger) => void }) {
  const [reason, setReason] = useState<PauseReason>("no_time");
  const [back, setBack] = useState<"week" | "month" | "person" | "none">("week");
  const [who, setWho] = useState(person ?? "");
  const today = ymd(new Date());
  const resume: ResumeTrigger | undefined = back === "week" ? { kind: "date", on: addDaysYmd(today, 7) }
    : back === "month" ? { kind: "date", on: addDaysYmd(today, 30) } : back === "person" && who.trim() ? { kind: "person", who: who.trim() } : undefined;
  return (
    <Sheet visible={open} onClose={onClose} title="Pause, not fail">
      <Label>Why</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {(["no_time", "waiting_on_someone", "not_the_season", "lost_interest", "blocked"] as PauseReason[]).map((r) => <Chip key={r} label={PAUSE_LABEL[r]} selected={reason === r} onPress={() => setReason(r)} />)}
      </Row>
      <Label>Bring it back</Label>
      <Row style={{ flexWrap: "wrap" }}>
        <Chip label="In a week" selected={back === "week"} onPress={() => setBack("week")} />
        <Chip label="In a month" selected={back === "month"} onPress={() => setBack("month")} />
        <Chip label="When someone replies" selected={back === "person"} onPress={() => setBack("person")} />
        <Chip label="I'll resume it" selected={back === "none"} onPress={() => setBack("none")} />
      </Row>
      {back === "person" ? <Field value={who} onChangeText={setWho} placeholder="Who?" /> : null}
      <Button title="Pause" onPress={() => onPause(reason, undefined, resume)} />
    </Sheet>
  );
}
