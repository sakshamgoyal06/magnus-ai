import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, FlatList, Platform, Pressable, Share, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { KeyboardGestureArea } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeInDown, FadeOut, ZoomIn, ZoomOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, MagnusMark, type IconName } from "../../components/Icon";
import { ActionCard } from "../../components/ActionCard";
import { FeedbackSheet, MessageMenu, PhotoViewer, SelectText, Thinking, Toast, type MenuAction } from "../../components/ChatParts";
import { Markdown } from "../../components/Markdown";
import { ProfileButton } from "../../components/ProfileButton";
import { Card, H1, H2, Muted, NavRow, Row } from "../../components/ui";
import { api, type HistoryRow } from "../../lib/api";
import { emit, useTopic } from "../../lib/bus";
import { buildTurns, plainText, type ChatEntry } from "../../lib/chatLogic";
import { editInComposer, fillComposer } from "../../lib/composer";
import { chatRows, enqueue, oldestChatAt, putChat, updateChat, type ChatRow } from "../../lib/db";
import { useLive } from "../../lib/live";
import { hhmm } from "../../lib/logic";
import { flush, rateReply, replaceTurn, resendable, sendQueuedNow, undoCapture } from "../../lib/sync";
import { font, useTheme, type Pillar } from "../../lib/theme";

type Turn = Extract<ChatEntry<ChatRow>, { type: "turn" }>;
type Menu = { preview: string; meta: string | null; actions: MenuAction[] } | null;

const PAGE = 200;
const NEAR_END = 80; // px from the bottom that still counts as "at the newest message"
const AWAY_MS = 60_000; // back in the app after this long counts as opening Chat again

/**
 * The Chat tab, modelled on the Claude app (see docs/chat.md):
 * - Magnus's answers stream in word by word; ■ in the chat box stops him, and what he wrote stays.
 * - Under each answer: Copy, thumbs up / down, Retry. Long-press any message for Copy, Select text,
 *   Edit (yours), Retry and Share.
 * - Edit and Retry make a new version of the turn; ‹ 1/2 › switches between versions.
 * - The list is inverted: it starts at the newest message instead of having to scroll down to it, so it
 *   always opens there. Coming back from another tab, or to the app after a while, goes there too.
 * - The list follows new words only while you're at the bottom; scroll up and a ↓ button brings you back.
 * - Older messages load as you scroll to the top.
 */
