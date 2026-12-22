import { router } from "expo-router";
import React, { useState } from "react";
import { Alert } from "react-native";
import { BackBar, Body, Button, Chip, Field, H1, Muted, Notice, Row, Screen } from "../components/ui";
import { Icon } from "../components/Icon";
import { MODE_ICON } from "../lib/icons/pick";
import { api } from "../lib/api";
import { emit } from "../lib/bus";
import { addDaysYmd, ymd } from "../lib/logic";
import { useTheme } from "../lib/theme";
import { MODE_META, type ModeKind } from "../lib/types";

/** Life modes: rough patches pause things instead of failing them, and end on their own. */
export default function Modes() {
  const t = useTheme();
  const [kind, setKind] = useState<ModeKind | null>(null);
  const [days, setDays] = useState(1);
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState(false);

  async function start() {
    if (!kind) return;
    setBusy(true);
    try {
      const endsOn = addDaysYmd(ymd(new Date()), kind === "mvd" ? 0 : days - 1);
      const r = await api.startMode({ kind, endsOn, place: place.trim() || undefined });
      emit("today", "items");
      Alert.alert(r.mode.label, r.pausedIds.length ? `${r.pausedIds.length} item${r.pausedIds.length > 1 ? "s" : ""} paused until ${r.mode.ends_on}. They come back on their own.` : "Nothing needed pausing.");
      router.back();
    } catch (e) {
      Alert.alert("Couldn't start it", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  return (
    <Screen header={<BackBar />}>
      <H1>Pick a mode</H1>
      <Muted>Life happens. A mode pauses what doesn't fit and brings it back when the mode ends. Nothing counts as missed.</Muted>
      {(Object.keys(MODE_META) as ModeKind[]).map((k) => (
        <Notice key={k} icon={MODE_ICON[k]} title={MODE_META[k].label} line={MODE_META[k].blurb} onPress={() => { setKind(k); setDays(MODE_META[k].days); }}
          right={<Icon name={kind === k ? "check-circle" : "circle"} size={24} color={kind === k ? t.ink : t.line} />} />
      ))}
      {kind && kind !== "mvd" ? (
        <>
          <Body>For how long?</Body>
          <Row style={{ flexWrap: "wrap" }}>{[1, 2, 3, 5, 7, 14].map((d) => <Chip key={d} label={`${d} day${d > 1 ? "s" : ""}`} selected={days === d} onPress={() => setDays(d)} />)}</Row>
          {kind === "away" ? <Field value={place} onChangeText={setPlace} placeholder="Where? (optional)" /> : null}
        </>
      ) : null}
      <Button title={kind ? `Start ${MODE_META[kind].label.toLowerCase()}` : "Pick one above"} disabled={!kind} busy={busy} onPress={() => void start()} />
      <Muted>Or just say it: “sick till Sunday”, “Goa from Friday to Tuesday”.</Muted>
    </Screen>
  );
}
