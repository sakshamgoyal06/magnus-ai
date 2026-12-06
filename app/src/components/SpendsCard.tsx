import { router } from "expo-router";
import React from "react";
import { cachedGoogle } from "../lib/google";
import { useCached } from "../lib/hooks";
import { rupees } from "../lib/money";
import { spendsApi, type MoneySummary } from "../lib/spends";
import { useTheme } from "../lib/theme";
import { Body, Card, Label, Muted, Row } from "./ui";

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
    <Card edge={t.pillar.wealth} onPress={() => router.push("/spends")}>
      <Row style={{ justifyContent: "space-between" }}>
        <Label>Wealth · spent this month</Label>
        <Body style={{ color: t.pillar.wealth }}>{rupees(data.spent)}</Body>
      </Row>
      <Muted>{line}{data.needsLook ? ` ${data.needsLook} need${data.needsLook > 1 ? "" : "s"} a look.` : ""}</Muted>
    </Card>
  );
}
