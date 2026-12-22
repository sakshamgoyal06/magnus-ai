import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { useTopic } from "../lib/bus";
import { chatRow } from "../lib/db";
import { undoCapture } from "../lib/sync";
import { font, useTheme } from "../lib/theme";
import { headline } from "./ActionCard";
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
  const sent = mine?.state === "sent" && !!answer;
  const failed = mine?.state === "failed" || mine?.state === "stopped";

  useEffect(() => {
    if (!sent && !failed) return;
    const id = setTimeout(onClose, cards.length || !answer?.reply ? SHOW_MS : SHOW_REPLY_MS);
    return () => clearTimeout(id);
  }, [sent, failed, cards.length, answer?.reply, onClose]);

  const openChat = () => { onClose(); router.navigate("/chat"); };
  const one = cards.length === 1 ? cards[0]! : null;
  const item = one && "item" in one ? one.item ?? null : null;

  let line: string;
  if (failed) line = "Didn't go through. Open Chat to try again.";
  else if (!sent) line = mine?.state === "queued" ? "Kept on this phone. Sends when you're back online." : "Sending to Magnus…";
  else if (answer?.undone) line = "Undone";
  else if (one) line = `${headline(one)}${item ? `: ${item.title}` : ""}`;
  else if (cards.length > 1) line = `${cards.length} things filed`;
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
      <Text style={{ fontFamily: font.bodySemi, fontSize: 14, color: t.action }}>{label}</Text>
    </Pressable>
  );

  return (
    <Pressable onPress={openChat} accessibilityRole="button" accessibilityLabel={`${line}. Open Chat`}
      style={{ marginHorizontal: 12, marginBottom: 6, backgroundColor: t.surface, borderRadius: 14, borderWidth: 1, borderColor: t.line, paddingVertical: 10, paddingHorizontal: 12 }}>
      <Row gap={10}>
        <Feather name={failed ? "alert-circle" : sent ? "check-circle" : "loader"} size={16} color={failed ? t.critical : sent ? t.ink : t.muted} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={2} style={{ fontFamily: font.bodyMedium, fontSize: 14, color: t.ink }}>{line}</Text>
          {sent && !cards.length && answer?.reply ? <Muted>Tap to read the rest in Chat</Muted> : null}
        </View>
        {sent && item && !answer?.undone ? action("Edit", () => { onClose(); router.push(`/item/${item.id}`); }) : null}
        {sent && cards.length > 1 ? action("See", openChat) : null}
        {sent && cards.length && answer?.captureId && !answer.undone ? action(busy ? "Undoing…" : "Undo", () => void undo()) : null}
        <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close"><Feather name="x" size={16} color={t.muted} /></Pressable>
      </Row>
    </Pressable>
  );
}
