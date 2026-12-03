import Feather from "@expo/vector-icons/Feather";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";
import { useDictation } from "../lib/dictation";
import { useNow } from "../lib/hooks";
import { journal, journalPrefix } from "../lib/journal";
import { mmss } from "../lib/logic";
import { capture } from "../lib/sync";
import { font, useTheme } from "../lib/theme";
import { Muted, Row } from "./ui";

export interface CaptureBarHandle { focusText(): void; startVoice(): void; photo(): void }

/**
 * The capture bar on every tab. Type and send; tap the mic to talk hands-free, and tap the stop
 * square to send (like the Claude app); camera for a photo. Everything goes to the outbox first,
 * so it works offline.
 */
export const CaptureBar = forwardRef<CaptureBarHandle, { onSent?: () => void; onJournal?: () => void; placeholder?: string }>(function CaptureBar({ onSent, onJournal, placeholder }, ref) {
  const t = useTheme();
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const dict = useDictation();
  const now = useNow(500);
  const seconds = dict.startedAt ? Math.max(0, (now.getTime() - dict.startedAt) / 1000) : 0;
  const [voice, setVoiceState] = useState<"idle" | "starting" | "recording">("idle");
  const voiceRef = useRef(voice);
  const setVoice = (v: typeof voice) => { voiceRef.current = v; setVoiceState(v); };

  async function beginRecording() {
    const ok = await dict.start();
    if (ok) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    return ok;
  }

  // Voice is typed out live by the phone's Google speech recognition and sent as text.
  async function finishRecording(send: boolean) {
    const wasListening = voiceRef.current !== "idle";
    setVoice("idle");
    if (!wasListening) return;
    if (!send) { dict.cancel(); return; }
    const words = await dict.stop();
    if (!words) { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); return; }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const typed = text.trim();
    const all = [typed, words].filter(Boolean).join("\n");
    const diary = !photos.length ? journalPrefix(all) : null;
    setText(""); const imgs = photos; setPhotos([]);
    if (diary) { await journal({ kind: "voice", text: diary }); onJournal?.(); return; }
    await capture({ kind: "voice", text: all, imageUris: imgs });
    onSent?.();
  }

  async function sendText() {
    const words = text.trim();
    if (!words && !photos.length) return;
    const diary = !photos.length ? journalPrefix(words) : null;
    if (diary) {
      setText("");
      await journal({ kind: "text", text: diary });
      onJournal?.();
      return;
    }
    setText(""); const imgs = photos; setPhotos([]);
    await capture({ kind: imgs.length ? "photo" : "text", text: words || null, imageUris: imgs });
    onSent?.();
  }

  async function pickPhoto(fromCamera: boolean) {
    if (fromCamera) {
      const p = await ImagePicker.requestCameraPermissionsAsync();
      if (!p.granted) { Alert.alert("Camera is off", "Allow the camera in Settings to capture photos."); return; }
    }
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.6, allowsMultipleSelection: !fromCamera, selectionLimit: 4 };
    const r = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (!r.canceled) setPhotos((p) => [...p, ...r.assets.map((a) => a.uri)].slice(0, 4));
  }

  function photoMenu() {
    Alert.alert("Add a photo", undefined, [
      { text: "Camera", onPress: () => void pickPhoto(true) },
      { text: "Gallery", onPress: () => void pickPhoto(false) },
      { text: "Cancel", style: "cancel" },
    ]);
  }

  useImperativeHandle(ref, () => ({
    focusText: () => input.current?.focus(),
    startVoice: () => void tapMic(),
    photo: () => void pickPhoto(true),
  }));

  // Speech recognition gave up on its own (an error, the mic taken away): back to the plain bar.
  useEffect(() => { if (!dict.listening && voiceRef.current === "recording") setVoice("idle"); }, [dict.listening]);

  /** Tap once to start listening, tap the stop square to send. */
  async function tapMic() {
    const v = voiceRef.current;
    if (v === "recording") { void finishRecording(true); return; }
    if (v === "starting") return;
    setVoice("starting");
    const ok = await beginRecording();
    setVoice(ok ? "recording" : "idle");
  }

  const recording = voice === "recording";
  const hasContent = !!text.trim() || photos.length > 0;

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, backgroundColor: t.bg, borderTopWidth: 1, borderTopColor: t.line, gap: 6 }}>
      {photos.length ? (
        <Row>
          <Muted>{photos.length} photo{photos.length > 1 ? "s" : ""} attached</Muted>
          <Pressable onPress={() => setPhotos([])} accessibilityRole="button"><Muted style={{ textDecorationLine: "underline" }}>Remove</Muted></Pressable>
        </Row>
      ) : null}
      {recording ? (
        <Row gap={8}>
          <Pressable onPress={() => void finishRecording(false)} accessibilityLabel="Discard recording"
            style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: t.surface, borderWidth: 1, borderColor: t.line }}>
            <Feather name="x" size={20} color={t.ink} />
          </Pressable>
          <Row style={{ flex: 1, minHeight: 44, paddingHorizontal: 12, borderRadius: 22, backgroundColor: t.surface, borderWidth: 1, borderColor: t.line }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.critical }} />
            <Text style={{ fontFamily: font.mono, fontSize: 15, color: t.ink }}>{mmss(seconds)}</Text>
            <Muted style={{ flex: 1 }} numberOfLines={2}>{dict.live ? dict.live : "Listening… tap ■ to send"}</Muted>
          </Row>
          <View style={{ width: 44 }} />
        </Row>
      ) : (
        <Row gap={8}>
          <Pressable onPress={photoMenu} accessibilityLabel="Add photo" style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: t.surface, borderWidth: 1, borderColor: t.line }}>
            <Feather name="camera" size={18} color={t.ink} />
          </Pressable>
          <TextInput
            ref={input} value={text} onChangeText={setText} placeholder={placeholder ?? "Tell Magnus anything…"} placeholderTextColor={t.muted}
            multiline style={{
              flex: 1, minHeight: 44, maxHeight: 120, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, borderRadius: 22,
              backgroundColor: t.surface, borderWidth: 1, borderColor: t.line, color: t.ink, fontFamily: font.body, fontSize: 16,
            }}
            accessibilityLabel="Capture"
          />
          {hasContent ? (
            <Pressable onPress={() => void sendText()} accessibilityLabel="Send"
              style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: t.action }}>
              <Feather name="arrow-up" size={20} color={t.actionInk} />
            </Pressable>
          ) : <View style={{ width: 44 }} />}
        </Row>
      )}
      {!hasContent || recording ? (
        <Pressable onPress={() => void tapMic()} disabled={voice === "starting"}
          style={({ pressed }) => ({ position: "absolute", right: 12, bottom: 8, width: 44, height: 44, borderRadius: 22,
            alignItems: "center", justifyContent: "center", backgroundColor: recording ? t.critical : t.action, opacity: pressed || voice === "starting" ? 0.7 : 1 })}
          accessibilityRole="button" accessibilityLabel={recording ? "Stop and send voice note" : "Record a voice note"}>
          {recording ? <View style={{ width: 16, height: 16, borderRadius: 3, backgroundColor: "#FFFFFF" }} /> : <Feather name="mic" size={20} color={t.actionInk} />}
        </Pressable>
      ) : null}
    </View>
  );
});
