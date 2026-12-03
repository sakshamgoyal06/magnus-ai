import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { ItemRow } from "../components/ItemRow";
import { Body, Button, Card, Field, H1, H2, Muted, Row, Screen } from "../components/ui";
import { dropItem, editItem, markDone, moveToSomeday } from "../lib/actions";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { addDaysYmd, ymd } from "../lib/logic";
import { call } from "../lib/sync";
import { useTheme } from "../lib/theme";
import type { Item, Today } from "../lib/types";

/** The 2-minute shutdown: close today's loops, decide on things moved 3+ times, one line, done. */
export default function Shutdown() {
  const t = useTheme();
  const { data } = useCached<Today>("today", () => api.today(), ["today"]);
  const week = useCached<{ moved: Item[] }>("week", () => api.week());
  const [note, setNote] = useState("");
  const [handled, setHandled] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const tomorrow = addDaysYmd(ymd(new Date()), 1);
  const open = (data?.due ?? []).filter((i) => !handled.includes(i.id));
  const moved = (week.data?.moved ?? []).filter((i) => !handled.includes(i.id) && !open.some((o) => o.id === i.id));
  const handle = (id: string) => setHandled((h) => [...h, id]);

  async function finish() {
    await call({ method: "POST", path: "/v1/day/shutdown", json: { note: note.trim() || null } });
    setSaved(true);
    setTimeout(() => router.back(), 900);
  }

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12}><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>2-minute shutdown</H1>
      <Muted>Close the loops so tomorrow starts clean. Anything left moves to tomorrow by itself.</Muted>

      <H2>Still open today</H2>
      <Card>
        {open.length ? open.map((i) => (
          <View key={i.id} style={{ gap: 4 }}>
            <ItemRow item={i} onCheck={() => { void markDone(i); handle(i.id); }} />
            <Row gap={8} style={{ paddingLeft: 34, paddingBottom: 6 }}>
              <Button small kind="secondary" title="Tomorrow" onPress={() => { void editItem(i.id, { dueDate: tomorrow }); handle(i.id); }} />
              <Button small kind="ghost" title="Someday" onPress={() => { void moveToSomeday(i.id); handle(i.id); }} />
            </Row>
          </View>
        )) : <Body>All clear.</Body>}
      </Card>

      {moved.length ? (
        <>
          <H2>Moved 3+ times</H2>
          <Muted>Still want these? Letting go is fine.</Muted>
          <Card>
            {moved.map((i) => (
              <View key={i.id}>
                <ItemRow item={i} />
                <Row gap={8} style={{ paddingBottom: 6 }}>
                  <Button small kind="secondary" title="Keep" onPress={() => handle(i.id)} />
                  <Button small kind="secondary" title="Someday" onPress={() => { void moveToSomeday(i.id); handle(i.id); }} />
                  <Button small kind="ghost" title="Let go" onPress={() => { void dropItem(i.id, "let go at shutdown"); handle(i.id); }} />
                </Row>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      <Card onPress={() => router.navigate({ pathname: "/journal", params: { voice: "1" } })}>
        <Row><Feather name="mic" size={16} color={t.ink} /><Body style={{ flex: 1 }}>Anything on your mind? Talk it out in the journal.</Body></Row>
        <Muted>Optional. Skipping is fine.</Muted>
      </Card>
      <Field label="One line about today (optional)" value={note} onChangeText={setNote} placeholder="Kaisa raha din?" multiline />
      <Button title={saved ? "Done. Rest well." : "Close the day"} onPress={() => void finish()} disabled={saved} />
    </Screen>
  );
}
