import React, { useEffect, useMemo, useState } from "react";
import { Dimensions, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { font, palettes } from "../lib/theme";

/**
 * The New Year journey's look: always the dark LifeOS palette with warm glows behind it, big
 * Bricolage numbers, pillar colours and a confetti finish. Its own buttons and fields, so it looks
 * the same whatever theme the phone is in.
 */
export const Y = {
  ...palettes.dark,
  glowA: "#F2B544", glowB: "#F07A9B", glowC: "#7D8CF0", glowD: "#3FC48D",
  card: "rgba(24,34,46,0.86)", cardLine: "rgba(141,154,168,0.22)", ink2: "#C4CDD8",
};

/** Soft colour glows on the dark background. `tone` shifts which colours lead, step by step. */
export function Glow({ tone = 0 }: { tone?: number }) {
  const { width, height } = Dimensions.get("window");
  const sets = [
    [Y.glowA, Y.glowB, Y.glowC], [Y.glowB, Y.glowC, Y.glowA], [Y.glowC, Y.glowD, Y.glowB], [Y.glowD, Y.glowA, Y.glowC],
  ];
  const [a, b, c] = sets[Math.abs(tone) % sets.length]!;
  const drift = useSharedValue(0);
  useEffect(() => {
    drift.value = withRepeat(withTiming(1, { duration: 9000, easing: Easing.inOut(Easing.quad) }), -1, true);
  }, [drift]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: -20 + drift.value * 40 }, { scale: 1 + drift.value * 0.06 }] }));
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: Y.bg }]}>
      <Animated.View style={[StyleSheet.absoluteFill, style]}>
        <Svg width={width} height={height + 80}>
          <Defs>
            <RadialGradient id="ga" cx="15%" cy="12%" r="60%"><Stop offset="0" stopColor={a} stopOpacity="0.45" /><Stop offset="1" stopColor={a} stopOpacity="0" /></RadialGradient>
            <RadialGradient id="gb" cx="95%" cy="40%" r="55%"><Stop offset="0" stopColor={b} stopOpacity="0.32" /><Stop offset="1" stopColor={b} stopOpacity="0" /></RadialGradient>
            <RadialGradient id="gc" cx="30%" cy="95%" r="60%"><Stop offset="0" stopColor={c} stopOpacity="0.32" /><Stop offset="1" stopColor={c} stopOpacity="0" /></RadialGradient>
          </Defs>
          <Rect x="0" y="0" width={width} height={height + 80} fill="url(#ga)" />
          <Rect x="0" y="0" width={width} height={height + 80} fill="url(#gb)" />
          <Rect x="0" y="0" width={width} height={height + 80} fill="url(#gc)" />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** A number that counts up when it appears. */
export function CountUp({ to, style, delay = 0 }: { to: number; style?: object; delay?: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (to <= 0) { setN(0); return; }
    let raf = 0; let start = 0;
    const dur = 900 + Math.min(900, to * 4);
    const tick = (ts: number) => {
      if (!start) start = ts;
      const p = Math.min(1, (ts - start - delay) / dur);
      if (p > 0) setN(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, delay]);
  return <Text style={[{ fontFamily: font.headingBold, fontSize: 40, lineHeight: 44, color: Y.ink }, style]}>{n.toLocaleString("en-IN")}</Text>;
}

export function YButton({ title, onPress, kind = "primary", disabled, busy, style, color }: {
  title: string; onPress?: () => void; kind?: "primary" | "secondary" | "ghost"; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle>; color?: string;
}) {
  const bg = kind === "primary" ? (color ?? Y.action) : kind === "secondary" ? "rgba(232,237,243,0.08)" : "transparent";
  const fg = kind === "primary" ? Y.actionInk : Y.ink;
  return (
    <Pressable onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => [{
        backgroundColor: bg, borderRadius: 16, minHeight: 54, paddingHorizontal: 20, alignItems: "center", justifyContent: "center",
        opacity: disabled ? 0.4 : pressed ? 0.82 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
        borderWidth: kind === "ghost" ? 1 : 0, borderColor: Y.cardLine,
      }, style]}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 17, color: fg }}>{busy ? "…" : title}</Text>
    </Pressable>
  );
}

