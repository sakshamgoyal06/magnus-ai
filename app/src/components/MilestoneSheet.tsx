import React, { useState } from "react";
import { View } from "react-native";
import { listMeta } from "../lib/lists";
import { LISTS } from "../lib/types";
import { readNumber, type PMilestone, type PTrack, type TrackKind } from "../lib/path";
import { newId } from "../lib/sync";
import { Button, Chip, Field, Label, Muted, Row, Sheet } from "./ui";

const KINDS: { kind: TrackKind; label: string; unit: string; hint: string }[] = [
  { kind: "count", label: "Things I finish", unit: "books", hint: "Counted from one of your lists" },
  { kind: "best", label: "Most in one go", unit: "rounds", hint: "Your best single day counts" },
  { kind: "total", label: "It adds up", unit: "₹", hint: "Everything you log is added together" },
  { kind: "latest", label: "Latest reading", unit: "kg", hint: "The newest number counts" },
];

/** One milestone: what will be true, how it's known, and whether it runs next to the others. */
export function MilestoneSheet({ m, tracks, last, onSave, onRemove, onClose, extra, goalPillar }: {
  m: PMilestone; tracks: PTrack[]; /** The goal itself: never alongside. */ last?: boolean; goalPillar?: string | null;
  onSave: (m: PMilestone, tracks: PTrack[]) => void; onRemove?: () => void; onClose: () => void; extra?: React.ReactNode;
}) {
  const [x, setX] = useState(m);
  const [at, setAt] = useState(m.measure ? String(m.measure.at) : "");
  const [making, setMaking] = useState<PTrack | null>(null);
  const track = making ?? tracks.find((t) => t.id === x.measure?.track) ?? null;
  const n = readNumber(at);
  const make = (kind: TrackKind) => {
    const k = KINDS.find((y) => y.kind === kind)!;
    setMaking({ id: newId().slice(0, 8), kind, label: "", unit: kind === "latest" && goalPillar !== "health" ? "" : k.unit, list: kind === "count" ? "read" : null, from: null, health: null });
  };
  const known = making ? making.kind !== "count" || !!making.list : true;
  const save = () => {
    const made = making ? { ...making, label: making.label.trim() || (making.kind === "count" ? `${listMeta(making.list!).label} finished` : KINDS.find((k) => k.kind === making.kind)!.label) } : null;
    onSave({ ...x, line: null, measure: track && n != null ? { track: track.id, at: n } : null }, made && n != null ? [...tracks, made] : tracks);
  };
  return (
    <Sheet visible onClose={onClose} title={m.id ? "Change this milestone" : "Add a milestone"}>
      <Field label="What will be true" value={x.title} onChangeText={(title) => setX({ ...x, title })} placeholder="First draft finished" multiline />
      <View style={{ gap: 8 }}>
        <Label>How will you both know?</Label>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          <Chip label="I'll say so" selected={!track} onPress={() => { setMaking(null); setX({ ...x, measure: null }); }} />
          {tracks.map((t) => <Chip key={t.id} label={t.label} selected={!making && x.measure?.track === t.id} onPress={() => { setMaking(null); setX({ ...x, measure: { track: t.id, at: n ?? 0 } }); }} />)}
          {tracks.length < 3 ? <Chip icon="plus" label="A new number" selected={!!making} onPress={() => make("best")} /> : null}
        </Row>
      </View>
      {making ? (
        <>
          <Row gap={8} style={{ flexWrap: "wrap" }}>{KINDS.map((k) => <Chip key={k.kind} label={k.label} selected={making.kind === k.kind} onPress={() => make(k.kind)} />)}</Row>
          <Muted>{KINDS.find((k) => k.kind === making.kind)!.hint}.</Muted>
          {making.kind === "count" ? <Row gap={8} style={{ flexWrap: "wrap" }}>{LISTS.map((l) => <Chip key={l} label={listMeta(l).label} selected={making.list === l} onPress={() => setMaking({ ...making, list: l, unit: UNIT[l] ?? "things" })} />)}</Row> : (
            <Row gap={8} style={{ alignItems: "flex-end" }}>
              <View style={{ flex: 2 }}><Field label="What it is" value={making.label} onChangeText={(label) => setMaking({ ...making, label })} placeholder="Rounds without stopping" /></View>
              <View style={{ flex: 1 }}><Field label="Counted in" value={making.unit} onChangeText={(unit) => setMaking({ ...making, unit })} placeholder="rounds" /></View>
            </Row>
          )}
        </>
      ) : null}
      {track ? <Field label={`Reached at${track.unit ? ` (${track.unit})` : ""}`} value={at} onChangeText={setAt} keyboardType="decimal-pad" placeholder="5" hint={at.trim() && n == null ? "A number, like 5" : "It's marked by itself when you get there."} />
        : <Field label="Your sign for it" value={x.proof ?? ""} onChangeText={(proof) => setX({ ...x, proof })} placeholder="Something you could point at" multiline />}
      {last || (m.steps.length > 0 && !m.side) ? null : (
        <View style={{ gap: 8 }}>
          <Label>When</Label>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <Chip label="In its turn" selected={!x.side} onPress={() => setX({ ...x, side: false, sessions: Math.max(4, x.sessions) })} />
            <Chip label="Alongside the others" selected={!!x.side} onPress={() => setX({ ...x, side: true })} />
          </Row>
          {x.side ? <Muted>It has no daily step. It moves from what you log, or when you say so.</Muted> : null}
        </View>
      )}
      {x.steps.length || x.side ? null : (
        <View style={{ gap: 8 }}>
          <Label>How much work is it?</Label>
          <Row gap={8} style={{ flexWrap: "wrap" }}>{[...new Set([4, 8, 12, 20, 30, x.sessions])].filter((v) => v > 0).sort((a, b) => a - b).map((v) => <Chip key={v} label={`${v} sittings`} selected={x.sessions === v} onPress={() => setX({ ...x, sessions: v })} />)}</Row>
        </View>
      )}
      <Button title="Save" disabled={!x.title.trim() || !known || (!!track && n == null)} onPress={save} />
      {extra}
      {onRemove ? <Button kind="ghost" icon="trash" title="Remove it" onPress={onRemove} /> : null}
    </Sheet>
  );
}
const UNIT: Record<string, string> = { read: "books", poetry: "poems", stories: "stories", watch: "films", songs: "songs", travel: "places", food: "dishes", ideas: "ideas", wishlist: "things" };
