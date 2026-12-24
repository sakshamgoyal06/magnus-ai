import { Image } from "expo-image";
import React, { useEffect, useState } from "react";
import { Dimensions, Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import Animated, {
  FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "./Icon";
import { font, useTheme } from "../lib/theme";
import { Button, Chip, Sheet } from "./ui";

/** Pieces of the Chat tab: the long-press menu, photo viewer, text selection, thinking dots, toast. */

export interface MenuAction { icon: IconName; label: string; run: () => void; danger?: boolean }

/** Long-press on a message: a sheet with a preview of the message and its actions (Copy, Edit, Retry...). */
export function MessageMenu({ visible, onClose, preview, meta, actions }: {
  visible: boolean; onClose: () => void; preview: string; meta?: string | null; actions: MenuAction[];
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={onClose} accessibilityLabel="Close menu" />
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 10, paddingBottom: 12 + insets.bottom }}>
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: t.line, marginBottom: 12 }} />
        {preview ? (
          <View style={{ marginHorizontal: 16, marginBottom: 8, padding: 12, borderRadius: 14, backgroundColor: t.sunk }}>
            <Text numberOfLines={3} style={{ fontFamily: font.body, fontSize: 14, lineHeight: 20, color: t.ink }}>{preview}</Text>
            {meta ? <Text style={{ fontFamily: font.body, fontSize: 13, color: t.muted, marginTop: 6 }}>{meta}</Text> : null}
          </View>
        ) : null}
        {actions.map((a) => (
          <Pressable key={a.label} onPress={() => { onClose(); setTimeout(a.run, 120); }} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 20, height: 54, backgroundColor: pressed ? t.sunk : "transparent" })}>
            <Icon name={a.icon} size={22} color={a.danger ? t.critical : t.ink} />
            <Text style={{ fontFamily: font.bodyMedium, fontSize: 17, color: a.danger ? t.critical : t.ink }}>{a.label}</Text>
          </Pressable>
        ))}
      </View>
    </Modal>
  );
}

/** Tap a photo: full screen, swipe between photos, tap or X to close. */
export function PhotoViewer({ uris, cacheKeys, start, onClose }: { uris: string[]; cacheKeys?: string[]; start: number; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { width, height } = Dimensions.get("window");
  const [page, setPage] = useState(start);
  return (
    <Modal visible={uris.length > 0} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, backgroundColor: "#000" }}>
        <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}
          contentOffset={{ x: start * width, y: 0 }}
          onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))}>
          {uris.map((u, i) => (
            <Pressable key={cacheKeys?.[i] ?? u} onPress={onClose} style={{ width, height }} accessibilityLabel="Close photo">
              <Image source={{ uri: u, cacheKey: cacheKeys?.[i] }} style={{ width, height }} contentFit="contain" />
            </Pressable>
          ))}
        </ScrollView>
        <View style={{ position: "absolute", top: insets.top + 8, left: 0, right: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12 }}>
          <Text style={{ color: "#FFF", fontFamily: font.bodyMedium, fontSize: 14, paddingLeft: 8 }}>{uris.length > 1 ? `${page + 1} of ${uris.length}` : ""}</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close"
            style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.15)" }}>
            <Icon name="x" size={22} color="#FFF" />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/** Select text: the whole message, with the phone's own selection handles, to copy just a part. */
export function SelectText({ text, onClose }: { text: string | null; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={text != null} animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, height: 52 }}>
          <Text style={{ fontFamily: font.heading, fontSize: 18, color: t.ink }}>Select text</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Done">
            <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.ink }}>Done</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text selectable style={{ fontFamily: font.body, fontSize: 17, lineHeight: 26, color: t.ink }}>{text}</Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

/** Three soft dots while Magnus thinks, before the first word arrives. */
export function Thinking({ label }: { label?: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 }} accessibilityLabel="Magnus is thinking" accessibilityLiveRegion="polite">
      <View style={{ flexDirection: "row", gap: 5 }}>
        {[0, 1, 2].map((i) => <Dot key={i} delay={i * 160} color={t.muted} />)}
      </View>
      {label ? <Text style={{ fontFamily: font.body, fontSize: 13, color: t.muted }}>{label}</Text> : null}
    </View>
  );
}

function Dot({ delay, color }: { delay: number; color: string }) {
  const v = useSharedValue(0.3);
  useEffect(() => {
    v.value = withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 380 }), withTiming(0.3, { duration: 380 })), -1));
  }, [delay, v]);
  const style = useAnimatedStyle(() => ({ opacity: v.value, transform: [{ translateY: (1 - v.value) * 2 }] }));
  return <Animated.View style={[{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }, style]} />;
}

/** A small note that fades in above the chat box and away again ("Copied"). */
export function Toast({ text }: { text: string | null }) {
  const t = useTheme();
  if (!text) return null;
  return (
    <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(160)} pointerEvents="none"
      style={{ position: "absolute", bottom: 16, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6,
        paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: t.ink }}>
      <Icon name="check" size={14} color={t.bg} />
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 13, color: t.bg }}>{text}</Text>
    </Animated.View>
  );
}

const REASONS = ["Got something wrong", "Saved something I didn't ask for", "Didn't know me", "Too long", "Wrong language"];

/** Thumbs down: what was off, in a tap or a few words. Goes with the answer so the prompt can be fixed. */
export function FeedbackSheet({ visible, onClose, onSend }: { visible: boolean; onClose: () => void; onSend: (note: string) => void }) {
  const t = useTheme();
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  useEffect(() => { if (visible) { setPicked([]); setNote(""); } }, [visible]);
  return (
    <Sheet visible={visible} onClose={onClose} title="What was off?">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {REASONS.map((r) => (
          <Chip key={r} label={r} selected={picked.includes(r)} onPress={() => setPicked((p) => (p.includes(r) ? p.filter((x) => x !== r) : [...p, r]))} />
        ))}
      </View>
      <TextInput value={note} onChangeText={setNote} placeholder="Anything else (optional)" placeholderTextColor={t.muted} multiline
        style={{ minHeight: 72, borderRadius: 14, borderWidth: 1, borderColor: t.line, backgroundColor: t.surface, padding: 12,
          fontFamily: font.body, fontSize: 15, color: t.ink, textAlignVertical: "top" }} />
      <Button title="Send" onPress={() => { onSend([...picked, note.trim()].filter(Boolean).join(". ")); onClose(); }} />
    </Sheet>
  );
}
