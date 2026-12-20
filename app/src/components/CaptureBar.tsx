import Feather from "@expo/vector-icons/Feather";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import Animated, {
  FadeIn, FadeInDown, FadeOut, FadeOutDown, LinearTransition, useAnimatedStyle, useSharedValue, withSpring, withTiming, ZoomIn, ZoomOut,
} from "react-native-reanimated";
import { getKv, setKv } from "../lib/db";
import { useDictation } from "../lib/dictation";
import { useNow } from "../lib/hooks";
import { journal, journalPrefix } from "../lib/journal";
import { mmss } from "../lib/logic";
import { PICKER_OPTS, preparePhoto, recoverPendingPhotos } from "../lib/photos";
import { useComposer } from "../lib/composer";
import type { ChatRow } from "../lib/db";
import { stopReply, useAnswering } from "../lib/live";
import { capture, replaceTurn } from "../lib/sync";
import { font, useTheme } from "../lib/theme";

export interface CaptureBarHandle { focusText(): void; startVoice(): void; photo(): void }

type Voice = "idle" | "starting" | "listening" | "finishing";
type Photo = { id: string; uri: string; ready: boolean };
type Note = { text: string; action?: { label: string; run: () => void } } | null;

const MAX_PHOTOS = 4;
const FIELD_MAX = 148; // about six lines, then the field scrolls inside
const DRAFT_KEY = "capture.draft";
const BTN = 44;

/**
 * The composer on every tab (see docs/chat-box.md).
 *
 * - The field grows with the text up to six lines, then scrolls inside, and the caret stays in view.
 * - Voice types into the field as you talk, and the view follows the newest words. Tap ■ (or the words)
 *   to stop: the words stay in the box to read or edit, and Send sends them. X throws them away.
 * - + opens Camera and Photos. Photos show as thumbnails with remove; they're shrunk on the phone
 *   before sending so they upload fast on mobile data.
 * - Everything goes through the outbox, so it works offline; the draft survives leaving the tab.
 */
