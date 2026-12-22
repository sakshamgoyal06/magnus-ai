import React from "react";
import { View } from "react-native";
import { emit } from "../lib/bus";
import { useCached } from "../lib/hooks";
import { journalApi } from "../lib/journal";
import { Button, Card, H3, Muted, Row } from "./ui";

type Data = Awaited<ReturnType<typeof journalApi.candidates>>;

/**
 * Feelings you mentioned in chat today. Nothing goes in the journal unless you keep it.
 * `evening` hides the card before 6 pm (Today); the Journal tab shows it any time.
 */
export function JournalCandidates({ evening = false }: { evening?: boolean }) {
  const { data, setData } = useCached<Data>("journal.candidates", () => journalApi.candidates(), ["chat", "journal"]);
  const list = data?.candidates ?? [];
  if (!list.length || (evening && new Date().getHours() < 18)) return null;

  async function decide(c: Data["candidates"][number], keep: boolean) {
    setData({ candidates: list.filter((x) => !(x.captureId === c.captureId && x.index === c.index)) });
    try { await journalApi.decideCandidate(c.captureId, c.index, keep); if (keep) emit("journal"); } catch { /* comes back on refresh */ }
  }

  return (
    <Card>
      <H3>Keep these in your journal?</H3>
      <Muted>Things you said in chat today that sounded like your day, not a task.</Muted>
      {list.map((c) => (
        <View key={`${c.captureId}.${c.index}`} style={{ gap: 6, paddingTop: 8 }}>
          <Muted style={{ fontStyle: "italic" }}>“{c.text}”</Muted>
          <Row gap={8}>
            <Button small icon="notebook" title="Keep" onPress={() => void decide(c, true)} />
            <Button small kind="ghost" title="Skip" onPress={() => void decide(c, false)} />
          </Row>
        </View>
      ))}
    </Card>
  );
}
