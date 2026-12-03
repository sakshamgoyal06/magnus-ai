import React from "react";
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type PressableProps, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { font, radius, useTheme, type Pillar } from "../lib/theme";

type TP = TextProps & { color?: string; style?: StyleProp<TextStyle> };

export function H1({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.heading, fontSize: 28, lineHeight: 34, color: color ?? t.ink, letterSpacing: -0.4 }, style]} />;
}
export function H2({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.heading, fontSize: 20, lineHeight: 26, color: color ?? t.ink }, style]} />;
}
export function H3({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.bodySemi, fontSize: 16, lineHeight: 22, color: color ?? t.ink }, style]} />;
}
export function Body({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.body, fontSize: 15, lineHeight: 21, color: color ?? t.ink }, style]} />;
}
export function Muted({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.body, fontSize: 13, lineHeight: 18, color: color ?? t.muted }, style]} />;
}
export function Label({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.bodySemi, fontSize: 11, letterSpacing: 0.9, textTransform: "uppercase", color: color ?? t.muted }, style]} />;
}
export function Mono({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.mono, fontSize: 13, color: color ?? t.muted }, style]} />;
}
export function Big({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.headingBold, fontSize: 44, lineHeight: 48, color: color ?? t.ink }, style]} />;
}

export function Screen({ children, scroll = true, pad = true, header, footer, refreshControl, inTabs = false }: {
  children: React.ReactNode; scroll?: boolean; pad?: boolean; header?: React.ReactNode; footer?: React.ReactNode;
  /** Tab screens: the tab bar already moves up with the keyboard, so don't pad twice. */
  inTabs?: boolean;
  refreshControl?: React.ComponentProps<typeof ScrollView>["refreshControl"];
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  // Screens outside the tabs have no tab bar under them, so leave room for the system navigation bar.
  const inner = pad ? { paddingHorizontal: 16, paddingBottom: 24 + insets.bottom } : null;
  return (
    // Android draws edge to edge, so the window no longer shrinks for the keyboard: pad for it ourselves.
    <KeyboardAvoidingView behavior="padding" enabled={!inTabs} style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top }}>
      {header}
      {scroll
        ? <ScrollView contentContainerStyle={[inner, { gap: 12, paddingTop: 8 }]} keyboardShouldPersistTaps="handled" refreshControl={refreshControl}>{children}</ScrollView>
        : <View style={[{ flex: 1 }, inner]}>{children}</View>}
      {footer}
    </KeyboardAvoidingView>
  );
}

export function Card({ children, style, edge, onPress }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; edge?: string; onPress?: () => void }) {
  const t = useTheme();
  const base: ViewStyle = {
    backgroundColor: t.surface, borderRadius: radius, borderWidth: 1, borderColor: t.line, padding: 16, gap: 8,
    ...(edge ? { borderLeftWidth: 3, borderLeftColor: edge } : null),
  };
  if (onPress) return <Pressable onPress={onPress} style={({ pressed }) => [base, pressed && { opacity: 0.85 }, style]}>{children}</Pressable>;
  return <View style={[base, style]}>{children}</View>;
}

export function Row({ children, style, gap = 8 }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; gap?: number }) {
  return <View style={[{ flexDirection: "row", alignItems: "center", gap }, style]}>{children}</View>;
}

export function PillarDot({ pillar, size = 8 }: { pillar: Pillar | null | undefined; size?: number }) {
  const t = useTheme();
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: pillar ? t.pillar[pillar] : t.line }} />;
}

export function Button({ title, onPress, kind = "primary", disabled, busy, small, icon, style }: {
  title: string; onPress?: PressableProps["onPress"]; kind?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean; busy?: boolean; small?: boolean; icon?: string; style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const bg = kind === "primary" ? t.action : kind === "secondary" ? t.sunk : kind === "danger" ? t.critical : "transparent";
  const fg = kind === "primary" ? t.actionInk : kind === "danger" ? "#FFFFFF" : t.ink;
  return (
    <Pressable
      onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => [{
        backgroundColor: bg, borderRadius: small ? 12 : 14, paddingHorizontal: small ? 12 : 18,
        minHeight: small ? 36 : 48, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1, borderWidth: kind === "ghost" ? 1 : 0, borderColor: t.line,
      }, style]}
    >
      {busy ? <ActivityIndicator color={fg} /> : (
        <Text style={{ fontFamily: font.bodySemi, fontSize: small ? 14 : 16, color: fg }}>{icon ? `${icon}  ` : ""}{title}</Text>
      )}
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, color }: { label: string; selected?: boolean; onPress?: () => void; color?: string }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }}
      style={{
        paddingHorizontal: 12, minHeight: 34, borderRadius: 17, justifyContent: "center",
        backgroundColor: selected ? (color ?? t.action) : t.surface, borderWidth: 1, borderColor: selected ? (color ?? t.action) : t.line,
      }}>
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 14, color: selected ? (color ? "#FFFFFF" : t.actionInk) : t.ink }}>{label}</Text>
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label?: string; hint?: string }) {
  const t = useTheme();
  const { label, hint, style, ...rest } = props;
  return (
    <View style={{ gap: 6 }}>
      {label ? <Label>{label}</Label> : null}
      <TextInput
        placeholderTextColor={t.muted}
        {...rest}
        style={[{
          fontFamily: font.body, fontSize: 16, color: t.ink, backgroundColor: t.surface, borderWidth: 1, borderColor: t.line,
          borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48,
        }, style]}
      />
      {hint ? <Muted>{hint}</Muted> : null}
    </View>
  );
}

export function Divider() {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth * 2, backgroundColor: t.line }} />;
}

export function Sheet({ visible, onClose, children, title }: { visible: boolean; onClose: () => void; children: React.ReactNode; title?: string }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.35)" }} onPress={onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior="padding" style={{ maxHeight: "88%" }}>
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 16, paddingBottom: 16 + insets.bottom, gap: 12 }}>
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: t.line }} />
        {title ? <H2>{title}</H2> : null}
        <ScrollView contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Empty({ title, line, action }: { title: string; line?: string; action?: React.ReactNode }) {
  return (
    <View style={{ alignItems: "center", paddingVertical: 32, gap: 6 }}>
      <H3>{title}</H3>
      {line ? <Muted style={{ textAlign: "center" }}>{line}</Muted> : null}
      {action}
    </View>
  );
}

export function Pill({ text, color }: { text: string; color?: string }) {
  const t = useTheme();
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: color ? color + "22" : t.sunk }}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 12, color: color ?? t.muted }}>{text}</Text>
    </View>
  );
}

export function ProgressBar({ value, color }: { value: number; color?: string }) {
  const t = useTheme();
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: t.sunk, overflow: "hidden" }}>
      <View style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, height: 6, backgroundColor: color ?? t.ink }} />
    </View>
  );
}
