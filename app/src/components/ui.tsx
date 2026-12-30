import { router } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
  type PressableProps, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { font, radius, tabular, tint, useTheme, type Pillar, type Tone } from "../lib/theme";
import { Icon, Tile, type IconName } from "./Icon";

type TP = TextProps & { color?: string; style?: StyleProp<TextStyle> };

export function H1({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.heading, fontSize: 28, lineHeight: 36, color: color ?? t.ink, letterSpacing: -0.3 }, style]} />;
}
export function H2({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.heading, fontSize: 19, lineHeight: 26, color: color ?? t.ink }, style]} />;
}
export function H3({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: color ?? t.ink }, style]} />;
}
export function Body({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.body, fontSize: 16, lineHeight: 23, color: color ?? t.ink }, style]} />;
}
export function Muted({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.body, fontSize: 14, lineHeight: 19, color: color ?? t.muted }, style]} />;
}
/** A small heading over a group. Plain sentence case: tracked capitals are harder to read and shout. */
export function Label({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.bodySemi, fontSize: 14, lineHeight: 19, color: color ?? t.muted }, style]} />;
}
/** A section title with the thing it is about in front, so a long page can be scanned by shape. */
export function Section({ icon, title, right }: { icon: IconName; title: string; right?: React.ReactNode }) {
  const t = useTheme();
  return <Row gap={10} style={{ marginTop: 8 }}><Icon name={icon} size={20} color={t.muted} /><H2 style={{ flex: 1 }}>{title}</H2>{right}</Row>;
}
/**
 * One section of a page: a panel in its section's colour, with its name inside it. Everything between its edges
 * belongs together. Put rows in it, never another Card.
 */
export function Panel({ tone = "plain", icon, title, line, right, onPress, open, children, style }: {
  tone?: Tone; icon?: IconName; title: string; line?: string | null; right?: React.ReactNode;
  /** Tapping the heading opens the section's own screen. */
  onPress?: () => void;
  /** Set when tapping the heading opens and closes the section in place instead. */
  open?: boolean; children?: React.ReactNode; style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const c = t.tone[tone];
  const head = (
    <Row gap={12} style={{ minHeight: 34 }}>
      {icon ? <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: c.dye, alignItems: "center", justifyContent: "center" }}><Icon name={icon} size={19} color={c.onDye} /></View> : null}
      <View style={{ flex: 1 }}><H2 accessibilityRole="header">{title}</H2>{line ? <Muted>{line}</Muted> : null}</View>
      {typeof right === "string" ? <Muted style={{ flexShrink: 1 }} numberOfLines={1}>{right}</Muted> : right}
      {onPress ? <Icon name={open == null ? "caret-right" : open ? "caret-up" : "caret-down"} size={16} color={t.muted} /> : null}
    </Row>
  );
  return (
    <View style={[{ backgroundColor: c.bg, borderColor: c.edge, borderWidth: 1, borderRadius: 24, padding: 14, gap: 10 }, style]}>
      {onPress ? <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={open == null ? `Open ${title}` : title} accessibilityState={open == null ? undefined : { expanded: open }} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>{head}</Pressable> : head}
      {children}
    </View>
  );
}

