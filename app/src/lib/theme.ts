import { createContext, useContext } from "react";
import { useColorScheme } from "react-native";

export type Pillar = "health" | "wealth" | "wisdom" | "joy";

/**
 * The palette is block-printed cotton: an undyed ground, one dark ink, four dyes. See docs/design.md.
 *
 * One rule decides every colour: a colour names a pillar of life, or it warns you. Nothing else is
 * coloured. Buttons, the mic and your own messages are ink on the ground, so yellow only ever means Wealth.
 *
 * - `dye` is a pillar as a flat field (tiles, the next-up card). The same four in light and dark; `onDye` is
 *   the ink printed on it.
 * - `pillar` is a pillar as text, an icon or a thin mark on the ground, dark enough or light enough to read.
 */
const dye: Record<Pillar, string> = { health: "#6FBF73", wealth: "#EDB72F", wisdom: "#8DA2F7", joy: "#F272B6" };

const light = {
  bg: "#F6F5F2", surface: "#FFFFFF", raised: "#EAE8E3", ink: "#1F1A18", muted: "#6A6262", line: "#DFDBD5",
  action: "#1F1A18", actionInk: "#FFFFFF", critical: "#C2331A", onCritical: "#FFFFFF", sunk: "#ECEAE5", scrim: "rgba(31,26,24,0.45)",
  pillar: { health: "#28733A", wealth: "#875C00", wisdom: "#3F51C4", joy: "#B8286F" } as Record<Pillar, string>,
  dye, onDye: "#1A1416",
};
const dark: typeof light = {
  bg: "#181416", surface: "#231D20", raised: "#352C30", ink: "#F3ECE6", muted: "#ADA1A4", line: "#3B3236",
  action: "#F3ECE6", actionInk: "#181416", critical: "#FF6647", onCritical: "#1A1416", sunk: "#2C2529", scrim: "rgba(0,0,0,0.6)",
  pillar: dye,
  dye, onDye: "#1A1416",
};

export type Colors = typeof light;
export type Theme = Colors & { dark: boolean };

const themes = { light: { ...light, dark: false }, dark: { ...dark, dark: true } };

/** Screens for the end of the day are dark whatever theme the phone is in: wrap them in <Night value>. */
export const Night = createContext(false);

export function useTheme(): Theme {
  const night = useContext(Night);
  return useColorScheme() === "dark" || night ? themes.dark : themes.light;
}

export const palettes = { light, dark };

/** A colour thinned over whatever is behind it, for soft tiles and tags. */
export const tint = (hex: string, alpha = 0.16) => hex + Math.round(alpha * 255).toString(16).padStart(2, "0");

/**
 * One family, Anek Devanagari, so Hindi and English on the same line look like one voice. Five cuts, made by
 * design/fonts.py. Embedded at build time by the expo-font plugin; on Android the family is the file name.
 */
export const font = {
  heading: "LifeOS_Head",
  headingBold: "LifeOS_Bold",
  body: "LifeOS_Body",
  bodyMedium: "LifeOS_Medium",
  bodySemi: "LifeOS_Semi",
  /** Times and money: the same family with `tabular`, so digits line up in columns. */
  mono: "LifeOS_Medium",
};
export const tabular = { fontVariant: ["tabular-nums" as const] };

export const radius = 20;
export const space = (n: number) => n * 4;

export const PILLAR_LABEL: Record<Pillar, string> = { health: "Health", wealth: "Wealth", wisdom: "Wisdom", joy: "Joy" };
export const PILLARS: Pillar[] = ["health", "wealth", "wisdom", "joy"];
