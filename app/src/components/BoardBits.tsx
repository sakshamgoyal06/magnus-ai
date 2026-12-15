import Feather from "@expo/vector-icons/Feather";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import React from "react";
import { Alert, Linking, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { pictureSource, type BoardCard } from "../lib/board";
import { PICKER_OPTS, preparePhoto } from "../lib/photos";
import { font, useTheme } from "../lib/theme";

/** A card's picture, or a calm tint in its pillar colour while there is none (or it hasn't loaded). */
export function CardPicture({ card, style, rounded = 14, children }: {
  card: Pick<BoardCard, "imageUrl" | "image_path" | "pillar">; style?: StyleProp<ViewStyle>; rounded?: number; children?: React.ReactNode;
}) {
  const t = useTheme();
  const src = pictureSource(card);
  return (
    <View style={[{ borderRadius: rounded, overflow: "hidden", backgroundColor: t.pillar[card.pillar] + "33" }, style]}>
      {src ? (
        <Image source={src} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} contentFit="cover" transition={150} accessibilityIgnoresInvertColors />
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Feather name="image" size={22} color={t.pillar[card.pillar]} />
        </View>
      )}
      {children}
    </View>
  );
}

/** "CAME TRUE" / "CLOSE ENOUGH" on a picture. */
export function Stamp({ kind }: { kind: BoardCard["came_true_kind"] }) {
  const t = useTheme();
  return (
    <View style={{ position: "absolute", top: 8, left: 8, backgroundColor: t.bg + "E6", borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 }}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 11, letterSpacing: 0.8, color: t.action }}>
        {kind === "close_enough" ? "CLOSE ENOUGH" : "CAME TRUE"}
      </Text>
    </View>
  );
}

/**
 * Ask Camera or Photos, then shrink the picture on the phone before it goes anywhere.
 * Resolves to null when they cancel.
 */
export function pickPicture(): Promise<string | null> {
  return new Promise((resolve) => {
    const go = async (camera: boolean) => {
      try {
        if (camera) {
          const p = await ImagePicker.requestCameraPermissionsAsync();
          if (!p.granted) {
            Alert.alert("The camera is off for LifeOS", "Turn it on in Settings, or pick from your photos.", [
              { text: "Open settings", onPress: () => void Linking.openSettings() }, { text: "OK" },
            ]);
            resolve(null);
            return;
          }
        }
        const r = camera ? await ImagePicker.launchCameraAsync(PICKER_OPTS) : await ImagePicker.launchImageLibraryAsync(PICKER_OPTS);
        if (r.canceled || !r.assets[0]) { resolve(null); return; }
        resolve(await preparePhoto(r.assets[0].uri));
      } catch (e) {
        Alert.alert("Couldn't open that", e instanceof Error ? e.message : String(e));
        resolve(null);
      }
    };
    Alert.alert("Add a picture", "Something that shows where this goal leads.", [
      { text: "Cancel", style: "cancel", onPress: () => resolve(null) },
      { text: "Camera", onPress: () => void go(true) },
      { text: "Photos", onPress: () => void go(false) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}

export function friendlyError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/No connection|took too long|Not connected/.test(m)) return "You're offline. Try again when you're back online.";
  return m;
}