/** A few of many: the first `max`, then one tap for the rest. So a section stays the same size however much is in it. */
export function Few<T>({ items, max = 5, children }: { items: T[]; max?: number; children: (item: T, i: number) => React.ReactNode }) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  // One more than fits is shown, not hidden behind a button that takes the same room.
  const cut = items.length > max + 1;
  return (
    <View>
      {(cut && !all ? items.slice(0, max) : items).map(children)}
      {cut ? (
        <Pressable onPress={() => setAll(!all)} accessibilityRole="button" accessibilityState={{ expanded: all }} style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, opacity: pressed ? 0.6 : 1 })}>
          <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }}>{all ? "Show less" : `Show ${items.length - max} more`}</Text>
          <Icon name={all ? "caret-up" : "caret-down"} size={14} color={t.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** One view at a time inside a panel, with how much is in each. */
export function Segments<K extends string>({ options, value, onChange }: { options: { key: K; label: string; count?: number }[]; value: K; onChange: (k: K) => void }) {
  const t = useTheme();
  return (
    <Row gap={4} style={{ backgroundColor: t.dark ? "rgba(0,0,0,0.28)" : "rgba(31,26,24,0.07)", borderRadius: 13, padding: 4 }}>
      {options.map((o) => (
        <Pressable key={o.key} onPress={() => onChange(o.key)} accessibilityRole="tab" accessibilityState={{ selected: value === o.key }} accessibilityLabel={o.count ? `${o.label}, ${o.count}` : o.label}
          style={{ flexGrow: 1, minHeight: 36, borderRadius: 10, paddingHorizontal: 8, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", backgroundColor: value === o.key ? t.action : "transparent" }}>
          <Text numberOfLines={1} style={{ fontFamily: font.bodySemi, fontSize: 14, color: value === o.key ? t.actionInk : t.ink }}>{o.label}</Text>
          {o.count ? <Text style={{ fontFamily: font.bodyMedium, fontSize: 13, color: value === o.key ? t.actionInk : t.muted, ...tabular }}>{o.count}</Text> : null}
        </Pressable>
      ))}
    </Row>
  );
}

/** A person, by the first letter of the name you use for them. */
export function Initial({ name, size = 40 }: { name: string; size?: number }) {
  const t = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.raised, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: size * 0.42, color: t.ink }}>{Array.from(name.trim())[0]?.toUpperCase() ?? "?"}</Text>
    </View>
  );
}
/** Someone's photo, or their first letter until there is one. */
export function Avatar({ person, size = 40 }: { person: { name: string; photo?: string | null; photo_link?: string }; size?: number }) {
  const t = useTheme();
  if (!person.photo) return <Initial name={person.name} size={size} />;
  // The link changes, the photo doesn't: with the path as the key, a photo seen once shows offline too.
  return <Image source={{ uri: person.photo_link ?? "", cacheKey: person.photo }} accessibilityLabel={person.name} contentFit="cover"
    style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.sunk }} />;
}
/** Times, counts and money: digits that line up. */
export function Mono({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.mono, fontSize: 14, lineHeight: 19, color: color ?? t.muted, ...tabular }, style]} />;
}
export function Big({ color, style, ...p }: TP) {
  const t = useTheme();
  return <Text {...p} style={[{ fontFamily: font.headingBold, fontSize: 44, lineHeight: 52, color: color ?? t.ink, letterSpacing: -0.8, ...tabular }, style]} />;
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

/** The top of every screen you go into: back, and up to a couple of actions on the right. */
export function BackBar({ right, onBack, label = "Back" }: { right?: React.ReactNode; onBack?: () => void; label?: string }) {
  return (
    <Row style={{ paddingHorizontal: 8, height: 48, justifyContent: "space-between" }}>
      <IconButton icon="arrow-left" label={label} size={24} onPress={onBack ?? (() => router.back())} />
      {right ? <Row gap={0}>{right}</Row> : null}
    </Row>
  );
}

/** A bare icon you can tap: 44px of target around it, always named for a screen reader. */
export function IconButton({ icon, label, onPress, size = 22, color, disabled, style }: {
  icon: IconName; label: string; onPress: () => void; size?: number; color?: string; disabled?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.sunk : "transparent", opacity: disabled ? 0.35 : 1 }, style]}>
      <Icon name={icon} size={size} color={color ?? t.ink} />
    </Pressable>
  );
}

export function Card({ children, style, onPress }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void }) {
  const t = useTheme();
  // On the dark ground the surface is enough to see a card; on white cotton it needs its hairline.
  const base: ViewStyle = { backgroundColor: t.surface, borderRadius: radius, borderWidth: t.dark ? 0 : 1, borderColor: t.line, padding: 16, gap: 8 };
  if (onPress) return <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [base, pressed && { backgroundColor: t.sunk }, style]}>{children}</Pressable>;
  return <View style={[base, style]}>{children}</View>;
}

