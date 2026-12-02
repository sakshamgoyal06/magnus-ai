import React from "react";
import { Pressable, Text } from "react-native";
import { useTopic } from "../lib/bus";
import { outboxCount, outboxRetryNow } from "../lib/db";
import { flush } from "../lib/sync";
import { font, useTheme } from "../lib/theme";

/** "3 waiting to send" strip when the outbox has anything in it. Tap to retry now. */
export function OfflineBanner() {
  const t = useTheme();
  useTopic("outbox");
  const n = outboxCount();
  if (!n) return null;
  return (
    <Pressable onPress={() => { outboxRetryNow(); void flush(); }} accessibilityRole="button"
      style={{ backgroundColor: t.sunk, paddingVertical: 6, paddingHorizontal: 16, borderTopWidth: 1, borderTopColor: t.line }}>
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 13, color: t.muted }}>
        {n} waiting to send · saved on this phone · tap to retry
      </Text>
    </Pressable>
  );
}
