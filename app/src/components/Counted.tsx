import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { localEntryById, uncountEntry } from "../lib/journal";
import { font, useTheme } from "../lib/theme";
import type { Counted } from "../lib/weekBook";
import { Icon } from "./Icon";
import { Label, Muted, PillarMark, Row } from "./ui";

/** What Magnus counted from your words: routines ticked, to-dos done, pages read. Tap one to edit it, or undo it. */
export function CountedCard({ entryId, counted }: { entryId: string; counted: Counted[] }) {
  const t = useTheme();
  const [busy, setBusy] = useState<string | null>(null);
  const [mine, setMine] = useState<Counted[] | null>(null);
  // A chat message keeps the card as it was sent; the entry on the phone knows what has been undone since.
  const shown = mine ?? localEntryById(entryId)?.view?.entry.structured?.counted ?? counted;
  if (!shown.length) return null;

  async function undo(c: Counted) {
    setBusy(c.id);
    try { setMine((await uncountEntry(entryId, c.id)).counted); }
    catch (e) { Alert.alert("Couldn't undo", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  return (
    <View style={{ gap: 2 }}>
      <Label>Counted from what you wrote</Label>
      {shown.map((c) => (
        <Row key={c.id} gap={10} style={{ minHeight: 44 }}>
          <Pressable disabled={!c.itemId || c.undone} onPress={() => router.push(`/item/${c.itemId}`)} accessibilityRole="button" accessibilityLabel={`Counted ${c.line ? `${c.line} of ` : ""}${c.title}. Open it to edit.`}
            style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, opacity: pressed ? 0.6 : c.undone ? 0.5 : 1 })}>
            {c.pillar ? <PillarMark pillar={c.pillar} size={20} /> : <Icon name="check-circle" size={20} color={t.ink} />}
            <Text numberOfLines={2} style={{ flexShrink: 1, fontFamily: font.bodySemi, fontSize: 16, lineHeight: 22, color: t.ink, textDecorationLine: c.undone ? "line-through" : "none" }}>{c.title}</Text>
            {c.line ? <Muted>{c.line}</Muted> : null}
          </Pressable>
          {c.undone ? <Muted>Undone</Muted> : (
            <Pressable onPress={() => void undo(c)} disabled={busy != null} hitSlop={4} accessibilityRole="button" accessibilityLabel={`Undo ${c.title}`}
              style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 6, opacity: pressed || busy === c.id ? 0.5 : 1 })}>
              <Icon name="arrow-counter-clockwise" size={15} color={t.ink} />
              <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }}>Undo</Text>
            </Pressable>
          )}
        </Row>
      ))}
    </View>
  );
}