/** Something that wants you, once: an icon, what it is, and a caret when a tap goes somewhere. */
export function Notice({ icon, pillar, title, line, onPress, right, alarm, children }: {
  icon: IconName; pillar?: Pillar | null; title: string; line?: string | null; onPress?: () => void; right?: React.ReactNode; alarm?: boolean; children?: React.ReactNode;
}) {
  const t = useTheme();
  return (
    <Card onPress={onPress} style={{ paddingVertical: 14 }}>
      <Row gap={14}>
        <Tile name={icon} pillar={pillar} size={44} color={alarm ? t.critical : undefined} />
        <View style={{ flex: 1 }}>
          <H3>{title}</H3>
          {line ? <Muted>{line}</Muted> : null}
        </View>
        {right ?? (onPress ? <Icon name="caret-right" size={18} color={t.muted} /> : null)}
      </Row>
      {children}
    </Card>
  );
}

/** One place you can go, in a card of them. */
export function NavRow({ icon, pillar, tone, label, line, onPress, right }: { icon: IconName; pillar?: Pillar | null; tone?: Tone; label: string; line?: string | null; onPress: () => void; right?: React.ReactNode }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 54, paddingVertical: 7, opacity: pressed ? 0.6 : 1 })}>
      <Tile name={icon} pillar={pillar} tone={tone} size={38} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: font.bodyMedium, fontSize: 16, lineHeight: 22, color: t.ink }}>{label}</Text>
        {line ? <Muted>{line}</Muted> : null}
      </View>
      {right ?? <Icon name="caret-right" size={16} color={t.muted} />}
    </Pressable>
  );
}

export function Row({ children, style, gap = 8 }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; gap?: number }) {
  return <View style={[{ flexDirection: "row", alignItems: "center", gap }, style]}>{children}</View>;
}

/** The pillar's printed stamp: leaf, coin, lamp or kite. Shape as well as colour, so it reads without the colour. */
export function PillarMark({ pillar, size = 16 }: { pillar: Pillar | null | undefined; size?: number }) {
  const t = useTheme();
  if (!pillar) return <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}><View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.muted }} /></View>;
  return <Icon name={pillar} size={size} color={t.pillar[pillar]} />;
}

export function Button({ title, onPress, kind = "primary", disabled, busy, small, icon, style }: {
  title: string; onPress?: PressableProps["onPress"]; kind?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean; busy?: boolean; small?: boolean; icon?: IconName; style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const bg = kind === "primary" ? t.action : kind === "secondary" ? t.wash : kind === "danger" ? t.critical : "transparent";
  const fg = kind === "primary" ? t.actionInk : kind === "danger" ? t.onCritical : t.ink;
  return (
    <Pressable
      onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => [{
        backgroundColor: bg, borderRadius: small ? 12 : 16, paddingHorizontal: small ? 14 : 20,
        minHeight: small ? 38 : 52, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: small ? 6 : 10,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1, borderWidth: kind === "ghost" ? 1 : 0, borderColor: t.line,
      }, style]}
    >
      {busy ? <ActivityIndicator color={fg} /> : (
        <>
          {icon ? <Icon name={icon} size={small ? 16 : 20} color={fg} /> : null}
          <Text style={{ fontFamily: font.bodySemi, fontSize: small ? 15 : 17, color: fg }}>{title}</Text>
        </>
      )}
    </Pressable>
  );
}

