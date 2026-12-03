import Feather from "@expo/vector-icons/Feather";
import { Image } from "expo-image";
import { useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActionCard } from "../../components/ActionCard";
import { Body, Card, H1, H3, Muted, Row } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { api } from "../../lib/api";
import { useTopic } from "../../lib/bus";
import { chatRows, enqueue, putChat, type ChatRow } from "../../lib/db";
import { hhmm } from "../../lib/logic";
import { flush, sendQueuedNow, undoCapture } from "../../lib/sync";
import { font, useTheme } from "../../lib/theme";

export default function Chat() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { dump } = useLocalSearchParams<{ dump?: string }>();
  useTopic("chat");
  const rows = chatRows(300);
  const list = useRef<FlatList<ChatRow>>(null);

  // A fresh install: pull recent history from the server once so Chat isn't empty.
  useEffect(() => {
    if (rows.length) return;
    api.history().then(({ captures }) => {
      for (const c of [...captures].reverse()) {
        putChat({ id: c.client_id, role: "me", kind: c.kind, text: c.text ?? c.shared_url, transcript: c.transcript, state: c.status === "processed" ? "sent" : "failed", createdAt: c.captured_at, captureId: c.id });
        if (c.status === "processed") {
          putChat({ id: `${c.client_id}:r`, role: "magnus", kind: "reply", reply: c.reply, cards: c.cards ?? [], captureId: c.id, undone: !!c.undone_at, state: "sent", createdAt: new Date(new Date(c.captured_at).getTime() + 1).toISOString() });
        }
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { setTimeout(() => list.current?.scrollToEnd({ animated: true }), 50); }, [rows.length]);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top }}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <Row style={{ justifyContent: "space-between" }}><H1>Chat</H1><ProfileButton /></Row>
        {dump ? <Muted>Brain dump: hold the mic and say everything on your mind. Magnus splits it into separate cards.</Muted> : null}
      </View>
      <FlatList
        ref={list}
        data={rows}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        ListEmptyComponent={<Empty />}
        renderItem={({ item }) => (item.role === "me" ? <Mine row={item} /> : <Magnus row={item} />)}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
      />
    </View>
  );
}

function Empty() {
  return (
    <View style={{ gap: 10, paddingTop: 24 }}>
      <H3>Tell Magnus anything</H3>
      {["Add Past Lives to watch, wife ke saath", "Remind me to pay rent on the 5th", "Kal subah 7 baje gym", "Reading Atomic Habits, page 120 of 300", "Sick till Sunday"].map((s) => (
        <Card key={s}><Body>“{s}”</Body></Card>
      ))}
      <Muted>Tap the mic to talk; tap the words to edit them before sending. Share links from YouTube, Spotify or Instagram straight to LifeOS.</Muted>
    </View>
  );
}

function Mine({ row }: { row: ChatRow }) {
  const t = useTheme();
  const status = row.state === "sending" ? "Sending…" : row.state === "queued" ? "Saved on phone · sends when online" : row.state === "failed" ? "Didn't go through" : hhmm(new Date(row.createdAt));
  return (
    <View style={{ alignItems: "flex-end", gap: 4 }}>
      {row.imageUris.length ? (
        <Row gap={4}>{row.imageUris.map((u) => (
          <View key={u}>
            <Image source={{ uri: u }} style={{ width: 96, height: 96, borderRadius: 12, opacity: row.state === "sent" ? 1 : 0.7 }} contentFit="cover" />
            {row.state === "sending" ? (
              <View style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color="#FFFFFF" /></View>
            ) : null}
          </View>
        ))}</Row>
      ) : null}
      {row.text || row.transcript || row.kind === "voice" ? (
        <View style={{ maxWidth: "85%", backgroundColor: t.action, borderRadius: 18, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 10, gap: 4 }}>
          {row.kind === "voice" ? (
            <Row gap={6}><Feather name="mic" size={14} color={t.actionInk} /><Text style={{ color: t.actionInk, fontFamily: font.bodyMedium, fontSize: 13 }}>Voice note</Text></Row>
          ) : null}
          {row.text ? <Text style={{ color: t.actionInk, fontFamily: font.body, fontSize: 16, lineHeight: 22 }}>{row.text}</Text> : null}
          {row.transcript ? <Text style={{ color: t.actionInk, fontFamily: font.body, fontSize: 15, lineHeight: 21, opacity: 0.9 }}>{row.transcript}</Text> : null}
        </View>
      ) : null}
      <Row gap={8}>
        <Muted>{status}</Muted>
        {row.state === "failed" ? (
          <Pressable onPress={() => retry(row)} hitSlop={8} accessibilityRole="button"><Text style={{ fontFamily: font.bodySemi, color: t.ink }}>Retry</Text></Pressable>
        ) : null}
        {row.state === "queued" ? (
          <Pressable onPress={() => void sendQueuedNow()} hitSlop={8} accessibilityRole="button"><Text style={{ fontFamily: font.bodySemi, color: t.ink }}>Try now</Text></Pressable>
        ) : null}
      </Row>
      {(row.state === "queued" || row.state === "failed") && row.reply ? <Muted style={{ fontSize: 12 }}>{row.reply}</Muted> : null}
    </View>
  );
}

function retry(row: ChatRow) {
  enqueue(row.id, "capture", {
    clientId: row.id, kind: row.kind, text: row.text, capturedAt: row.createdAt,
    audioUri: row.audioUri, imageUris: row.imageUris,
  });
  putChat({ ...row, state: "sending" });
  void flush();
}

function Magnus({ row }: { row: ChatRow }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: "flex-start", gap: 8, width: "100%" }}>
      {row.reply ? (
        <View style={{ maxWidth: "85%", backgroundColor: t.surface, borderWidth: 1, borderColor: t.line, borderRadius: 18, borderBottomLeftRadius: 6, paddingHorizontal: 14, paddingVertical: 10 }}>
          <Body>{row.reply}</Body>
        </View>
      ) : null}
      <View style={{ width: "100%", gap: 8 }}>
        {row.cards.map((c, i) => (
          <ActionCard key={i} card={c} undone={row.undone}
            onUndo={row.captureId && !row.undone ? () => undoCapture(row.id, row.captureId!, row.cards) : undefined} />
        ))}
      </View>
      {!row.reply && !row.cards.length ? <Muted>Noted.</Muted> : null}
    </View>
  );
}
