import { router } from "expo-router";
import React from "react";
import { Pressable, View } from "react-native";
import { hhmm } from "../lib/logic";
import { photosOnly } from "../lib/moments";
import { useTheme } from "../lib/theme";
import type { Item } from "../lib/types";
import { Icon } from "./Icon";
import { PhotoStrip } from "./ItemPhotos";
import { Body, Muted, PillarMark, Row } from "./ui";

/** A day's moments, one line each, with their photos. Tap one to edit or delete it. */
export function MomentsOfDay({ items }: { items: Item[] }) {
  const t = useTheme();
  return (
    <View>
      {/* Photos that came with the day's words need no line of their own. */}
      {items.map((m) => photosOnly(m) ? <View key={m.id} style={{ paddingVertical: 8 }}><PhotoStrip item={m} /></View> : (
        <Pressable key={m.id} onPress={() => router.push(`/item/${m.id}`)} accessibilityRole="button" accessibilityLabel={`Moment: ${m.title}`}
          style={({ pressed }) => ({ paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
          <Row gap={12} style={{ alignItems: "flex-start" }}>
            <View style={{ marginTop: 2 }}>{m.pillar ? <PillarMark pillar={m.pillar} size={20} /> : <Icon name="flower" size={20} color={t.tone.mind.fg} />}</View>
            <Body style={{ flex: 1 }} numberOfLines={3}>{m.title}</Body>
            <Muted style={{ marginTop: 2 }}>{hhmm(new Date(m.created_at))}</Muted>
          </Row>
          {m.photos?.length ? <View style={{ marginTop: 8, marginLeft: 32 }}><PhotoStrip item={m} /></View> : null}
        </Pressable>
      ))}
    </View>
  );
}
