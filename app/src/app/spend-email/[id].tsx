import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Linking, Pressable, Text } from "react-native";
import { Body, Button, Card, H2, Label, Muted, Pill, Row, Screen } from "../../components/ui";
import { shortDate, spendsApi, type SpendEmail } from "../../lib/spends";
import { font, useTheme } from "../../lib/theme";

/** The bank email behind a spend, fetched live from Gmail when you tap. Nothing here is saved on the phone or server. */
export default function SpendEmailScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [mail, setMail] = useState<SpendEmail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    spendsApi.email(id).then((m) => { if (live) setMail(m); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [id]);

  return (
    <Screen header={
      <Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
      </Row>
    }>
      {!mail ? <Muted>{error ?? "Fetching from Gmail…"}</Muted> : (
        <>
          <H2>{mail.subject || "(no subject)"}</H2>
          <Muted>{mail.from} · {shortDate(mail.at)}</Muted>
          {mail.highlights.length ? (
            <Card>
              <Label>What Magnus read</Label>
              <Row style={{ flexWrap: "wrap" }}>{mail.highlights.map((h) => <Pill key={h} text={h} color={t.pillar.wealth} />)}</Row>
            </Card>
          ) : null}
          <Card>
            <Marked text={mail.text} marks={mail.highlights} />
          </Card>
          <Button kind="secondary" title="Open in Gmail" onPress={() => void Linking.openURL(mail.gmailLink)} />
          <Muted>Fetched just now to show you. LifeOS doesn't keep a copy of this email.</Muted>
        </>
      )}
    </Screen>
  );
}

/** The email text with the bits Magnus read shown in amber. */
function Marked({ text, marks }: { text: string; marks: string[] }) {
  const t = useTheme();
  const clean = marks.filter((m) => m.trim().length > 1).map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!clean.length) return <Body>{text}</Body>;
  const parts = text.split(new RegExp(`(${clean.join("|")})`, "gi"));
  return (
    <Body>
      {parts.map((p, i) => i % 2 === 1
        ? <Text key={i} style={{ fontFamily: font.bodySemi, color: t.pillar.wealth }}>{p}</Text>
        : <Text key={i}>{p}</Text>)}
    </Body>
  );
}
