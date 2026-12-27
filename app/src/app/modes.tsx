import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { BackBar, Body, Button, Card, Chip, Divider, Field, H1, H2, Label, Muted, Notice, Row, Screen } from "../components/ui";
import { Icon, Tile } from "../components/Icon";
import { api, type ModePreviewItem } from "../lib/api";
import { useCached } from "../lib/hooks";
import { MODE_ICON } from "../lib/icons/pick";
import { addDaysYmd, ymd } from "../lib/logic";
import { followMode } from "../lib/modes";
import { modeLine, modeTitle, shortDay } from "../lib/modeText";
import { pickDate } from "../lib/pickTime";
import { useTheme } from "../lib/theme";
import { MODE_META, type Mode, type ModeKind } from "../lib/types";

const dateOf = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y!, m! - 1, d!); };
const SHOWN = 6;

/**
 * Modes: vacation, sick and the rest. Pick one, say which days, see what pauses and what still comes up,
 * and tap anything to change its side. It ends on its own and nothing counts as missed.
 */
export default function Modes() {
  const t = useTheme();
  const today = ymd(new Date());
  const now = useCached<{ mode: Mode | null; next?: Mode | null }>("modes", () => api.activeMode(), ["today"]);
  const [kind, setKind] = useState<ModeKind | null>(null);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ pauses: ModePreviewItem[]; stays: ModePreviewItem[] } | null>(null);
  /** Things moved to the other side by hand. */
  const [flipped, setFlipped] = useState<string[]>([]);

  useEffect(() => {
    if (!kind) return;
    let live = true;
    setPreview(null);
    void api.previewMode({ kind, startsOn: from, endsOn: to }).then((p) => { if (live) setPreview(p); }).catch(() => {});
    return () => { live = false; };
  }, [kind, from, to]);

  function choose(k: ModeKind) {
    setKind(k); setFlipped([]); setFrom(today); setTo(addDaysYmd(today, MODE_META[k].days - 1));
  }
  async function pick(which: "from" | "to") {
    const d = await pickDate(dateOf(which === "from" ? from : to));
    if (!d) return;
    const day = ymd(d) < today ? today : ymd(d);
    if (which === "to") { setTo(day < from ? from : day); return; }
    // Moving the start keeps the length.
    const length = Math.round((dateOf(to).getTime() - dateOf(from).getTime()) / 86_400_000);
    setFrom(day); setTo(addDaysYmd(day, length));
  }

  const flip = (id: string) => setFlipped((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));
  const pauses = [...(preview?.pauses.filter((i) => !flipped.includes(i.id)) ?? []), ...(preview?.stays.filter((i) => flipped.includes(i.id)) ?? [])];
  const stays = [...(preview?.stays.filter((i) => !flipped.includes(i.id)) ?? []), ...(preview?.pauses.filter((i) => flipped.includes(i.id)) ?? [])];

  async function start() {
    if (!kind) return;
    setBusy("start");
    try {
      await api.startMode({
        kind, startsOn: from, endsOn: to, place: kind === "away" ? place.trim() || undefined : undefined,
        keep: preview?.pauses.filter((i) => flipped.includes(i.id)).map((i) => i.id),
        hold: preview?.stays.filter((i) => flipped.includes(i.id)).map((i) => i.id),
      });
      void followMode();
      router.back();
    } catch (e) {
      Alert.alert("Couldn't start it", e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  }
  async function end(m: Mode) {
    setBusy(m.id);
    try { await api.endMode(m.id); await followMode(); }
    catch (e) { Alert.alert("Couldn't end it", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  const on = now.data?.mode ?? null;
  const next = now.data?.next ?? null;

  return (
    <Screen header={<BackBar />}>
      <H1>Modes</H1>
      <Muted>For days that aren't ordinary. A mode pauses what doesn't fit and brings it back when it ends. Nothing counts as missed.</Muted>

      {on ? (
        <Notice icon={MODE_ICON[on.kind]} title={modeTitle(on, today)} line={modeLine(on.kind, 0)}
          right={<Button small kind="secondary" title="End now" busy={busy === on.id} onPress={() => void end(on)} />} />
      ) : null}
      {next ? (
        <Notice icon={MODE_ICON[next.kind]} title={modeTitle(next, today)} line={next.place ? `${next.place}. Starts on its own.` : "Starts on its own."}
          right={<Button small kind="secondary" title="Cancel" busy={busy === next.id} onPress={() => void end(next)} />} />
      ) : null}

      <H2>{on || next ? "Switch to" : "Pick one"}</H2>
      <Card style={{ gap: 0, paddingVertical: 6 }}>
        {(Object.keys(MODE_META) as ModeKind[]).map((k, i) => (
          <React.Fragment key={k}>
            {i ? <Divider /> : null}
            <Pressable onPress={() => choose(k)} accessibilityRole="radio" accessibilityState={{ checked: kind === k }}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 12, opacity: pressed ? 0.6 : 1 })}>
              <Tile name={MODE_ICON[k]} size={40} />
              <View style={{ flex: 1 }}><Body>{MODE_META[k].label}</Body><Muted>{MODE_META[k].blurb}</Muted></View>
              <Icon name={kind === k ? "check-circle" : "circle"} size={24} color={kind === k ? t.ink : t.line} />
            </Pressable>
          </React.Fragment>
        ))}
      </Card>

      {kind && kind !== "mvd" ? (
        <>
          <H2>Which days?</H2>
          <Row style={{ flexWrap: "wrap" }}>
            <Chip icon="calendar-dots" label={`From ${from === today ? "today" : shortDay(from)}`} onPress={() => void pick("from")} />
            <Chip icon="calendar-dots" label={`Till ${to === today ? "tonight" : shortDay(to)}`} onPress={() => void pick("to")} />
          </Row>
          {kind === "away" ? <Field value={place} onChangeText={setPlace} placeholder="Where? (optional)" /> : null}
        </>
      ) : null}

      {kind && kind !== "mvd" && preview ? (
        <>
          <Side title={pauses.length ? `Pauses (${pauses.length})` : "Nothing needs pausing"} hint="Tap one to keep it on." items={pauses} icon="pause" onTap={flip} />
          <Side title={stays.length ? `Still comes up (${stays.length})` : ""} hint="Medicines, bills and reminders with a time stay on. Tap one to pause it too." items={stays} icon="bell" onTap={flip} />
        </>
      ) : null}

      <Button title={!kind ? "Pick one above" : from > today ? `Plan ${MODE_META[kind].label.toLowerCase()}` : `Start ${MODE_META[kind].label.toLowerCase()}`}
        disabled={!kind} busy={busy === "start"} onPress={() => void start()} />
      <Muted>Or tell Magnus: “sick till Sunday”, “Goa from Friday to Tuesday”, “I'm back”.</Muted>
    </Screen>
  );
}

/** One side of the preview: a few lines, the rest behind "more". */
function Side({ title, hint, items, icon, onTap }: { title: string; hint: string; items: ModePreviewItem[]; icon: "pause" | "bell"; onTap: (id: string) => void }) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  if (!title) return null;
  const shown = all ? items : items.slice(0, SHOWN);
  return (
    <Card style={{ gap: 4 }}>
      <Label>{title}</Label>
      {items.length ? <Muted>{hint}</Muted> : null}
      {shown.map((i) => (
        <Pressable key={i.id} onPress={() => onTap(i.id)} accessibilityRole="button" accessibilityLabel={`${i.title}. ${icon === "pause" ? "Keep it on" : "Pause it"}`}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
          <Icon name={i.routine ? "repeat" : icon} size={20} color={t.muted} />
          <Body style={{ flex: 1 }} numberOfLines={1}>{i.title}</Body>
          {i.due ? <Muted>{shortDay(i.due)}</Muted> : null}
        </Pressable>
      ))}
      {items.length > shown.length ? <Button small kind="ghost" title={`${items.length - shown.length} more`} onPress={() => setAll(true)} /> : null}
    </Card>
  );
}