export function YChip({ label, selected, onPress, color, big }: { label: string; selected?: boolean; onPress?: () => void; color?: string; big?: boolean }) {
  const c = color ?? Y.action;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }}
      style={({ pressed }) => ({
        paddingHorizontal: big ? 18 : 14, minHeight: big ? 48 : 38, borderRadius: big ? 24 : 19, justifyContent: "center",
        backgroundColor: selected ? c : "rgba(232,237,243,0.06)", borderWidth: 1, borderColor: selected ? c : Y.cardLine,
        transform: [{ scale: pressed ? 0.96 : 1 }],
      })}>
      <Text style={{ fontFamily: big ? font.heading : font.bodyMedium, fontSize: big ? 19 : 15, color: selected ? Y.actionInk : Y.ink }}>{label}</Text>
    </Pressable>
  );
}

export function YField({ label, style, ...p }: TextInputProps & { label?: string }) {
  return (
    <View style={{ gap: 6 }}>
      {label ? <YLabel>{label}</YLabel> : null}
      <TextInput placeholderTextColor={Y.muted} {...p}
        style={[{
          fontFamily: font.body, fontSize: 16, color: Y.ink, backgroundColor: "rgba(15,22,32,0.6)", borderWidth: 1, borderColor: Y.cardLine,
          borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, minHeight: 50,
        }, style]} />
    </View>
  );
}

export function YLabel({ children, color }: { children: React.ReactNode; color?: string }) {
  return <Text style={{ fontFamily: font.bodySemi, fontSize: 11, letterSpacing: 1.2, textTransform: "uppercase", color: color ?? Y.muted }}>{children}</Text>;
}

export function YTitle({ children, size = 34 }: { children: React.ReactNode; size?: number }) {
  return <Text style={{ fontFamily: font.headingBold, fontSize: size, lineHeight: size * 1.12, color: Y.ink, letterSpacing: -0.6 }}>{children}</Text>;
}

export function YBody({ children, color, style }: { children: React.ReactNode; color?: string; style?: object }) {
  return <Text style={[{ fontFamily: font.body, fontSize: 16, lineHeight: 23, color: color ?? Y.ink2 }, style]}>{children}</Text>;
}

export function YCard({ children, edge, style }: { children: React.ReactNode; edge?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{
      backgroundColor: Y.card, borderRadius: 20, borderWidth: 1, borderColor: Y.cardLine, padding: 16, gap: 10,
      ...(edge ? { borderLeftWidth: 4, borderLeftColor: edge } : null),
    }, style]}>{children}</View>
  );
}

const CONFETTI_COLORS = [Y.glowA, Y.glowB, Y.glowC, Y.glowD, "#FFFFFF"];

function Piece({ i, width, height }: { i: number; width: number; height: number }) {
  const seed = useMemo(() => ({
    x: Math.random() * width, drift: (Math.random() - 0.5) * 120, delay: Math.random() * 500, dur: 2200 + Math.random() * 1600,
    size: 6 + Math.random() * 8, spin: (Math.random() - 0.5) * 900, color: CONFETTI_COLORS[i % CONFETTI_COLORS.length]!, round: i % 3 === 0,
  }), [i, width]);
  const p = useSharedValue(0);
  useEffect(() => { p.value = withDelay(seed.delay, withTiming(1, { duration: seed.dur, easing: Easing.out(Easing.quad) })); }, [p, seed]);
  const style = useAnimatedStyle(() => ({
    opacity: p.value < 0.85 ? 1 : (1 - p.value) / 0.15,
    transform: [
      { translateX: seed.x + seed.drift * p.value }, { translateY: -40 + (height + 80) * p.value }, { rotate: `${seed.spin * p.value}deg` },
    ],
  }));
  return <Animated.View style={[{ position: "absolute", width: seed.size, height: seed.round ? seed.size : seed.size * 0.45, borderRadius: seed.round ? seed.size : 2, backgroundColor: seed.color }, style]} />;
}

/** A one-off burst of confetti over the whole screen. Change `burst` to fire again. */
export function Confetti({ burst }: { burst: number }) {
  const { width, height } = Dimensions.get("window");
  if (!burst) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} key={burst}>
      {Array.from({ length: 70 }, (_, i) => <Piece key={i} i={i} width={width} height={height} />)}
    </View>
  );
}

/** A gentle pulse, for the big year on the first and last screens. */
export function Pulse({ children }: { children: React.ReactNode }) {
  const s = useSharedValue(1);
  useEffect(() => {
    s.value = withRepeat(withSequence(withTiming(1.04, { duration: 1200 }), withTiming(1, { duration: 1200 })), -1);
  }, [s]);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}
