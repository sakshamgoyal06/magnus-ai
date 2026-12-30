import React from "react";
import { Pressable, View } from "react-native";
import type { Repeat, RepeatEvery } from "../lib/comebacks";
import { whenLabel } from "../lib/logic";
import { quickWhens } from "../lib/when";
import { useTheme } from "../lib/theme";
import type { Item } from "../lib/types";
import { Icon, type IconName } from "./Icon";
import { Body, Chip, Label, Muted, Row, Sheet } from "./ui";

const EVERY: [RepeatEvery, string][] = [["day", "Every day"], ["weekday", "Weekdays"], ["week", "Every week"], ["month", "Every month"]];

/** One question, a few answers: each says exactly when it will ring, and any of them is the thing's only date. */
export function WhenSheet({ item, repeat, open, onClose, onSet, onPick, onRepeat }: {
  item: Item; repeat: Repeat | null; open: boolean; onClose: () => void;
  onSet: (at: Date | null) => void; onPick: () => void; onRepeat: (every: RepeatEvery | null) => void;
}) {
  const now = new Date();
  const label = whenLabel(item, now);
  const isEvent = !!item.event_start;
  return (
    <Sheet visible={open} onClose={onClose} title={isEvent ? "When is it?" : "Remind me"}>
      <View style={{ gap: 6 }}>
        {isEvent ? null : quickWhens(now).map((q) => (
          <Choice key={q.label} icon={q.label === "Tomorrow" ? "sun" : "moon-stars"} label={q.label}
            right={whenLabel({ due_date: null, event_start: null, remind_at: q.at.toISOString() }, now)!.replace("Tomorrow ", "")} onPress={() => onSet(q.at)} />
        ))}
        <Choice icon="calendar-dots" label="Pick date and time" onPress={onPick} />
        {label && !repeat && !isEvent ? <Choice icon="x" label="No date" onPress={() => onSet(null)} /> : null}
      </View>
      {isEvent ? null : (
        <>
          <Label>Repeat</Label>
          <Row style={{ flexWrap: "wrap" }}>
            {EVERY.map(([every, name]) => <Chip key={every} label={name} selected={repeat?.every === every} onPress={() => onRepeat(every)} />)}
            {repeat ? <Chip label="Don't repeat" onPress={() => onRepeat(null)} /> : null}
          </Row>
        </>
      )}
    </Sheet>
  );
}

function Choice({ icon, label, right, onPress }: { icon: IconName; label: string; right?: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={right ? `${label}, ${right}` : label}
      style={({ pressed }) => ({ minHeight: 52, borderRadius: 14, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: pressed ? t.raised : t.wash })}>
      <Icon name={icon} size={20} color={t.muted} />
      <Body style={{ flex: 1 }}>{label}</Body>
      {right ? <Muted>{right}</Muted> : null}
    </Pressable>
  );
}
