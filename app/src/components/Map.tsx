import Constants from "expo-constants";
import React, { forwardRef } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "../lib/theme";
import { Icon } from "./Icon";
import { Muted } from "./ui";

/** The Google map exists in builds made with the Maps key; other builds show a note in its place. */
export const mapsReady = !!(Constants.expoConfig?.extra as { mapsReady?: boolean } | undefined)?.mapsReady;

type GM = typeof import("expo-maps").GoogleMaps;
let google: GM | null = null;
if (mapsReady) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    google = (require("expo-maps") as typeof import("expo-maps")).GoogleMaps;
  } catch {
    google = null;
  }
}

export type MapProps = import("expo-maps").GoogleMaps.MapProps;
export type MapRef = import("expo-maps").GoogleMaps.MapView;

/** A Google map, or a quiet placeholder when this build has no Maps key. */
export const Map = forwardRef<MapRef, Omit<MapProps, "ref"> & { style?: StyleProp<ViewStyle> }>(function Map(props, ref) {
  const t = useTheme();
  if (!google) {
    return (
      <View style={[{ alignItems: "center", justifyContent: "center", backgroundColor: t.sunk, borderRadius: 16, padding: 16, gap: 8 }, props.style]}>
        <Icon name="map-trifold" size={36} color={t.muted} />
        <Muted style={{ textAlign: "center" }}>The map shows in the next app build. Search, pins and routes work below.</Muted>
      </View>
    );
  }
  const View_ = google.View;
  return <View_ ref={ref} colorScheme={t.dark ? google.MapColorScheme.DARK : google.MapColorScheme.LIGHT} {...props} />;
});
