import { router } from "expo-router";
import React from "react";
import { Pressable, Text } from "react-native";
import { cachedUser } from "../lib/auth";
import { useTopic } from "../lib/bus";
import { font, useTheme } from "../lib/theme";

/** Round button with your initial, top-right of every tab: opens your account and settings. Works offline too. */
export function ProfileButton() {
  const t = useTheme();
  useTopic("account");
  const u = cachedUser();
  const initial = (u?.name || u?.email || "Me").trim().charAt(0).toUpperCase();
  return (
    <Pressable onPress={() => router.push("/settings")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Account and settings"
      style={({ pressed }) => ({ width: 38, height: 38, borderRadius: 19, backgroundColor: t.action, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.8 : 1 })}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.actionInk }}>{initial}</Text>
    </Pressable>
  );
}
