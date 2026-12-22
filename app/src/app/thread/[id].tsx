import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { Icon } from "../../components/Icon";
import { BackBar, Body, Button, Card, Field, H1, Label, Muted, Row, Screen, Sheet } from "../../components/ui";
import { emit } from "../../lib/bus";
import { getKv } from "../../lib/db";
import { journalApi, moodIcon, type Thread, type ThreadDetail } from "../../lib/journal";
import { useTheme } from "../../lib/theme";

/** One thread from first mention to solved, in your own words. */
export default function ThreadScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [d, setD] = useState<ThreadDetail | null>(null);
  const [sheet, setSheet] = useState<null | "rename" | "merge">(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { journalApi.thread(id).then((x) => { setD(x); setTitle(x.thread.title); }).catch(() => {}); }, [id]);

  async function run(fn: () => Promise<ThreadDetail>) {
    setBusy(true);
    try { const x = await fn(); setD(x); setTitle(x.thread.title); emit("journal"); }
    catch (err) { Alert.alert("Couldn't do that", err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); setSheet(null); }
  }

  if (!d) return <Screen header={<Back />}><Muted>Loading…</Muted></Screen>;
  const th = d.thread;
  const others = (getKv<{ threads: Thread[] }>("journal.threads")?.threads ?? []).filter((x) => x.id !== th.id);

  return (
    <Screen header={<Back />}>
      <H1>{th.title}</H1>
      <Muted>
        {th.status === "solved"
          ? `On your mind from ${th.first_seen} to ${th.solved_on}: ${th.days} day${th.days === 1 ? "" : "s"}.`
          : `On your mind since ${th.first_seen}, mentioned ${th.mentions} time${th.mentions === 1 ? "" : "s"}.`}
      </Muted>

      <Card>
        {d.mentions.map((m, i) => (
          <Pressable key={m.entry_id} onPress={() => router.push(`/entry/${m.entry_id}`)}>
            <Row gap={12} style={{ alignItems: "flex-start" }}>
              <View style={{ alignItems: "center", width: 14 }}>
                <Icon name={moodIcon(m.sentiment)} size={20} style={{ marginTop: 2 }} />
                {i < d.mentions.length - 1 ? <View style={{ width: 2, flex: 1, minHeight: 28, backgroundColor: t.line }} /> : null}
              </View>
              <View style={{ flex: 1, gap: 2, paddingBottom: 12 }}>
                <Label>{m.entry_date}</Label>
                {m.quote ? <Body>“{m.quote}”</Body> : null}
                {m.summary ? <Muted>{m.summary}</Muted> : null}
              </View>
            </Row>
          </Pressable>
        ))}
        {th.status === "solved" ? <Row gap={12}><Icon name="check-circle" size={20} color={t.pillar.health} /><Body>Solved {th.solved_on}</Body></Row> : null}
      </Card>

      <View style={{ gap: 8 }}>
        {th.status === "solved"
          ? <Button kind="secondary" title="It's back. Reopen" busy={busy} onPress={() => void run(() => journalApi.reopen(id))} />
          : <Button title="Mark solved" busy={busy} onPress={() => void run(() => journalApi.solve(id))} />}
        <Row gap={8}>
          <Button small kind="secondary" title="Rename" onPress={() => setSheet("rename")} />
          {others.length ? <Button small kind="ghost" title="Same as another thread" onPress={() => setSheet("merge")} /> : null}
        </Row>
      </View>

      <Sheet visible={sheet === "rename"} onClose={() => setSheet(null)} title="Rename">
        <Field value={title} onChangeText={setTitle} autoFocus />
        <Button title="Save" busy={busy} onPress={() => void run(() => journalApi.rename(id, title.trim()))} disabled={!title.trim()} />
      </Sheet>
      <Sheet visible={sheet === "merge"} onClose={() => setSheet(null)} title="Merge into…">
        <Muted>Its mentions move to the thread you pick.</Muted>
        {others.map((o) => (
          <Card key={o.id} onPress={() => void run(() => journalApi.merge(id, o.id)).then(() => router.replace(`/thread/${o.id}`))}>
            <Body>{o.title}</Body><Muted>{o.status === "solved" ? "Solved" : "Open"} · {o.mentions} times</Muted>
          </Card>
        ))}
      </Sheet>
    </Screen>
  );
}

function Back() {
  const t = useTheme();
  return <BackBar />;
}