/** A choice. With a pillar, the chosen one takes that dye; otherwise ink. */
export function Chip({ label, selected, onPress, icon, pillar }: { label: string; selected?: boolean; onPress?: () => void; icon?: IconName; pillar?: Pillar }) {
  const t = useTheme();
  const bg = selected ? (pillar ? t.dye[pillar] : t.action) : t.wash;
  const fg = selected ? (pillar ? t.onDye : t.actionInk) : t.ink;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }}
      style={({ pressed }) => ({
        paddingHorizontal: 14, minHeight: 38, borderRadius: 12, alignItems: "center", flexDirection: "row", gap: 7, backgroundColor: bg, opacity: pressed ? 0.8 : 1,
      })}>
      {icon ? <Icon name={icon} size={16} color={selected ? fg : pillar ? t.pillar[pillar] : t.muted} /> : null}
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: fg }}>{label}</Text>
    </Pressable>
  );
}

/** Equal taps side by side, icon over word: for a handful of answers to one thing. */
export function TapRow({ taps, cols }: { taps: { icon: IconName; label: string; onPress: () => void; a11y?: string }[]; cols?: number }) {
  const t = useTheme();
  const n = cols ?? taps.length;
  const rows = Array.from({ length: Math.ceil(taps.length / n) }, (_, r) => taps.slice(r * n, r * n + n));
  return (
    <View style={{ gap: 6 }}>
      {rows.map((row, r) => (
        <Row key={r} gap={6}>
          {row.map((x) => (
            <Pressable key={x.label} onPress={x.onPress} accessibilityRole="button" accessibilityLabel={x.a11y ?? x.label}
              style={({ pressed }) => ({ flex: 1, minHeight: 56, borderRadius: 12, alignItems: "center", justifyContent: "center", gap: 3, backgroundColor: pressed ? t.raised : t.wash })}>
              <Icon name={x.icon} size={18} />
              <Text numberOfLines={1} style={{ fontFamily: font.bodyMedium, fontSize: 13, color: t.ink }}>{x.label}</Text>
            </Pressable>
          ))}
          {Array.from({ length: n - row.length }, (_, i) => <View key={i} style={{ flex: 1 }} />)}
        </Row>
      ))}
    </View>
  );
}

/** On is ink, off is cloth. Android's own switch comes in teal, which here would mean nothing. */
export function Toggle(props: { value: boolean; onValueChange: (v: boolean) => void; label: string }) {
  const t = useTheme();
  return <Switch value={props.value} onValueChange={props.onValueChange} accessibilityLabel={props.label} trackColor={{ true: t.action, false: t.line }} thumbColor={props.value ? t.bg : t.muted} />;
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
          borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48,
        }, style]}
      />
      {hint ? <Muted>{hint}</Muted> : null}
    </View>
  );
}

export function Divider({ tone = "plain" }: { tone?: Tone }) {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth * 2, backgroundColor: t.tone[tone].edge }} />;
}

export function Sheet({ visible, onClose, children, title }: { visible: boolean; onClose: () => void; children: React.ReactNode; title?: string }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={onClose} accessibilityLabel="Close" />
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

export function Empty({ title, line, action, icon }: { title: string; line?: string; action?: React.ReactNode; icon?: IconName }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: "center", paddingVertical: 36, paddingHorizontal: 16, gap: 8 }}>
      {icon ? <Icon name={icon} size={44} color={t.line} style={{ marginBottom: 4 }} /> : null}
      <H3 style={{ textAlign: "center" }}>{title}</H3>
      {line ? <Muted style={{ textAlign: "center" }}>{line}</Muted> : null}
      {action}
    </View>
  );
}

export function Pill({ text, color, icon }: { text: string; color?: string; icon?: IconName }) {
  const t = useTheme();
  return (
    <View style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 8, backgroundColor: color ? tint(color) : t.wash, flexDirection: "row", alignItems: "center", gap: 5 }}>
      {icon ? <Icon name={icon} size={13} color={color ?? t.muted} /> : null}
      <Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: color ?? t.muted }}>{text}</Text>
    </View>
  );
}

export function ProgressBar({ value, color }: { value: number; color?: string }) {
  const t = useTheme();
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: t.wash, overflow: "hidden" }}>
      <View style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, height: 8, borderRadius: 4, backgroundColor: color ?? t.ink }} />
    </View>
  );
}
