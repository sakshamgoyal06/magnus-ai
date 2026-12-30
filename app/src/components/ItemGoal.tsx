import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, View } from "react-native";
import { emit } from "../lib/bus";
import { cachedItem } from "../lib/db";
import { useCached } from "../lib/hooks";
import { ymd } from "../lib/logic";
import { logShape, num, type PathView } from "../lib/path";
import { pathApi } from "../lib/pathApi";
import { textLanded } from "../lib/sync";
import type { Item } from "../lib/types";
import { FinishSheet } from "./GoalLog";
import { Button, Muted, Panel, Row } from "./ui";

/** On a poem or a book: the goal it counts towards, how far that is, and a way to leave it out. */
export function ItemGoal({ item, onChange }: { item: Item; onChange: () => void }) {
  const today = ymd(new Date());
  const { data, refresh } = useCached<{ paths: PathView[] }>("paths", () => pathApi.list(), ["paths", "items"]);
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const path = item.list ? data?.paths.find((p) => logShape(p).list?.list === item.list) : undefined;
  const list = path && logShape(path).list;
  if (!path || !list || item.status === "dropped") return null;
  const counted = !!path.results?.some((x) => x.id === item.id);
  const done = item.status === "done";
  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    try { await job(); void refresh(); emit("items", "paths", "today"); onChange(); } catch (e) { Alert.alert("That didn't save", e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }
  return (
    <Panel tone={path.goal.pillar} icon={path.goal.pillar} title={path.goal.title} onPress={() => router.push({ pathname: "/path/[id]", params: { id: path.goal.id } })}>
      <View style={{ gap: 10 }}>
        <Muted>{done ? (counted ? "This one counts." : "This one isn't counted.") : "Counts once it's finished."} {num(list.value ?? 0)}{list.target != null ? ` of ${num(list.target)}` : ""} {list.unit} so far.</Muted>
        <Row gap={8}>
          {!done ? <Button small icon="check" title="It's finished" onPress={() => void textLanded(`/v1/items/${item.id}`).catch(() => {}).then(() => setFinishing(true))} /> : null}
          {done ? <Button small kind="secondary" busy={busy} title={counted ? "Don't count it" : "Count it"} onPress={() => void run(() => pathApi.count(path.goal.id, item.id, !counted))} /> : null}
        </Row>
      </View>
      {finishing ? <FinishSheet path={path} today={today} item={{ id: item.id, title: (cachedItem(item.id) ?? item).title, notes: (cachedItem(item.id) ?? item).notes }} onClose={() => setFinishing(false)} onChange={() => { void refresh(); emit("items", "paths", "today"); onChange(); }} /> : null}
    </Panel>
  );
}
