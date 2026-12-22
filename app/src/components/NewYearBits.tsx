import React, { useEffect, useMemo, useState } from "react";
import { Dimensions, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from "react-native-reanimated";
import { font, palettes, PILLARS, tabular } from "../lib/theme";
import { Icon, type IconName } from "./Icon";

/**
 * The New Year journey's look: the dark cloth whatever theme the phone is in, because it is a night-time
 * job at the end of the year. Every step you finish prints one more stamp along the top, so by the last
 * page you have printed the whole border. Colour still only names a pillar.
 */
export const Y = {
  ...palettes.dark,
  card: palettes.dark.surface, cardLine: palettes.dark.line, ink2: "#D3C8C6", field: palettes.dark.sunk, off: palettes.dark.raised,
  /** The letters are written on undyed cotton. */
  paper: palettes.light.surface, paperInk: palettes.light.ink, paperMuted: palettes.light.muted,
};

/** Progress as printing: one stamp per step, dyed once you've been there. */
export function StampProgress({ count, at }: { count: number; at: number }) {
  return (
    <View style={{ flex: 1, flexDirection: "row", justifyContent: "space-between" }} accessibilityRole="progressbar" accessibilityLabel={`Step ${at + 1} of ${count}`}>
      {Array.from({ length: count }, (_, i) => {
        const p = PILLARS[i % PILLARS.length]!;
        return <Icon key={i} name={p} size={i === at ? 20 : 15} color={i <= at ? Y.dye[p] : Y.line} style={{ alignSelf: "center" }} />;
      })}
    </View>
  );
}

/** The four stamps in a row, for the first and last pages. */
export function StampRow({ size = 40 }: { size?: number }) {
  return <View style={{ flexDirection: "row", gap: size * 0.4 }}>{PILLARS.map((p) => <Icon key={p} name={p} size={size} color={Y.dye[p]} />)}</View>;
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
  return <Text style={[{ fontFamily: font.headingBold, fontSize: 40, lineHeight: 48, color: Y.ink, ...tabular }, style]}>{n.toLocaleString("en-IN")}</Text>;
}

export function YButton({ title, onPress, kind = "primary", disabled, busy, style, color }: {
  title: string; onPress?: () => void; kind?: "primary" | "secondary" | "ghost"; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle>; color?: string;
}) {
  const bg = kind === "primary" ? (color ?? Y.action) : kind === "secondary" ? Y.raised : "transparent";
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

export function YChip({ label, selected, onPress, color, big, icon }: { icon?: IconName; label: string; selected?: boolean; onPress?: () => void; color?: string; big?: boolean }) {
  const c = color ?? Y.action;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }}
      style={({ pressed }) => ({
        paddingHorizontal: big ? 18 : 14, minHeight: big ? 48 : 38, borderRadius: big ? 14 : 12, alignItems: "center", flexDirection: "row", gap: 8,
        backgroundColor: selected ? c : Y.off,
        transform: [{ scale: pressed ? 0.96 : 1 }],
      })}>
      {icon ? <Icon name={icon} size={big ? 20 : 16} color={selected ? Y.actionInk : color ?? Y.muted} /> : null}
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
          fontFamily: font.body, fontSize: 16, color: Y.ink, backgroundColor: Y.field, borderWidth: 1, borderColor: Y.cardLine,
          borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, minHeight: 50,
        }, style]} />
    </View>
  );
}

export function YLabel({ children, color }: { children: React.ReactNode; color?: string }) {
  return <Text style={{ fontFamily: font.bodySemi, fontSize: 14, lineHeight: 19, color: color ?? Y.muted }}>{children}</Text>;
}

export function YTitle({ children, size = 34 }: { children: React.ReactNode; size?: number }) {
  return <Text style={{ fontFamily: font.headingBold, fontSize: size, lineHeight: Math.round(size * 1.24), color: Y.ink, letterSpacing: -0.3 }}>{children}</Text>;
}

export function YBody({ children, color, style }: { children: React.ReactNode; color?: string; style?: object }) {
  return <Text style={[{ fontFamily: font.body, fontSize: 16, lineHeight: 23, color: color ?? Y.ink2 }, style]}>{children}</Text>;
}

export function YCard({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{
      backgroundColor: Y.card, borderRadius: 20, padding: 16, gap: 10,
    }, style]}>{children}</View>
  );
}

function Piece({ i, width, height }: { i: number; width: number; height: number }) {
  const seed = useMemo(() => ({
    x: Math.random() * width, drift: (Math.random() - 0.5) * 120, delay: Math.random() * 500, dur: 2200 + Math.random() * 1600,
    size: 14 + Math.random() * 16, spin: (Math.random() - 0.5) * 540, stamp: PILLARS[i % PILLARS.length]!,
  }), [i, width]);
  const p = useSharedValue(0);
  useEffect(() => { p.value = withDelay(seed.delay, withTiming(1, { duration: seed.dur, easing: Easing.out(Easing.quad) })); }, [p, seed]);
  const style = useAnimatedStyle(() => ({
    opacity: p.value < 0.85 ? 1 : (1 - p.value) / 0.15,
    transform: [
      { translateX: seed.x + seed.drift * p.value }, { translateY: -40 + (height + 80) * p.value }, { rotate: `${seed.spin * p.value}deg` },
    ],
  }));
  return <Animated.View style={[{ position: "absolute" }, style]}><Icon name={seed.stamp} size={seed.size} color={Y.dye[seed.stamp]} /></Animated.View>;
}

/** The stamps rain down once, when the year is locked in. Change `burst` to fire again. */
export function Confetti({ burst }: { burst: number }) {
  const { width, height } = Dimensions.get("window");
  if (!burst) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} key={burst}>
      {Array.from({ length: 48 }, (_, i) => <Piece key={i} i={i} width={width} height={height} />)}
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
