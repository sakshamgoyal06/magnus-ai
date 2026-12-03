import Feather from "@expo/vector-icons/Feather";
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from "expo-audio";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import React, { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";
import { journal, journalPrefix } from "../lib/journal";
import { mmss } from "../lib/logic";
import { capture } from "../lib/sync";
import { font, useTheme } from "../lib/theme";
import { Muted, Row } from "./ui";

export interface CaptureBarHandle { focusText(): void; startVoice(): void; photo(): void }

/**
 * The capture bar on every tab. Type and send; hold the mic to talk (slide left to cancel, slide
 * up to lock); camera for a photo. Everything goes to the outbox first, so it works offline.
 */
export const CaptureBar = forwardRef<CaptureBarHandle, { onSent?: () => void; onJournal?: () => void; placeholder?: string }>(function CaptureBar({ onSent, onJournal, placeholder }, ref) {
  const t = useTheme();
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const rec = useAudioRecorderState(recorder, 250);
  const [voice, setVoiceState] = useState<"idle" | "holding" | "locked" | "cancel">("idle");
  const voiceRef = useRef(voice);
  const setVoice = (v: typeof voice) => { voiceRef.current = v; setVoiceState(v); };
  const start = useRef({ x: 0, y: 0, at: 0 });
  const pressing = useRef(false);

  async function beginRecording() {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Microphone is off", "Allow the microphone in Settings to send voice notes.");
      return false;
    }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    return true;
  }

  async function finishRecording(send: boolean) {
    const wasRecording = recorder.isRecording || rec.isRecording;
    setVoice("idle");
    if (!wasRecording) return;
    await recorder.stop();
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    const uri = recorder.uri;
    const seconds = rec.durationMillis / 1000;
    if (!send || !uri) return;
    if (seconds < 0.8) { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); return; }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await capture({ kind: "voice", audioUri: uri, text: text.trim() || null, imageUris: photos });
    setText(""); setPhotos([]);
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
    startVoice: () => { void beginRecording().then((ok) => ok && setVoice("locked")); },
    photo: () => void pickPhoto(true),
  }));

  const recording = voice !== "idle";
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
        <Row style={{ minHeight: 48, paddingHorizontal: 12, borderRadius: 24, backgroundColor: voice === "cancel" ? t.critical + "22" : t.surface, borderWidth: 1, borderColor: t.line }}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.critical }} />
          <Text style={{ fontFamily: font.mono, fontSize: 15, color: t.ink }}>{mmss(rec.durationMillis / 1000)}</Text>
          <Muted style={{ flex: 1 }}>
            {voice === "cancel" ? "Release to cancel" : voice === "locked" ? "Recording. Tap send when done." : "← slide to cancel · ↑ slide to lock"}
          </Muted>
          {voice === "locked" ? (
            <Row>
              <Pressable onPress={() => void finishRecording(false)} style={{ padding: 8 }} accessibilityLabel="Cancel recording"><Text style={{ color: t.muted, fontSize: 15, fontFamily: font.bodySemi }}>Cancel</Text></Pressable>
              <Pressable onPress={() => void finishRecording(true)} accessibilityLabel="Send voice note"
                style={{ backgroundColor: t.action, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8 }}>
                <Text style={{ color: t.actionInk, fontFamily: font.bodySemi }}>Send</Text>
              </Pressable>
            </Row>
          ) : null}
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
      {!hasContent && voice !== "locked" ? (
        <View
          style={{ position: "absolute", right: 12, bottom: 8, width: recording ? 64 : 44, height: recording ? 64 : 44, borderRadius: 32,
            alignItems: "center", justifyContent: "center", backgroundColor: recording ? t.critical : t.action, }}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={(e) => {
            start.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, at: Date.now() };
            pressing.current = true;
            void beginRecording().then((ok) => {
              if (!ok) return;
              if (pressing.current) setVoice("holding");
              else void recorder.stop().catch(() => {}); // let go before the mic was ready: treat as a tap
            });
          }}
          onResponderMove={(e) => {
            const dx = e.nativeEvent.pageX - start.current.x;
            const dy = e.nativeEvent.pageY - start.current.y;
            const v = voiceRef.current;
            if (v === "idle" || v === "locked") return;
            if (dy < -70) { setVoice("locked"); void Haptics.selectionAsync(); }
            else if (dx < -90) { if (v !== "cancel") { setVoice("cancel"); void Haptics.selectionAsync(); } }
            else if (v === "cancel") setVoice("holding");
          }}
          onResponderRelease={() => {
            pressing.current = false;
            const v = voiceRef.current;
            if (v === "locked") return;
            const quick = Date.now() - start.current.at <= 600;
            void finishRecording(v === "holding" && !quick);
            if (quick) Alert.alert("Hold to talk", "Keep the mic pressed while you speak. Slide up to keep recording hands-free.");
          }}
          accessibilityRole="button" accessibilityLabel="Hold to record a voice note"
        >
          <Feather name="mic" size={recording ? 26 : 20} color={recording ? "#FFFFFF" : t.actionInk} />
        </View>
      ) : null}
    </View>
  );
});
