import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { Icon, Tile } from "./Icon";
import { useTopic } from "../lib/bus";
import { chatRow } from "../lib/db";
import { undoCapture } from "../lib/sync";
import { font, useTheme } from "../lib/theme";
import { headline } from "./ActionCard";
import { itemIcon } from "./ItemRow";
import { Muted, Row } from "./ui";

/** How long a finished receipt stays up. A reply to read stays a little longer. */
const SHOW_MS = 6_000;
const SHOW_REPLY_MS = 10_000;

/**
 * A small receipt over the capture bar after you send from Today or Lists: what Magnus filed, with
 * Edit and Undo, so you stay where you were instead of being thrown into Chat. Tap it to open Chat.
 */
export function CaptureReceipt({ clientId, onClose }: { clientId: string; onClose: () => void }) {
  const t = useTheme();
  useTopic("chat");
  const [busy, setBusy] = useState(false);
  const mine = chatRow(clientId);
  const answer = chatRow(`${clientId}:r`);
  const cards = answer?.cards ?? [];
  // What Magnus would like to know isn't something he filed: it gets its own line, and waits in Chat.
  const filed = cards.filter((c) => c.kind !== "learn");
  const asks = cards.length > filed.length;
  const sent = mine?.state === "sent" && !!answer;
  const failed = mine?.state === "failed" || mine?.state === "stopped";

  useEffect(() => {
    if (!sent && !failed) return;
    const id = setTimeout(onClose, (cards.length && !asks) || !answer?.reply ? SHOW_MS : SHOW_REPLY_MS);
    return () => clearTimeout(id);
  }, [sent, failed, cards.length, asks, answer?.reply, onClose]);

  const openChat = () => { onClose(); router.navigate("/chat"); };
  const one = filed.length === 1 ? filed[0]! : !filed.length && asks ? cards[0]! : null;
  const item = one && "item" in one ? one.item ?? null : null;

  let line: string;
  if (failed) line = "Didn't go through. Open Chat to try again.";
  else if (!sent) line = mine?.state === "queued" ? "Kept on this phone. Sends when you're back online." : "Sending to Magnus…";
  else if (answer?.undone) line = "Undone";
  else if (one) line = `${headline(one)}${item ? `: ${item.title}` : ""}`;
  else if (filed.length > 1) line = `${filed.length} things filed`;
  else line = answer?.reply?.split("\n")[0]?.trim() || "Magnus answered";

  async function undo() {
    if (!answer?.captureId) return;
    setBusy(true);
    try { await undoCapture(answer.id, answer.captureId, cards); }
    catch (e) { Alert.alert("Couldn't undo", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const action = (label: string, run: () => void) => (
    <Pressable onPress={run} hitSlop={8} accessibilityRole="button" disabled={busy}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }}>{label}</Text>
    </Pressable>
  );

  return (
    <Pressable onPress={openChat} accessibilityRole="button" accessibilityLabel={`${line}. Open Chat`}
      style={{ marginHorizontal: 12, marginBottom: 6, backgroundColor: t.raised, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 14 }}>
      <Row gap={10}>
        {failed ? <Icon name="warning-circle" size={22} color={t.critical} /> : item && !answer?.undone ? <Tile name={itemIcon(item)} pillar={item.pillar} size={32} /> : <Icon name={sent ? "check-circle" : "circle-notch"} size={22} color={sent ? t.ink : t.muted} />}
        <View style={{ flex: 1 }}>
          <Text numberOfLines={2} style={{ fontFamily: font.bodyMedium, fontSize: 14, color: t.ink }}>{line}</Text>
          {sent && asks && filed.length && !answer?.undone ? <Muted>Magnus would like to know a bit more. Tap to answer.</Muted> : null}
          {sent && !cards.length && answer?.reply ? <Muted>Tap to read the rest in Chat</Muted> : null}
        </View>
        {sent && item && !answer?.undone ? action("Edit", () => { onClose(); router.push(`/item/${item.id}`); }) : null}
        {sent && filed.length > 1 ? action("See", openChat) : null}
        {sent && cards.length && answer?.captureId && !answer.undone ? action(busy ? "Undoing…" : "Undo", () => void undo()) : null}
        <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close"><Icon name="x" size={18} color={t.muted} /></Pressable>
      </Row>
    </Pressable>
  );
}
