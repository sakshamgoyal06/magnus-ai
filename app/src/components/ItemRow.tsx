import { router } from "expo-router";
import React from "react";
import { Pressable, Text, View } from "react-native";
import { doneForToday, whenLabel } from "../lib/logic";
import { TYPE_ICON } from "../lib/icons/pick";
import { font, useTheme } from "../lib/theme";
import type { Item } from "../lib/types";
import { listLabel, listMeta } from "../lib/lists";
import { Icon, Tile, type IconName } from "./Icon";
import { Mono, Muted, Row } from "./ui";

/** The icon for an item: its list's, or its kind's. */
export const itemIcon = (i: Pick<Item, "list" | "type">): IconName => (i.list ? listMeta(i.list).icon : TYPE_ICON[i.type] ?? "note");

export function itemSubtitle(i: Item, now = new Date(), { when: showWhen = true }: { when?: boolean } = {}): string {
  const bits: string[] = [];
  const when = showWhen ? whenLabel(i, now) : null;
  if (doneForToday(i, now)) bits.push("Done today");
  if (when) bits.push(when);
  if (i.list) bits.push(listLabel(i.list));
  if (i.person) bits.push(i.person);
  if (i.place) bits.push(`@ ${i.place}`);
  if (i.progress?.total) bits.push(`${i.progress.current ?? 0}/${i.progress.total}${i.progress.unit ? " " + i.progress.unit : ""}`);
  else if (i.progress?.stage) bits.push(i.progress.stage);
  if (i.status === "paused") bits.push("Paused");
  if (i.status === "doing") bits.push("Doing");
  return bits.join(" · ");
}

/** The width of the time column on Today, so events and things to do share one edge. */
export const TIME_COLUMN = 48;

/** The ring you tap to finish something, in the thing's pillar colour. */
export function Check({ item, onCheck, size = 26, color }: { item: Item; onCheck: () => void; size?: number; color?: string }) {
  const t = useTheme();
  const done = item.status === "done";
  const c = color ?? (item.pillar ? t.pillar[item.pillar] : t.muted);
  return (
    <Pressable onPress={onCheck} hitSlop={12} accessibilityRole="checkbox" accessibilityState={{ checked: done }} accessibilityLabel={`Mark ${item.title} done`}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, borderWidth: 2.5, borderColor: c, backgroundColor: done || pressed ? c : "transparent", alignItems: "center", justifyContent: "center" })}>
      {done ? <Icon name="check" size={size * 0.55} color={t.bg} /> : null}
    </Pressable>
  );
}

/**
 * One line for an item. On the left: the ring if you can finish it here, otherwise its icon on a soft
 * block of its pillar's dye. `time` puts it on Today's timeline, with the clock in its own column.
 * `when={false}` leaves its date out, under a heading that already says it.
 */
export function ItemRow({ item, onCheck, right, time, when = time === undefined }: { item: Item; onCheck?: () => void; right?: React.ReactNode; time?: string; when?: boolean }) {
  const t = useTheme();
  const done = item.status === "done";
  // A repeat done today shows on its next day: no ring, or it reads as still to do.
  if (doneForToday(item, new Date())) onCheck = undefined;
  const sub = itemSubtitle(item, new Date(), { when });
  return (
    <Pressable onPress={() => router.push(`/item/${item.id}`)} accessibilityRole="button"
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 7, opacity: pressed ? 0.6 : 1 })}>
      {time !== undefined ? <Mono style={{ width: TIME_COLUMN }}>{time}</Mono> : null}
      {onCheck ? <View style={{ width: 34, alignItems: "center" }}><Check item={item} onCheck={onCheck} /></View> : <Tile name={itemIcon(item)} pillar={item.pillar} size={34} />}
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={{ fontFamily: font.bodyMedium, fontSize: 16, lineHeight: 22, color: done ? t.muted : t.ink, textDecorationLine: done ? "line-through" : "none" }}>{item.title}</Text>
        {sub ? (
          <Row gap={5}>
            {onCheck ? <Icon name={itemIcon(item)} size={13} color={t.muted} /> : null}
            <Muted numberOfLines={1} style={{ flex: 1 }}>{sub}</Muted>
          </Row>
        ) : null}
      </View>
      {right ? <Row>{right}</Row> : null}
    </Pressable>
  );
}
