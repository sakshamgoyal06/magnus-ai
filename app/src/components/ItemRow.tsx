import { router } from "expo-router";
import React from "react";
import { Pressable, Text, View } from "react-native";
import { whenLabel } from "../lib/logic";
import { font, useTheme } from "../lib/theme";
import type { Item } from "../lib/types";
import { LIST_META } from "../lib/types";
import { Muted, PillarDot, Row } from "./ui";

export function itemSubtitle(i: Item, now = new Date()): string {
  const bits: string[] = [];
  const when = whenLabel(i, now);
  if (when) bits.push(when);
  if (i.list) bits.push(LIST_META[i.list].label);
  if (i.person) bits.push(i.person);
  if (i.place) bits.push(`@ ${i.place}`);
  if (i.progress?.total) bits.push(`${i.progress.current ?? 0}/${i.progress.total}${i.progress.unit ? " " + i.progress.unit : ""}`);
  else if (i.progress?.stage) bits.push(i.progress.stage);
  if (i.status === "paused") bits.push("Paused");
  if (i.status === "doing") bits.push("Doing");
  return bits.join(" · ");
}

/** One line for an item: pillar dot, title, a quiet subtitle, and an optional check to mark it done. */
export function ItemRow({ item, onCheck, right }: { item: Item; onCheck?: () => void; right?: React.ReactNode }) {
  const t = useTheme();
  const done = item.status === "done";
  const sub = itemSubtitle(item);
  return (
    <Pressable onPress={() => router.push(`/item/${item.id}`)} accessibilityRole="button"
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, opacity: pressed ? 0.7 : 1 })}>
      {onCheck ? (
        <Pressable onPress={onCheck} hitSlop={10} accessibilityRole="checkbox" accessibilityState={{ checked: done }} accessibilityLabel={`Mark ${item.title} done`}
          style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: item.pillar ? t.pillar[item.pillar] : t.muted,
            backgroundColor: done ? (item.pillar ? t.pillar[item.pillar] : t.muted) : "transparent", alignItems: "center", justifyContent: "center" }}>
          {done ? <Text style={{ color: "#fff", fontSize: 12 }}>✓</Text> : null}
        </Pressable>
      ) : <PillarDot pillar={item.pillar} />}
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={2} style={{ fontFamily: font.bodyMedium, fontSize: 15, color: done ? t.muted : t.ink, textDecorationLine: done ? "line-through" : "none" }}>{item.title}</Text>
        {sub ? <Muted numberOfLines={1}>{sub}</Muted> : null}
      </View>
      {right ? <Row>{right}</Row> : null}
    </Pressable>
  );
}
