import React, { useId } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Defs, G, Path, Pattern, Rect } from "react-native-svg";
import { GLYPHS, MARK_QUARTERS, type IconName } from "../lib/icons/glyphs";
import { PILLARS, tint, useTheme, type Pillar, type Tone } from "../lib/theme";

export type { IconName };

/** One icon. Solid shapes are things, line shapes are actions; design/icons.mjs decides which is which. */
export const Icon = React.memo(function Icon({ name, size = 20, color, style }: { name: IconName; size?: number; color?: string; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256" style={style} accessible={false}>
      <Path d={GLYPHS[name]} fill={color ?? t.ink} fillRule="evenodd" />
    </Svg>
  );
});

/**
 * An icon on a small printed block. `solid` is the full dye with dark ink, for the few things that lead a
 * screen; `soft` is the dye thinned out, for rows. With no pillar the block is plain cloth. `tone` is for a section that isn't a pillar.
 */
export function Tile({ name, pillar, tone, size = 40, kind = "soft", color, style }: {
  name: IconName; pillar?: Pillar | null; tone?: Tone; size?: number; kind?: "solid" | "soft"; color?: string; style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const of = tone ?? pillar;
  const c = of && of !== "plain" ? t.tone[of] : null;
  const bg = !c ? t.wash : kind === "solid" ? c.dye : tint(c.fg, t.dark ? 0.2 : 0.13);
  const fg = color ?? (!c ? t.ink : kind === "solid" ? c.onDye : c.fg);
  return (
    <View style={[{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: bg, alignItems: "center", justifyContent: "center" }, style]}>
      <Icon name={name} size={Math.round(size * 0.56)} color={fg} />
    </View>
  );
}

/**
 * Block print: one stamp repeated in a half-drop, the way a printer walks a block down the cloth. Fills its
 * parent. Used where there is no picture to show, never behind text you have to read closely.
 */
export function Print({ name, color, size = 34, gap = 30, opacity = 0.16 }: { name: IconName; color: string; size?: number; gap?: number; opacity?: number }) {
  const id = `print${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const step = size + gap;
  const k = size / 256;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity, overflow: "hidden" }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id={id} patternUnits="userSpaceOnUse" x={0} y={0} width={step * 2} height={step} viewBox={`0 0 ${step * 2} ${step}`}>
            <G transform={`translate(${gap / 2} ${gap / 2}) scale(${k})`}><Path d={GLYPHS[name]} fill={color} fillRule="evenodd" /></G>
            <G transform={`translate(${step + gap / 2} ${gap / 2 - step / 2}) scale(${k})`}><Path d={GLYPHS[name]} fill={color} fillRule="evenodd" /></G>
            <G transform={`translate(${step + gap / 2} ${gap / 2 + step / 2}) scale(${k})`}><Path d={GLYPHS[name]} fill={color} fillRule="evenodd" /></G>
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** The Magnus mark: leaf, coin, flame, kite. `dyed` gives each its pillar's colour. */
export function MagnusMark({ size = 24, dyed, color }: { size?: number; dyed?: boolean; color?: string }) {
  const t = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256" accessible={false}>
      {PILLARS.map((p) => <Path key={p} d={MARK_QUARTERS[p]} fill={dyed ? t.dye[p] : color ?? t.ink} />)}
    </Svg>
  );
}