export default function Chat() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { dump } = useLocalSearchParams<{ dump?: string }>();
  useTopic("chat");
  const [limit, setLimit] = useState(PAGE);
  const rows = chatRows(limit);
  const [picks, setPicks] = useState<Record<string, number>>({});
  const entries = buildTurns(rows, picks);
  const newestFirst = [...entries].reverse();
  const list = useRef<FlatList<ChatEntry<ChatRow>>>(null);

  // Scrolled up: hold what you're reading in place while new messages arrive below it.
  const [reading, setReading] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [menu, setMenu] = useState<Menu>(null);
  const [viewer, setViewer] = useState<{ uris: string[]; start: number } | null>(null);
  const [selecting, setSelecting] = useState<string | null>(null);
  const [feedbackFor, setFeedbackFor] = useState<ChatRow | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const noMoreOnServer = useRef(false);

  const say = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1400);
  }, []);

  // A fresh install: pull recent history from the server once so Chat isn't empty.
  useEffect(() => {
    if (rows.length) return;
    api.history().then(({ captures }) => saveHistory(captures)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toEnd = useCallback((animated = true) => {
    list.current?.scrollToOffset({ offset: 0, animated });
  }, []);

  // You just sent something: go to the bottom, whatever you were looking at.
  const lastMine = [...rows].reverse().find((r) => r.role === "me" && !r.hidden);
  const lastMineId = useRef(lastMine?.id);
  useEffect(() => {
    if (lastMine && lastMine.id !== lastMineId.current && lastMine.state === "sending" && Date.now() - new Date(lastMine.createdAt).getTime() < 10_000) {
      setTimeout(() => toEnd(), 60);
    }
    lastMineId.current = lastMine?.id;
  }, [lastMine?.id, lastMine?.state, lastMine?.createdAt, toEnd]);

  // Chat opened again from another tab: newest message. Back from a page opened on top of Chat (a card's
  // item, say): stay where you were reading.
  const navigation = useNavigation();
  const leftForTab = useRef(false);
  useFocusEffect(useCallback(() => {
    if (leftForTab.current) toEnd(false);
    leftForTab.current = false;
    return () => {
      const state = navigation.getState();
      leftForTab.current = !!state && state.routes[state.index ?? 0]?.name !== "chat";
    };
  }, [navigation, toEnd]));
  // Tapping Chat while you're on it also goes to the newest message.
  useEffect(() => navigation.addListener("tabPress" as never, () => { if (navigation.isFocused()) toEnd(); }), [navigation, toEnd]);
  // The app comes back after a while (not just from the photo picker or a quick copy elsewhere).
  useEffect(() => {
    let leftAt: number | null = null;
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "background") leftAt = Date.now();
      else if (s === "active") {
        if (leftAt !== null && Date.now() - leftAt > AWAY_MS) toEnd(false);
        leftAt = null;
      }
    });
    return () => sub.remove();
  }, [toEnd]);

  function onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const fromEnd = e.nativeEvent.contentOffset.y; // inverted: 0 is the newest message
    setReading(fromEnd > NEAR_END);
    setShowJump(fromEnd > 400);
  }

  async function loadOlder() {
    if (loadingOlder) return;
    if (rows.length >= limit) { setLimit((l) => l + PAGE); return; }
    if (noMoreOnServer.current) return;
    setLoadingOlder(true);
    try {
      const { captures } = await api.history(oldestChatAt() ?? undefined);
      if (!captures.length) noMoreOnServer.current = true;
      else { saveHistory(captures); setLimit((l) => l + PAGE); }
    } catch { /* offline: try again on the next scroll */ }
    setLoadingOlder(false);
  }

  // ---------- actions ----------
  function copy(text: string) {
    void Clipboard.setStringAsync(text);
    void Haptics.selectionAsync();
    say("Copied");
  }
  function share(text: string) { void Share.share({ message: text }).catch(() => {}); }
  function retry(turn: Turn) {
    if (!turn.head || !turn.me) return;
    const next = resendable(turn.me);
    if (!next) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    void replaceTurn(turn.head, next, "retry");
  }
  function edit(turn: Turn) {
    if (!turn.head || !turn.me) return;
    const words = (turn.me.text ?? turn.me.transcript ?? "").trim();
    editInComposer(turn.head, words);
  }
  function rate(row: ChatRow, rating: "up" | "down") {
    void Haptics.selectionAsync();
    if (rating === "down" && row.feedback !== "down") { setFeedbackFor(row); return; }
    rateReply(row, rating);
    if (rating === "up" && row.feedback !== "up") say("Thanks for telling Magnus");
  }

  function mineMenu(turn: Turn) {
    const me = turn.me!;
    const words = (me.text ?? me.transcript ?? "").trim();
    const canResend = !!resendable(me);
    const actions: MenuAction[] = [];
    if (words) actions.push({ icon: "copy", label: "Copy", run: () => copy(words) });
    if (words) actions.push({ icon: "text-t", label: "Select text", run: () => setSelecting(words) });
    if (canResend && me.kind !== "share") actions.push({ icon: "pencil-simple", label: "Edit", run: () => edit(turn) });
    if (canResend) actions.push({ icon: "arrow-clockwise", label: "Send again", run: () => retry(turn) });
    if (words) actions.push({ icon: "share-network", label: "Share", run: () => share(words) });
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMenu({ preview: words || (me.imageUris.length ? "Photo" : ""), meta: when(me), actions });
  }

  function replyMenu(turn: Turn) {
    const reply = turn.reply!;
    const text = reply.reply ? plainText(reply.reply) : "";
    const actions: MenuAction[] = [];
    if (text) actions.push({ icon: "copy", label: "Copy", run: () => copy(text) });
    if (text) actions.push({ icon: "text-t", label: "Select text", run: () => setSelecting(text) });
    if (turn.me && resendable(turn.me)) actions.push({ icon: "arrow-clockwise", label: "Retry", run: () => retry(turn) });
    if (text) actions.push({ icon: "share-network", label: "Share", run: () => share(text) });
    if (reply.captureId) {
      actions.push({ icon: "thumbs-up", label: reply.feedback === "up" ? "Remove good response" : "Good response", run: () => rate(reply, "up") });
      actions.push({ icon: "thumbs-down", label: reply.feedback === "down" ? "Remove bad response" : "Bad response", run: () => rate(reply, "down") });
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMenu({ preview: text, meta: when(reply), actions });
  }

  const lastTurnKey = [...entries].reverse().find((e) => e.type === "turn")?.key;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top }}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <Row style={{ justifyContent: "space-between" }}><H1>Chat</H1><ProfileButton /></Row>
        {dump ? <Muted>Brain dump: tap the mic and say everything on your mind. Magnus splits it into separate cards.</Muted> : null}
      </View>
      <KeyboardGestureArea interpolator="ios" style={{ flex: 1 }}>
        <FlatList
          ref={list}
          inverted
          data={newestFirst}
          keyExtractor={(e) => e.key}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 20, paddingBottom: 8, gap: 14, flexGrow: 1, justifyContent: "flex-end" }} // upside down: top is the bottom
          ListEmptyComponent={<View><Empty /></View>} // the list turns this View the right way up
          ListFooterComponent={loadingOlder ? <ActivityIndicator color={t.muted} style={{ paddingVertical: 8 }} /> : undefined}
          renderItem={({ item }) => item.type === "day"
            ? <DaySeparator label={item.label} />
            : (
              <TurnView
                turn={item} last={item.key === lastTurnKey}
                onMenuMine={() => mineMenu(item)} onMenuReply={() => replyMenu(item)} onEdit={() => edit(item)}
                onPhoto={(uris, start) => setViewer({ uris, start })}
                onCopy={copy} onRate={rate} onRetry={() => retry(item)}
                onVersion={(i) => item.head && setPicks((p) => ({ ...p, [item.head!.id]: i }))}
              />
            )}
          onScroll={onScroll}
          scrollEventThrottle={32}
          onEndReached={() => void loadOlder()}
          onEndReachedThreshold={0.3}
          maintainVisibleContentPosition={reading ? { minIndexForVisible: 0 } : undefined}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={30}
          windowSize={15}
        />
      </KeyboardGestureArea>

      {showJump ? (
        <Animated.View entering={ZoomIn.duration(140)} exiting={ZoomOut.duration(120)} style={{ position: "absolute", bottom: 16, alignSelf: "center" }}>
          <Pressable onPress={() => toEnd()} accessibilityRole="button" accessibilityLabel="Go to the newest message" hitSlop={8}
            style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: t.surface,
              borderWidth: 1, borderColor: t.line, elevation: 3, shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } }}>
            <Icon name="arrow-down" size={20} color={t.ink} />
          </Pressable>
        </Animated.View>
      ) : null}
      <Toast text={toast} />

      <MessageMenu visible={!!menu} onClose={() => setMenu(null)} preview={menu?.preview ?? ""} meta={menu?.meta} actions={menu?.actions ?? []} />
      {viewer ? <PhotoViewer uris={viewer.uris} start={viewer.start} onClose={() => setViewer(null)} /> : null}
      <SelectText text={selecting} onClose={() => setSelecting(null)} />
      <FeedbackSheet visible={!!feedbackFor} onClose={() => setFeedbackFor(null)}
        onSend={(note) => { if (feedbackFor) { rateReply(feedbackFor, "down", note || undefined); say("Thanks for telling Magnus"); } }} />
    </View>
  );
}

