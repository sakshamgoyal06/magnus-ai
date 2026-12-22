import { Icon, type IconName } from "../components/Icon";
import { router } from "expo-router";
import React from "react";
import { Pressable, RefreshControl } from "react-native";
import { BackBar, Body, Card, Empty, H1, H2, Muted, Row, Screen } from "../components/ui";
import { useCached } from "../lib/hooks";
import { journalApi, type Thread } from "../lib/journal";
import { useTheme } from "../lib/theme";

const kindLabel = { problem: "Problem", worry: "Worry", hope: "Hope" } as const;

const KIND_ICON: Record<Thread["kind"], IconName> = { problem: "warning-circle", worry: "cloud", hope: "sun" };

/** What's on your mind over weeks: open threads, and the ones you got past with how long they took. */
export default function Threads() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<{ threads: Thread[] }>("journal.threads", () => journalApi.threads(), ["journal"]);
  const threads = data?.threads ?? [];
  const open = threads.filter((x) => x.status !== "solved");
  const solved = threads.filter((x) => x.status === "solved");

  const row = (x: Thread) => (
    <Pressable key={x.id} onPress={() => router.push(`/thread/${x.id}`)} style={{ paddingVertical: 8 }}>
      <Row gap={10}>
        <Icon name={x.status === "solved" ? "check-circle" : KIND_ICON[x.kind]} size={20} color={t.muted} />
        <Body style={{ flex: 1 }}>{x.title}</Body>
        <Muted>{x.status === "solved" ? `${x.days} day${x.days === 1 ? "" : "s"}` : `${x.mentions} times`}</Muted>
      </Row>
      <Muted>{kindLabel[x.kind]} · {x.status === "solved" ? `solved ${x.solved_on}` : `since ${x.first_seen}`}</Muted>
    </Pressable>
  );

  return (
    <Screen
      header={<BackBar />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Threads</H1>
      <Muted>Things you keep coming back to. When one is sorted, mark it solved and it becomes proof for the next hard week.</Muted>
      <H2>On your mind</H2>
      {open.length ? <Card>{open.map(row)}</Card> : <Empty icon="path" title="Nothing open" line="Threads appear as you journal." />}
      {solved.length ? (
        <>
          <H2>Got past</H2>
          <Card>{solved.map(row)}</Card>
        </>
      ) : null}
    </Screen>
  );
}
