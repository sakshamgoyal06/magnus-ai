import { router } from "expo-router";
import React from "react";
import { View } from "react-native";
import { Icon, Tile } from "./Icon";
import { cachedGoogle } from "../lib/google";
import { useCached } from "../lib/hooks";
import { rupees } from "../lib/money";
import { spendsApi, type MoneySummary } from "../lib/spends";
import { useTheme } from "../lib/theme";
import { Card, H3, Muted, Row } from "./ui";

/** Wealth on Today: spent this month against your usual pace. Shown once there's something to show. */
export function SpendsCard() {
  const t = useTheme();
  const { data } = useCached<MoneySummary>("money.summary", () => spendsApi.summary(), ["spends"]);
  const on = cachedGoogle()?.features.gmail ?? false;
  if (!data || (!on && !data.spent)) return null;
  const line = data.usual && data.paceMark != null
    ? `${data.pace === "over" ? "Ahead of" : data.pace === "under" ? "Below" : "About"} your usual pace (${rupees(Math.round(data.usual * data.paceMark))} by today).`
    : "Tap to see where it went.";
  return (
    <Card onPress={() => router.push("/spends")}>
      <Row gap={14}>
        <Tile name="wallet" pillar="wealth" size={44} />
        <View style={{ flex: 1 }}><H3>{rupees(data.spent)} this month</H3><Muted>{line}{data.needsLook ? ` ${data.needsLook} need${data.needsLook > 1 ? "" : "s"} a look.` : ""}</Muted></View>
        <Icon name="caret-right" size={18} color={t.muted} />
      </Row>
    </Card>
  );
}