function saveHistory(captures: HistoryRow[]) {
  for (const c of [...captures].reverse()) {
    putChat({ id: c.client_id, role: "me", kind: c.kind, text: c.text ?? c.shared_url, transcript: c.transcript, state: c.status === "processed" ? "sent" : "failed", createdAt: c.captured_at, captureId: c.id });
    if (c.status === "processed") {
      putChat({ id: `${c.client_id}:r`, role: "magnus", kind: "reply", reply: c.reply, cards: c.cards ?? [], captureId: c.id, undone: !!c.undone_at, state: "sent", feedback: c.feedback ?? null, createdAt: new Date(new Date(c.captured_at).getTime() + 1).toISOString() });
    }
  }
}

function when(r: ChatRow): string {
  const d = new Date(r.createdAt);
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} · ${hhmm(d)}`;
}

const fresh = (r: ChatRow | null) => !!r && Date.now() - new Date(r.createdAt).getTime() < 15_000;

function DaySeparator({ label }: { label: string }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: "center", paddingTop: 6 }} accessibilityRole="header">
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 14, lineHeight: 19, color: t.muted }}>{label}</Text>
    </View>
  );
}

/** One of each kind of thing Magnus does, in the words you'd use. */
const SUGGESTIONS: [IconName, Pillar | null, string][] = [
  ["film-slate", "joy", "Add Past Lives to watch, wife ke saath"], ["bell", "wealth", "Remind me to pay rent on the 5th"], ["barbell", "health", "Kal subah 7 baje gym"],
  ["target", null, "What should I focus on this week?"], ["thermometer-hot", null, "Sick till Sunday"],
];

function Empty() {
  return (
    <View style={{ gap: 14, paddingTop: 28 }}>
      <MagnusMark size={56} dyed />
      <View style={{ gap: 4 }}>
        <H2>Tell Magnus anything</H2>
        <Muted>Tap a line to put it in the box, or tap the mic and talk. Links from YouTube, Spotify or Instagram can be shared straight to LifeOS.</Muted>
      </View>
      <Card style={{ paddingVertical: 8 }}>
        {SUGGESTIONS.map(([icon, pillar, s]) => <NavRow key={s} icon={icon} pillar={pillar} label={s} onPress={() => fillComposer(s)} right={<View />} />)}
      </Card>
    </View>
  );
}

function TurnView({ turn, last, onMenuMine, onMenuReply, onEdit, onPhoto, onCopy, onRate, onRetry, onVersion }: {
  turn: Turn; last: boolean;
  onMenuMine: () => void; onMenuReply: () => void; onEdit: () => void; onPhoto: (uris: string[], start: number) => void;
  onCopy: (text: string) => void; onRate: (row: ChatRow, r: "up" | "down") => void; onRetry: () => void; onVersion: (i: number) => void;
}) {
  const { me, reply } = turn;
  const waiting = !!me && !reply && (me.state === "sending");
  return (
    <Animated.View entering={fresh(me) || fresh(reply) ? FadeInDown.duration(180) : undefined} style={{ gap: 10 }}>
      {me ? <Mine row={me} onLongPress={onMenuMine} onEdit={onEdit} onPhoto={onPhoto} /> : null}
      {turn.versions.length > 1 ? <Versions index={turn.index} count={turn.versions.length} onPick={onVersion} /> : null}
      {waiting ? <Pending id={me!.id} /> : null}
      {reply ? (
        <Magnus row={reply} canRetry={!!me && !!resendable(me)} last={last}
          onLongPress={onMenuReply} onCopy={onCopy} onRate={onRate} onRetry={onRetry} />
      ) : null}
    </Animated.View>
  );
}

/** ‹ 2 / 3 ›: earlier versions of a turn you edited or retried. */
function Versions({ index, count, onPick }: { index: number; count: number; onPick: (i: number) => void }) {
  const t = useTheme();
  const arrow = (dir: -1 | 1) => {
    const next = index + dir;
    const ok = next >= 0 && next < count;
    return (
      <Pressable onPress={() => { if (ok) { void Haptics.selectionAsync(); onPick(next); } }} disabled={!ok} hitSlop={10}
        accessibilityRole="button" accessibilityLabel={dir < 0 ? "Earlier version" : "Later version"}
        style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center", opacity: ok ? 1 : 0.3 }}>
        <Icon name={dir < 0 ? "caret-left" : "caret-right"} size={18} color={t.muted} />
      </Pressable>
    );
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-end", marginTop: -6 }}>
      {arrow(-1)}
      <Text style={{ fontFamily: font.mono, fontSize: 14, color: t.muted }}>{index + 1} / {count}</Text>
      {arrow(1)}
    </View>
  );
}

function Mine({ row, onLongPress, onEdit, onPhoto }: { row: ChatRow; onLongPress: () => void; onEdit: () => void; onPhoto: (uris: string[], start: number) => void }) {
  const t = useTheme();
  // Still waiting or refused: fix the words right here (it's also under long-press).
  const canEdit = (row.state === "queued" || row.state === "failed") && row.kind !== "share" && !!resendable(row);
  const status = row.state === "sending" ? null : row.state === "queued" ? "Saved on phone · sends on its own" : row.state === "failed" ? "Didn't go through" : null;
  return (
    <View style={{ alignItems: "flex-end", gap: 4 }}>
      {row.imageUris.length ? (
        <Row gap={4}>{row.imageUris.map((u, i) => (
          <Pressable key={u} onPress={() => onPhoto(row.imageUris, i)} onLongPress={onLongPress} delayLongPress={350} accessibilityLabel={`Photo ${i + 1}, tap to open`}>
            <Image source={{ uri: u }} style={{ width: 96, height: 96, borderRadius: 12, opacity: row.state === "sent" ? 1 : 0.7, backgroundColor: t.sunk }} contentFit="cover" />
            {row.state === "sending" ? (
              <View style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color="#FFFFFF" /></View>
            ) : null}
          </Pressable>
        ))}</Row>
      ) : null}
      {row.text || row.transcript || row.kind === "voice" ? (
        <Pressable onLongPress={onLongPress} delayLongPress={350} accessibilityHint="Long-press for copy, edit and more"
          style={({ pressed }) => ({ maxWidth: "85%", backgroundColor: t.raised, borderRadius: 20, borderBottomRightRadius: 6,
            paddingHorizontal: 14, paddingVertical: 10, gap: 4, opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
          {row.kind === "voice" && row.audioUri ? (
            <Row gap={6}><Icon name="microphone" size={16} color={t.ink} /><Text style={{ color: t.ink, fontFamily: font.bodyMedium, fontSize: 14 }}>Voice note</Text></Row>
          ) : null}
          {row.text ? <Text style={{ color: t.ink, fontFamily: font.body, fontSize: 17, lineHeight: 24 }}>{row.text}</Text> : null}
          {row.transcript ? <Text style={{ color: t.ink, fontFamily: font.body, fontSize: 16, lineHeight: 23 }}>{row.transcript}</Text> : null}
        </Pressable>
      ) : null}
      {status || row.edited ? (
        <Row gap={8}>
          {row.edited ? <Muted style={{ fontSize: 13 }}>Edited</Muted> : null}
          {status ? <Muted style={{ fontSize: 13 }}>{status}</Muted> : null}
          {row.state === "failed" ? (
            <Pressable onPress={() => resend(row)} hitSlop={8} accessibilityRole="button"><Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink }}>Retry</Text></Pressable>
          ) : null}
          {row.state === "queued" ? (
            <Pressable onPress={() => void sendQueuedNow()} hitSlop={8} accessibilityRole="button"><Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink }}>Try now</Text></Pressable>
          ) : null}
          {canEdit ? (
            <Pressable onPress={onEdit} hitSlop={8} accessibilityRole="button"><Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink }}>Edit</Text></Pressable>
          ) : null}
        </Row>
      ) : null}
      {(row.state === "queued" || row.state === "failed") && row.reply ? <Muted style={{ fontSize: 13 }}>{row.reply}</Muted> : null}
    </View>
  );
}

/** A message the server refused: send the same one again. */
function resend(row: ChatRow) {
  enqueue(row.id, "capture", {
    clientId: row.id, kind: row.kind, text: row.text, capturedAt: new Date().toISOString(), sortAt: row.createdAt,
    audioUri: row.audioUri, imageUris: row.imageUris,
  });
  putChat({ ...row, state: "sending" });
  void flush();
}

/** Magnus's answer while it's on its way: thinking dots, then the words as they're written. */
function Pending({ id }: { id: string }) {
  const live = useLive(id);
  if (live?.text) {
    return (
      <View style={{ paddingRight: 8 }}>
        <Markdown text={live.text} caret />
      </View>
    );
  }
  return <Thinking />;
}

function Magnus({ row, canRetry, last, onLongPress, onCopy, onRate, onRetry }: {
  row: ChatRow; canRetry: boolean; last: boolean;
  onLongPress: () => void; onCopy: (text: string) => void; onRate: (row: ChatRow, r: "up" | "down") => void; onRetry: () => void;
}) {
  const t = useTheme();
  const stopped = row.state === "stopped";
  const hasText = !!row.reply;
  return (
    <View style={{ alignItems: "flex-start", gap: 8, width: "100%" }}>
      {hasText ? (
        <Pressable onLongPress={onLongPress} delayLongPress={350} style={{ width: "100%", paddingRight: 8 }} accessibilityHint="Long-press for copy, retry and more">
          <Markdown text={row.reply!} />
        </Pressable>
      ) : null}
      {row.cards.length ? (
        <View style={{ width: "100%", gap: 8 }}>
          {row.cards.map((c, i) => (
            <ActionCard key={i} card={c} undone={row.undone} captureId={row.captureId}
              onCard={(next) => { updateChat(row.id, { cards: row.cards.map((x, j) => (j === i ? next : x)) }); emit("chat"); }}
              onUndo={row.captureId && !row.undone ? () => undoCapture(row.id, row.captureId!, row.cards) : undefined} />
          ))}
        </View>
      ) : null}
      {!hasText && !row.cards.length && !stopped ? <Muted>Noted.</Muted> : null}
      {stopped ? (
        <Row gap={10}>
          <Muted style={{ fontSize: 13 }}>{hasText ? "Stopped. Nothing was saved." : "Stopped before Magnus answered."}</Muted>
          {canRetry ? (
            <Pressable onPress={onRetry} hitSlop={8} accessibilityRole="button"><Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink }}>Retry</Text></Pressable>
          ) : null}
        </Row>
      ) : (
        <Animated.View entering={last ? FadeIn.delay(150).duration(200) : undefined} exiting={FadeOut} style={{ flexDirection: "row", alignItems: "center", gap: 2, marginLeft: -8 }}>
          {hasText ? <IconButton icon="copy" label="Copy" onPress={() => onCopy(plainText(row.reply!))} /> : null}
          {row.captureId ? (
            <>
              <IconButton icon="thumbs-up" label="Good response" active={row.feedback === "up"} onPress={() => onRate(row, "up")} />
              <IconButton icon="thumbs-down" label="Bad response" active={row.feedback === "down"} onPress={() => onRate(row, "down")} />
            </>
          ) : null}
          {canRetry ? <IconButton icon="arrow-clockwise" label="Retry" onPress={onRetry} /> : null}
        </Animated.View>
      )}
    </View>
  );
}

function IconButton({ icon, label, onPress, active }: { icon: IconName; label: string; onPress: () => void; active?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={4} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!active }}
      style={({ pressed }) => ({ width: 36, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.sunk : "transparent" })}>
      <Icon name={icon} size={18} color={active ? t.ink : t.muted} />
    </Pressable>
  );
}
