import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { askTitle, goLine, logVerb, measureText, nextName, spareLine, ticked, type PathView } from "../lib/path";
import { keepView, pathApi } from "../lib/pathApi";
import { font, radius, tabular, useTheme } from "../lib/theme";
import { LogSheet } from "./GoalLog";
import { Icon, type IconName } from "./Icon";
import { Body, Button, Card, H3, Muted, Row } from "./ui";

export const openPath = (p: PathView, ask?: "reached" | "plan" | "change") => {
  keepView(p);
  router.push({ pathname: "/path/[id]", params: { id: p.goal.id, ...(ask ? { ask } : {}) } });
};

/**
 * A locked goal today, with only what needs a tap. On a goal day: the one step, Did it, and the small one that
 * counts. After that, or on a day off, one quiet line. When the plan stops fitting, it asks once to change it.
 */
export function PathCard({ path, today, onChange, own }: { path: PathView; today: string; onChange: (p: PathView) => void; /** On the goal's own page: no title, nothing to open. */ own?: boolean }) {
  const t = useTheme();
  const [busy, setBusy] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);
  const sheet = logging ? <LogSheet path={path} today={today} onClose={() => setLogging(false)} onChange={onChange} /> : null;
  const { pillar } = path.goal;
  const dye = t.dye[pillar];
  const ink = t.onDye;

  async function run(key: string, job: () => Promise<PathView>) {
    setBusy(key);
    void Haptics.selectionAsync();
    try { onChange(await job()); } catch (e) { Alert.alert("That didn't save", e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  const tick = (kind: "step" | "small" | null) => run(kind ?? "undo", async () => (await pathApi.tick(path, kind)) ?? ticked(path, kind));
  const id = path.goal.id;

  if (path.state === "check" || path.state === "plan") {
    const m = path.milestones.find((x) => x.id === path.currentId)!;
    return (
      <Card style={{ gap: 12 }}>
        {own ? null : <Muted>{path.goal.title}</Muted>}
        {path.state === "check"
          ? <><H3>{m.met ? `${measureText(m, path.tracks)}. Did you make it?` : "Every step is done. Did you make it?"}</H3><Body>{m.title}{m.proof ? `. Your sign for it: ${m.proof}` : ""}</Body></>
          : <><H3>Next stretch: {m.title}</H3><Body>Pick the steps from how the last one really went. Two minutes.</Body></>}
        <Row gap={8}>
          {path.state === "check" ? <><Button small title="Yes, made it" onPress={() => openPath(path, "reached")} /><Button small kind="secondary" title="Not yet" busy={busy === "reopen"} onPress={() => (m.met ? void run("reopen", () => pathApi.reopen(id, m.id)) : openPath(path, "plan"))} /></>
            : <Button small title="Plan the steps" onPress={() => openPath(path, "plan")} />}
        </Row>
      </Card>
    );
  }
  const s = path.step;
  if (path.state === "finished" || !s) return null;

  const did = path.today.did;
  if (did.length || !path.today.isGoalDay) {
    const next = path.today.nextDay ? nextName(path.today.nextDay, today) : null;
    return (
      <Card onPress={own ? undefined : () => openPath(path)} style={{ paddingVertical: 14 }}>
        <Row gap={14}>
          <Icon name={did.length ? "check-circle" : pillar} size={28} color={t.pillar[pillar]} />
          <View style={{ flex: 1 }}>
            <H3>{did.length ? `${did[did.length - 1]!.title}${did.length > 1 ? `, and ${did.length - 1} more` : ""}` : path.today.paused ? "Paused for now" : `Day off. ${next ?? "Next"}: ${s.title}`}</H3>
            <Muted>{did.length ? [did.every((d) => d.kind === "small") ? "The small one counts" : "Done", next ? `${next}: ${s.title}` : null].filter(Boolean).join(". ") : path.goal.title}</Muted>
          </View>
          {did.length ? <Button small kind="ghost" title="Undo" busy={busy === "undo"} disabled={!!busy} onPress={() => void tick(null)} />
            : path.today.paused ? null : <Button small kind="secondary" title="Do it today" busy={busy === "step"} disabled={!!busy} onPress={() => void tick("step")} />}
        </Row>
        {did.length && path.canLog ? <Button small kind="secondary" icon="pencil-simple" title={logVerb(path, true)} onPress={() => setLogging(true)} style={{ alignSelf: "flex-start", marginLeft: 42 }} /> : null}
        {sheet}
      </Card>
    );
  }

  const small = path.today.leadSmall && path.small;
  const line = small
    ? [`${path.today.missed} days missed. This gets you going again, and it counts`]
    : [`${s.minutes} min`, goLine(s), path.time];
  return (
    <View style={{ gap: 8 }}>
      <View style={{ backgroundColor: dye, borderRadius: radius, padding: 18, gap: 14, overflow: "hidden" }}>
        <Pressable disabled={own} onPress={() => openPath(path)} accessibilityRole="button" accessibilityLabel={`${path.goal.title}. Today: ${small || s.title}`} style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1, gap: 10 })}>
          <Row gap={8}>
            <Icon name={pillar} size={20} color={ink} />
            <Text numberOfLines={1} style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, lineHeight: 20, color: ink }}>{own ? "Today" : path.goal.title}</Text>
            {own ? null : <Icon name="caret-right" size={16} color={ink} />}
          </Row>
          <View>
            <Text style={{ fontFamily: font.headingBold, fontSize: 24, lineHeight: 31, letterSpacing: -0.3, color: ink }}>{small || s.title}</Text>
            <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 21, color: ink, marginTop: 4, ...tabular }}>{line.filter(Boolean).join(" · ")}</Text>
          </View>
        </Pressable>
        <Row gap={8}>
          <DyeButton title="Did it" icon="check" solid busy={busy === (small ? "small" : "step")} disabled={!!busy} onPress={() => void tick(small ? "small" : "step")} />
          {small ? <DyeButton title="Did the whole step" busy={busy === "step"} disabled={!!busy} onPress={() => void tick("step")} />
            : path.small ? <DyeButton title="Did the small one" busy={busy === "small"} disabled={!!busy} onPress={() => void tick("small")} /> : null}
        </Row>
        {path.canLog ? <Pressable onPress={() => setLogging(true)} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: "row", gap: 8, alignItems: "center", minHeight: 36, opacity: pressed ? 0.6 : 1 })}>
          <Icon name="pencil-simple" size={17} color={ink} />
          <Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 16, color: ink }}>{logVerb(path)}</Text>
          <Icon name="caret-right" size={16} color={ink} />
        </Pressable> : null}
        <Text style={{ fontFamily: font.bodyMedium, fontSize: 14, lineHeight: 19, color: ink }}>
          {small ? `The whole step: ${s.title}` : [path.small ? `Bad day? ${path.small}` : null, own ? null : spareLine(path, today)].filter(Boolean).join(". ")}
        </Text>
      </View>
      {sheet}
      {path.ask ? (
        <Card style={{ gap: 10 }}>
          <H3>{askTitle(path)}</H3>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <Button small title="Change the plan" onPress={() => openPath(path, "change")} />
            <Button small kind="ghost" title="Keep it" busy={busy === "keep"} disabled={!!busy} onPress={() => void run("keep", () => pathApi.keep(id))} />
          </Row>
        </Card>
      ) : null}
    </View>
  );
}

/** A button printed on the pillar's dye: solid ink for the main answer, an outline for the other. */
function DyeButton({ title, icon, solid, onPress, busy, disabled }: { title: string; icon?: IconName; solid?: boolean; onPress: () => void; busy?: boolean; disabled?: boolean }) {
  const t = useTheme();
  const fg = solid ? "#FFFFFF" : t.onDye;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => ({ flex: 1, minHeight: 48, borderRadius: 14, paddingHorizontal: 12, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center",
        backgroundColor: solid ? t.onDye : "transparent", borderWidth: solid ? 0 : 2, borderColor: t.onDye, opacity: busy ? 0.6 : pressed ? 0.8 : 1 })}>
      {icon ? <Icon name={icon} size={18} color={fg} /> : null}
      <Text numberOfLines={1} style={{ fontFamily: font.bodySemi, fontSize: 16, color: fg }}>{title}</Text>
    </Pressable>
  );
}
