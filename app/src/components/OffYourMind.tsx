import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { useTopic } from "../lib/bus";
import { chatRow } from "../lib/db";
import { undoCapture } from "../lib/sync";
import { headline } from "./ActionCard";
import { Icon, Tile } from "./Icon";
import { itemIcon, itemSubtitle } from "./ItemRow";
import { Body, Button, Muted, Panel, Row } from "./ui";

/** Where the brain dump went, one line each: tap a line to edit it, or undo the lot. */
export function OffYourMind({ clientId }: { clientId: string }) {
  useTopic("chat");
  const [busy, setBusy] = useState(false);
  const mine = chatRow(clientId);
  const answer = chatRow(`${clientId}:r`);
  const cards = answer?.cards ?? [];

  async function undo() {
    if (!answer?.captureId) return;
    setBusy(true);
    try { await undoCapture(answer.id, answer.captureId, cards); }
    catch (e) { Alert.alert("Couldn't undo", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const waiting = mine?.state === "failed" ? "It didn't go through. Your words are in Chat, where you can send them again."
    : mine?.state === "queued" ? "Kept on this phone. Magnus sorts it when you're back online."
    : !answer ? "Magnus is sorting it. You don't have to wait." : null;

  return (
    <Panel tone="mind" icon="brain" title="Off your mind">
      {waiting ? <Muted>{waiting}</Muted> : answer?.undone ? <Muted>Undone. Your words are still in Chat.</Muted> : (
        <>
          {answer?.reply ? <Body>{answer.reply}</Body> : null}
          {cards.filter((c) => c.kind !== "learn").map((c, i) => {
            const item = "item" in c ? c.item : null;
            if (!item) return <Row key={i} gap={12} style={{ minHeight: 44 }}><Icon name="check" size={18} /><Body style={{ flex: 1 }}>{headline(c)}</Body></Row>;
            return (
              <Pressable key={i} onPress={() => router.push(`/item/${item.id}`)} accessibilityRole="button" accessibilityLabel={`Edit ${item.title}`}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, opacity: pressed ? 0.6 : 1 })}>
                <Tile name={itemIcon(item)} pillar={item.pillar} size={34} />
                <View style={{ flex: 1 }}><Body numberOfLines={1}>{item.title}</Body><Muted numberOfLines={1}>{itemSubtitle(item) || headline(c)}</Muted></View>
                <Icon name="pencil-simple" size={16} />
              </Pressable>
            );
          })}
          {cards.length ? <Button small kind="ghost" title={cards.length > 1 ? "Undo all" : "Undo"} busy={busy} onPress={() => void undo()} style={{ alignSelf: "flex-start" }} /> : null}
        </>
      )}
    </Panel>
  );
}
