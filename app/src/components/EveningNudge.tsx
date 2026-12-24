import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { eveningNudge, setEveningNudge } from "../lib/day";
import { clockLabel, type EveningNudge } from "../lib/evening";
import { hhmm, pickTime } from "../lib/pickTime";
import { useTheme } from "../lib/theme";
import { Tile } from "./Icon";
import { Card, H3, Muted, Row, Toggle } from "./ui";

/** When the evening nudge rings. Tap the time to change it. */
export function EveningNudgeCard() {
  const t = useTheme();
  const [n, setN] = useState(eveningNudge);
  const save = (next: EveningNudge) => { setN(next); void setEveningNudge(next); };
  async function change() {
    const [h, m] = n.time.split(":").map(Number);
    const at = await pickTime(new Date(2026, 0, 1, h, m));
    if (at) save({ on: true, time: hhmm(at) });
  }
  return (
    <Card>
      <Row gap={14}>
        <Pressable onPress={() => void change()} accessibilityRole="button" accessibilityLabel={`Evening nudge at ${clockLabel(n.time)}. Change the time`} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 14 }}>
          <Tile name="bell" size={44} />
          <View style={{ flex: 1 }}>
            <H3 color={n.on ? t.ink : t.muted}>{n.on ? `Every evening at ${clockLabel(n.time)}` : "Evening nudge is off"}</H3>
            <Muted>To journal and close the day. Tap to change the time.</Muted>
          </View>
        </Pressable>
        <Toggle label="Evening nudge" value={n.on} onValueChange={(on) => save({ ...n, on })} />
      </Row>
    </Card>
  );
}
