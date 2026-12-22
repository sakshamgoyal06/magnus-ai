import { router, useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, RefreshControl, Text } from "react-native";
import { Icon } from "../components/Icon";
import { Body, Card, Chip, H1, H3, Label, Muted, Row, Screen } from "../components/ui";
import { useCached } from "../lib/hooks";
import { monthLabel, rupees, shiftMonth, spendsApi, type MonthLetter } from "../lib/spends";
import { font, useTheme } from "../lib/theme";

const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Once a month, a short letter from Magnus: how the month went, what stood out, one thing to try, and subscriptions to keep or cancel. */
export default function Letter() {
  const t = useTheme();
  const params = useLocalSearchParams<{ month?: string }>();
  const [month, setMonth] = useState(params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : lastMonth());
  const { data, loading, refresh, error } = useCached<MonthLetter>(`money.letter.${month}`, () => spendsApi.letter(month), ["spends"]);

  async function decide(key: string, d: "keep" | "cancel" | null) {
    try { await spendsApi.decide(key, d); } catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
  }

  return (
    <Screen
      header={
        <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Icon name="arrow-left" size={24} color={t.ink} /></Pressable>
          <Row gap={16}>
            <Pressable onPress={() => setMonth(shiftMonth(month, -1))} hitSlop={12} accessibilityLabel="Previous month"><Icon name="caret-left" size={24} color={t.ink} /></Pressable>
            <Pressable disabled={month >= lastMonth()} onPress={() => setMonth(shiftMonth(month, 1))} hitSlop={12} accessibilityLabel="Next month">
              <Icon name="caret-right" size={24} color={month >= lastMonth() ? t.line : t.ink} />
            </Pressable>
          </Row>
        </Row>
      }
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <Label>{monthLabel(month)} · a letter from Magnus</Label>
      {!data ? <Muted>{error ?? "Writing…"}</Muted> : (
        <>
          <H1>{data.headline}</H1>
          <Body>{data.story}</Body>
          <Row gap={12}>
            <Card style={{ flex: 1 }}><Label>Spent</Label><Text style={{ fontFamily: font.headingBold, fontSize: 21, lineHeight: 28, color: t.pillar.wealth }}>{rupees(data.spent)}</Text></Card>
            <Card style={{ flex: 1 }}><Label>Usual</Label><Text style={{ fontFamily: font.headingBold, fontSize: 21, lineHeight: 28, color: t.ink }}>{data.usual ? rupees(data.usual) : "—"}</Text></Card>
            <Card style={{ flex: 1 }}><Label>To exist</Label><Text style={{ fontFamily: font.headingBold, fontSize: 21, lineHeight: 28, color: t.ink }}>{data.floor ? rupees(data.floor) : "—"}</Text></Card>
          </Row>
          {data.findings.length ? (
            <Card>
              <Label>What stood out</Label>
              {data.findings.map((f, i) => <Row key={i} gap={10} style={{ alignItems: "flex-start" }}><Icon name="trend-up" size={16} color={t.muted} style={{ marginTop: 4 }} /><Body style={{ flex: 1 }}>{f}</Body></Row>)}
            </Card>
          ) : null}
          {data.tryThis ? (
            <Card>
              <Row gap={8}><Icon name="lightbulb" size={20} /><Label color={t.ink}>One thing to try</Label></Row>
              <Body>{data.tryThis}</Body>
            </Card>
          ) : null}
          {data.subscriptions.length ? (
            <Card>
              <Label>Subscriptions</Label>
              <Muted>{rupees(data.subscriptionsYearly)} a year in all. Keep what you use.</Muted>
              {data.subscriptions.map((s) => (
                <Card key={s.key} style={{ backgroundColor: t.sunk }}>
                  <Row style={{ justifyContent: "space-between" }}>
                    <H3 style={{ flex: 1 }}>{s.merchant}</H3>
                    <Text style={{ fontFamily: font.mono, color: t.ink }}>{rupees(s.amount)}/mo</Text>
                  </Row>
                  {s.note ? <Muted>{s.note}</Muted> : null}
                  <Row>
                    <Chip label="Keep" selected={s.decision === "keep"} onPress={() => void decide(s.key, s.decision === "keep" ? null : "keep")} />
                    <Chip label="Cancel it" selected={s.decision === "cancel"} onPress={() => void decide(s.key, s.decision === "cancel" ? null : "cancel")} />
                  </Row>
                  {s.decision === "cancel" ? <Muted>Magnus will check next month that it stopped.</Muted> : null}
                </Card>
              ))}
            </Card>
          ) : null}
        </>
      )}
    </Screen>
  );
}