export const CaptureBar = forwardRef<CaptureBarHandle, { onSent?: (clientId?: string) => void; onJournal?: () => void; placeholder?: string }>(function CaptureBar({ onSent, onJournal, placeholder }, ref) {
  const t = useTheme();
  const [text, setTextState] = useState(() => getKv<string>(DRAFT_KEY) ?? "");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [tray, setTray] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const liveScroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const level = useSharedValue(0);
  const dict = useDictation({ quiet: true, onVolume: (v) => { level.value = withTiming(Math.max(0, Math.min(1, v / 8)), { duration: 100 }); } });
  const now = useNow(500);
  const [voice, setVoiceState] = useState<Voice>("idle");
  const voiceRef = useRef<Voice>("idle");
  const setVoice = (v: Voice) => { voiceRef.current = v; setVoiceState(v); };
  const baseText = useRef(""); // what was typed before the mic was tapped
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const answeringId = useAnswering();
  // Editing a sent message (Chat → long-press → Edit): the box holds its words; sending makes a new version.
  const [editing, setEditing] = useState<ChatRow | null>(null);
  const savedDraft = useRef<string | null>(null);
  const request = useComposer();
  const lastRequest = useRef(0);

  const setText = (v: string) => {
    setTextState(v);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => setKv(DRAFT_KEY, v), 400);
  };

  const listening = voice === "listening" || voice === "starting" || voice === "finishing";
  const seconds = dict.startedAt && listening ? Math.max(0, (now.getTime() - dict.startedAt) / 1000) : 0;
  const preparing = photos.some((p) => !p.ready);
  const hasContent = !!text.trim() || photos.length > 0;

  // Words from Chat: a suggestion to fill in, or a message to edit.
  useEffect(() => {
    if (!request || request.n === lastRequest.current) return;
    lastRequest.current = request.n;
    if (voiceRef.current !== "idle") return;
    if (request.editing) {
      if (!editing) savedDraft.current = text;
      setEditing(request.editing);
      setPhotos([]); setTray(false);
    }
    setText(request.text);
    setSelection({ start: request.text.length, end: request.text.length });
    setNote(null);
    setTimeout(() => input.current?.focus(), 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n]);

  function cancelEdit() {
    setEditing(null);
    setText(savedDraft.current ?? "");
    savedDraft.current = null;
    input.current?.blur();
    void Haptics.selectionAsync();
  }

  // ---------- photos ----------
  async function addPhotos(uris: string[]) {
    if (!uris.length) return;
    const room = MAX_PHOTOS - photos.length;
    if (room <= 0) { setNote({ text: `Up to ${MAX_PHOTOS} photos at a time.` }); return; }
    const fresh = uris.slice(0, room).map((uri) => ({ id: `${Date.now()}-${Math.random()}`, uri, ready: false }));
    if (uris.length > room) setNote({ text: `Added ${room}. Up to ${MAX_PHOTOS} photos at a time.` });
    setPhotos((p) => [...p, ...fresh]);
    void Haptics.selectionAsync();
    for (const f of fresh) {
      const small = await preparePhoto(f.uri);
      setPhotos((p) => p.map((x) => (x.id === f.id ? { ...x, uri: small, ready: true } : x)));
    }
  }

  async function pickPhoto(fromCamera: boolean) {
    setTray(false);
    setNote(null);
    try {
      if (fromCamera) {
        const p = await ImagePicker.requestCameraPermissionsAsync();
        if (!p.granted) {
          setNote({ text: "The camera is off for LifeOS.", action: { label: "Open settings", run: () => void Linking.openSettings() } });
          return;
        }
      }
      const r = fromCamera
        ? await ImagePicker.launchCameraAsync(PICKER_OPTS)
        : await ImagePicker.launchImageLibraryAsync({ ...PICKER_OPTS, allowsMultipleSelection: true, selectionLimit: Math.max(1, MAX_PHOTOS - photos.length) });
      if (!r.canceled) await addPhotos(r.assets.map((a) => a.uri));
    } catch (e) {
      setNote({ text: `Couldn't open the ${fromCamera ? "camera" : "photos"}: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  // Android may close LifeOS while the camera is open; pick the photo back up when we return.
  useEffect(() => { void recoverPendingPhotos().then((uris) => { if (uris.length) void addPhotos(uris); }); }, []);

  // ---------- sending ----------
  function clearComposer() {
    setText(""); setPhotos([]); setNote(null); setSelection(undefined); spoken.current = null;
  }

  async function send(words: string, kind: "text" | "voice") {
    if (preparing) return;
    const imgs = photos.map((p) => p.uri);
    if (!words && !imgs.length) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (editing) {
      const head = editing;
      setEditing(null);
      clearComposer();
      if (savedDraft.current) { setText(savedDraft.current); savedDraft.current = null; }
      await replaceTurn(head, { kind, text: words }, "edit");
      onSent?.();
      return;
    }
    const diary = !imgs.length ? journalPrefix(words) : null;
    clearComposer();
    if (diary) { await journal({ kind, text: diary }); onJournal?.(); return; }
    const clientId = await capture({ kind: imgs.length && kind === "text" ? "photo" : kind, text: words || null, imageUris: imgs });
    onSent?.(clientId);
  }

  // ---------- voice ----------
  async function startVoice() {
    if (voiceRef.current !== "idle") return;
    setNote(null); setTray(false);
    baseText.current = text.trim();
    input.current?.blur();
    setVoice("starting");
    const ok = await dict.start();
    if (!ok) { setVoice("idle"); return; }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setVoice("listening");
  }

  // The words as the mic left them: sent untouched, they still go as a voice note (the server tidies mishearings).
  const spoken = useRef<string | null>(null);
  const joined = (words: string) => [baseText.current, words].filter(Boolean).join(" ");

  /**
   * ■ or a tap on the words: stop listening and leave them in the box, like Claude's text box. Nothing is
   * sent until you press Send.
   */
  async function stopListening() {
    if (voiceRef.current !== "listening") return;
    setVoice("finishing");
    const words = await dict.stop();
    setVoice("idle");
    const all = joined(words);
    setText(all);
    if (!words) {
      if (!baseText.current) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        setNote({ text: "Didn't catch anything. Try again a little closer to the phone." });
      }
      return;
    }
    spoken.current = all.trim();
    setSelection({ start: all.length, end: all.length });
    setTimeout(() => input.current?.focus(), 50);
  }

  function discardVoice() {
    dict.cancel();
    setVoice("idle");
    setText(baseText.current);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }

  // Recognition ended on its own (an error, the mic taken away): keep what was heard, in the box.
  useEffect(() => {
    if (!dict.listening && voiceRef.current === "listening") {
      const all = joined(dict.live);
      setVoice("idle");
      setText(all);
    }
  }, [dict.listening]);

  useEffect(() => {
    if (!dict.error) return;
    const permission = dict.error.kind === "permission";
    setNote({ text: dict.error.message, action: permission ? { label: "Open settings", run: () => void Linking.openSettings() } : undefined });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  }, [dict.error]);

  useImperativeHandle(ref, () => ({
    focusText: () => input.current?.focus(),
    startVoice: () => void startVoice(),
    photo: () => void pickPhoto(true),
  }));

  // ---------- look ----------
  const ring = useAnimatedStyle(() => ({ transform: [{ scale: 1 + level.value * 0.45 }], opacity: 0.25 + level.value * 0.35 }));
  const circle = { width: BTN, height: BTN, borderRadius: BTN / 2, alignItems: "center" as const, justifyContent: "center" as const };
  const quiet = { ...circle, backgroundColor: t.surface, borderWidth: 1, borderColor: t.line };

  const liveFinals = joined(dict.finals);
  const liveInterim = dict.interim;

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, backgroundColor: t.bg, borderTopWidth: 1, borderTopColor: t.line, gap: 8 }}>
      {note ? (
        <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} accessibilityLiveRegion="polite"
          style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: t.sunk }}>
          <Text style={{ flex: 1, fontFamily: font.body, fontSize: 13, color: t.ink }}>{note.text}</Text>
          {note.action ? (
            <Pressable onPress={note.action.run} hitSlop={8} accessibilityRole="button">
              <Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink, textDecorationLine: "underline" }}>{note.action.label}</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => { setNote(null); dict.clearError(); }} hitSlop={8} accessibilityLabel="Dismiss">
            <Feather name="x" size={16} color={t.muted} />
          </Pressable>
        </Animated.View>
      ) : null}

      {editing ? (
        <Animated.View entering={FadeInDown.duration(160)} exiting={FadeOutDown.duration(120)}
          style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 8, paddingVertical: 6, borderRadius: 12, backgroundColor: t.sunk }}>
          <Feather name="edit-2" size={14} color={t.muted} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink }}>Editing your message</Text>
            <Text numberOfLines={1} style={{ fontFamily: font.body, fontSize: 12, color: t.muted }}>
              Magnus answers again; what the old answer saved is undone
            </Text>
          </View>
          <Pressable onPress={cancelEdit} hitSlop={10} accessibilityRole="button" accessibilityLabel="Cancel editing"
            style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
            <Feather name="x" size={18} color={t.ink} />
          </Pressable>
        </Animated.View>
      ) : null}

      {photos.length ? (
        <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(120)}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingTop: 6, paddingRight: 6 }} keyboardShouldPersistTaps="handled">
            {photos.map((p, i) => (
              <Animated.View key={p.id} entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)} layout={LinearTransition.duration(160)}>
                <Image source={{ uri: p.uri }} style={{ width: 64, height: 64, borderRadius: 12, backgroundColor: t.sunk }} contentFit="cover"
                  accessibilityLabel={`Photo ${i + 1}`} />
                {!p.ready ? (
                  <View style={{ position: "absolute", inset: 0, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.35)" }}>
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  </View>
                ) : null}
                <Pressable onPress={() => setPhotos((ps) => ps.filter((x) => x.id !== p.id))} hitSlop={10}
                  accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`}
                  style={{ position: "absolute", top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: t.ink, borderWidth: 2, borderColor: t.bg }}>
                  <Feather name="x" size={12} color={t.bg} />
                </Pressable>
              </Animated.View>
            ))}
            {photos.length < MAX_PHOTOS && !listening ? (
              <Pressable onPress={() => setTray(true)} accessibilityLabel="Add another photo"
                style={{ width: 64, height: 64, borderRadius: 12, borderWidth: 1, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center" }}>
                <Feather name="plus" size={18} color={t.muted} />
              </Pressable>
            ) : null}
          </ScrollView>
        </Animated.View>
      ) : null}

      {tray && !listening ? (
        <Animated.View entering={FadeInDown.duration(160)} exiting={FadeOutDown.duration(120)} style={{ flexDirection: "row", gap: 8 }}>
          <TrayButton icon="camera" label="Camera" onPress={() => void pickPhoto(true)} />
          <TrayButton icon="image" label="Photos" onPress={() => void pickPhoto(false)} />
        </Animated.View>
      ) : null}

      {listening ? (
        <Animated.View entering={FadeIn.duration(150)} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }} accessibilityLiveRegion="polite">
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.critical }} />
          <Text style={{ fontFamily: font.mono, fontSize: 13, color: t.ink }}>{mmss(seconds)}</Text>
          <Text style={{ flex: 1, fontFamily: font.body, fontSize: 13, color: t.muted }} numberOfLines={1}>
            {voice === "starting" ? "Starting…" : voice === "finishing" ? "Finishing…" : "Listening · ■ when you're done, then Send"}
          </Text>
        </Animated.View>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        {editing && !listening ? null : listening ? (
          <Pressable onPress={discardVoice} disabled={voice === "finishing"} accessibilityRole="button" accessibilityLabel="Discard voice" style={quiet}>
            <Feather name="x" size={20} color={t.ink} />
          </Pressable>
        ) : (
          <Pressable onPress={() => { setTray((v) => !v); void Haptics.selectionAsync(); }} accessibilityRole="button"
            accessibilityLabel={tray ? "Close attachments" : "Add a photo"} accessibilityState={{ expanded: tray }} style={quiet}>
            <Animated.View style={{ transform: [{ rotate: tray ? "45deg" : "0deg" }] }}>
              <Feather name="plus" size={20} color={t.ink} />
            </Animated.View>
          </Pressable>
        )}

        <View style={{ flex: 1, minHeight: BTN, borderRadius: 22, backgroundColor: t.surface, borderWidth: 1, borderColor: listening ? t.critical : t.line }}>
          {listening ? (
            <Pressable onPress={() => void stopListening()} accessibilityRole="button" accessibilityLabel="Stop and edit the words" accessibilityHint="Keeps what you said in the box">
              <ScrollView ref={liveScroll} style={{ maxHeight: FIELD_MAX }} contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 11 }}
                onContentSizeChange={() => liveScroll.current?.scrollToEnd({ animated: true })} showsVerticalScrollIndicator={false}>
                <Text style={{ fontFamily: font.body, fontSize: 16, lineHeight: 22, color: t.ink }}>
                  {liveFinals || liveInterim ? (
                    <>
                      {liveFinals}
                      {liveInterim ? <Text style={{ color: t.muted }}>{(liveFinals ? " " : "") + liveInterim}</Text> : null}
                    </>
                  ) : <Text style={{ color: t.muted }}>Speak now…</Text>}
                </Text>
              </ScrollView>
            </Pressable>
          ) : (
            <View style={{ flexDirection: "row", alignItems: "flex-end" }}>
              <TextInput
                ref={input} value={text} onChangeText={setText} placeholder={placeholder ?? "Tell Magnus anything…"} placeholderTextColor={t.muted}
                multiline scrollEnabled selection={selection} onSelectionChange={() => { if (selection) setSelection(undefined); }}
                onFocus={() => setTray(false)} textAlignVertical="top"
                style={{ flex: 1, maxHeight: FIELD_MAX, minHeight: BTN - 2, paddingLeft: 16, paddingRight: hasContent ? 4 : 16, paddingTop: 11, paddingBottom: 11,
                  color: t.ink, fontFamily: font.body, fontSize: 16, lineHeight: 22 }}
                accessibilityLabel="Message to Magnus"
              />
              {hasContent ? (
                <Animated.View entering={ZoomIn.duration(140)} exiting={ZoomOut.duration(100)}>
                  <Pressable onPress={() => void startVoice()} hitSlop={6} accessibilityRole="button" accessibilityLabel="Add by voice"
                    style={{ width: 40, height: BTN - 2, alignItems: "center", justifyContent: "center" }}>
                    <Feather name="mic" size={18} color={t.muted} />
                  </Pressable>
                </Animated.View>
              ) : null}
            </View>
          )}
        </View>

        <MainButton
          mode={listening ? (voice === "listening" ? "stop" : "busy") : hasContent ? (preparing ? "busy" : "send")
            : answeringId ? "halt" : editing ? "send" : "mic"}
          ring={ring} circle={circle}
          onPress={() => {
            if (listening) void stopListening();
            else if (hasContent) void send(text.trim(), spoken.current && text.trim() === spoken.current ? "voice" : "text");
            else if (answeringId) { stopReply(answeringId); void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); }
            else if (editing) return;
            else void startVoice();
          }}
        />
      </View>
    </View>
  );
});

