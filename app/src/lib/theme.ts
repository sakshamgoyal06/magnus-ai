import { useColorScheme } from "react-native";

export type Pillar = "health" | "wealth" | "wisdom" | "joy";

const light = {
  bg: "#F4F5F1", surface: "#FFFFFF", ink: "#161A17", muted: "#6B736C", line: "#E3E6E0",
  action: "#161A17", actionInk: "#FFFFFF", critical: "#C8413B", sunk: "#ECEEE8",
  pillar: { health: "#1F9D6B", wealth: "#C4880F", wisdom: "#4C5BD9", joy: "#E04F7A" } as Record<Pillar, string>,
};
const dark: typeof light = {
  bg: "#0F1620", surface: "#18222E", ink: "#E8EDF3", muted: "#8D9AA8", line: "#253242",
  action: "#F2B544", actionInk: "#0F1620", critical: "#F0716B", sunk: "#131C27",
  pillar: { health: "#3FC48D", wealth: "#E0A83A", wisdom: "#7D8CF0", joy: "#F07A9B" },
};

export type Colors = typeof light;

export function useTheme(): Colors & { dark: boolean } {
  const scheme = useColorScheme();
  return scheme === "dark" ? { ...dark, dark: true } : { ...light, dark: false };
}

export const palettes = { light, dark };

// Fonts are embedded at build time by the expo-font plugin; on Android the family is the file name.
export const font = {
  heading: "BricolageGrotesque_600SemiBold",
  headingBold: "BricolageGrotesque_700Bold",
  body: "Figtree_400Regular",
  bodyMedium: "Figtree_500Medium",
  bodySemi: "Figtree_600SemiBold",
  mono: "JetBrainsMono_500Medium",
};

export const radius = 16;
export const space = (n: number) => n * 4;

export const PILLAR_LABEL: Record<Pillar, string> = { health: "Health", wealth: "Wealth", wisdom: "Wisdom", joy: "Joy" };
export const PILLARS: Pillar[] = ["health", "wealth", "wisdom", "joy"];
