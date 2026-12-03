import { router } from "expo-router";
import React from "react";
import { cachedGoogle } from "../lib/google";
import { useCached } from "../lib/hooks";
import { rupees } from "../lib/money";
import { CATEGORY_META, spendsApi, type SpendMonth } from "../lib/spends";
import { useTheme } from "../lib/theme";
import { Body, Card, Label, Muted, Row } from "./ui";

/** Wealth on Today: this month's spend from Gmail bank alerts. Hidden until Gmail is connected. */
export function SpendsCard() {
  const t = useTheme();
  const d = new Date();
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const on = cachedGoogle()?.features.gmail ?? false;
  const { data } = useCached<SpendMonth | null>(`spends.${month}`, () => (on ? spendsApi.month(month) : Promise.resolve(null)), ["spends"]);
  if (!on) return null;
  const top = data?.byCategory[0];
  return (
    <Card edge={t.pillar.wealth} onPress={() => router.push("/spends")}>
      <Row style={{ justifyContent: "space-between" }}>
        <Label>Wealth · spent this month</Label>
        <Body style={{ color: t.pillar.wealth }}>{rupees(data?.spent ?? 0)}</Body>
      </Row>
      <Muted>{top ? `Most on ${CATEGORY_META[top.category].label.toLowerCase()} (${rupees(top.amount)}). Tap to see or fix.` : "From your bank emails. Tap to see."}</Muted>
    </Card>
  );
}