function TrayButton({ icon, label, onPress }: { icon: "camera" | "image"; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({ flex: 1, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", height: 44, borderRadius: 14,
        backgroundColor: pressed ? t.sunk : t.surface, borderWidth: 1, borderColor: t.line })}>
      <Feather name={icon} size={18} color={t.ink} />
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: t.ink }}>{label}</Text>
    </Pressable>
  );
}

/** One round button that is the mic, send, or stop, so the thumb never moves. */
function MainButton({ mode, onPress, ring, circle }: {
  mode: "mic" | "send" | "stop" | "halt" | "busy"; onPress: () => void;
  ring: ReturnType<typeof useAnimatedStyle>; circle: { width: number; height: number; borderRadius: number; alignItems: "center"; justifyContent: "center" };
}) {
  const t = useTheme();
  const press = useSharedValue(1);
  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: press.value }] }));
  const bg = mode === "stop" ? t.critical : t.action;
  const label = mode === "mic" ? "Talk to Magnus" : mode === "send" ? "Send" : mode === "stop" ? "Stop listening" : mode === "halt" ? "Stop Magnus" : "Working";
  return (
    <View style={{ width: circle.width, height: circle.height }}>
      {mode === "stop" ? <Animated.View pointerEvents="none" style={[{ ...circle, position: "absolute", backgroundColor: t.critical }, ring]} /> : null}
      <Animated.View style={pressStyle}>
        <Pressable onPress={onPress} disabled={mode === "busy"} accessibilityRole="button" accessibilityLabel={label}
          onPressIn={() => { press.value = withSpring(0.9, { damping: 15, stiffness: 400 }); }}
          onPressOut={() => { press.value = withSpring(1, { damping: 12, stiffness: 300 }); }}
          style={{ ...circle, backgroundColor: bg }}>
          <Animated.View key={mode} entering={ZoomIn.duration(140)} exiting={ZoomOut.duration(100)}>
            {mode === "mic" ? <Feather name="mic" size={20} color={t.actionInk} />
              : mode === "send" ? <Feather name="arrow-up" size={20} color={t.actionInk} />
              : mode === "stop" ? <View style={{ width: 16, height: 16, borderRadius: 3, backgroundColor: "#FFFFFF" }} />
              : mode === "halt" ? <View style={{ width: 14, height: 14, borderRadius: 3, backgroundColor: t.actionInk }} />
              : <ActivityIndicator size="small" color={t.actionInk} />}
          </Animated.View>
        </Pressable>
      </Animated.View>
    </View>
  );
}
