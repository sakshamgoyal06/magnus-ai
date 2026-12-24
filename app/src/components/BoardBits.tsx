import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import React from "react";
import { Alert, Linking, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { Icon, Print } from "./Icon";
import { pictureSource, type BoardCard } from "../lib/board";
import { PICKER_OPTS, preparePhoto } from "../lib/photos";
import { font, useTheme } from "../lib/theme";

/** A card's picture, or its pillar's block print while there is none (or it hasn't loaded). */
export function CardPicture({ card, style, rounded = 14, children }: {
  card: Pick<BoardCard, "imageUrl" | "image_path" | "pillar">; style?: StyleProp<ViewStyle>; rounded?: number; children?: React.ReactNode;
}) {
  const t = useTheme();
  const src = pictureSource(card);
  return (
    <View style={[{ borderRadius: rounded, overflow: "hidden", backgroundColor: t.dye[card.pillar] }, style]}>
      {src ? (
        <Image source={src} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} contentFit="cover" transition={150} accessibilityIgnoresInvertColors />
      ) : (
        <Print name={card.pillar} color={t.onDye} />
      )}
      {children}
    </View>
  );
}

/** "Came true" or "Close enough" on a picture. */
export function Stamp({ kind }: { kind: BoardCard["came_true_kind"] }) {
  const t = useTheme();
  return (
    <View style={{ position: "absolute", top: 8, left: 8, backgroundColor: t.bg, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 5, flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Icon name="check-circle" size={15} color={t.ink} />
      <Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: t.ink }}>{kind === "close_enough" ? "Close enough" : "Came true"}</Text>
    </View>
  );
}

/** Open the camera or the gallery, then shrink what they chose on the phone before it goes anywhere. Empty when they cancel. */
export async function openPictures(from: "camera" | "gallery", max: number): Promise<string[]> {
  try {
    if (from === "camera") {
      const p = await ImagePicker.requestCameraPermissionsAsync();
      if (!p.granted) {
        Alert.alert("The camera is off for LifeOS", "Turn it on in Settings, or pick from your photos.", [
          { text: "Open settings", onPress: () => void Linking.openSettings() }, { text: "OK" },
        ]);
        return [];
      }
    }
    const r = from === "camera" ? await ImagePicker.launchCameraAsync(PICKER_OPTS) : await ImagePicker.launchImageLibraryAsync(max > 1 ? { ...PICKER_OPTS, allowsMultipleSelection: true, selectionLimit: max } : PICKER_OPTS);
    if (r.canceled) return [];
    return await Promise.all(r.assets.slice(0, max).map((a) => preparePhoto(a.uri)));
  } catch (e) {
    Alert.alert("Couldn't open that", e instanceof Error ? e.message : String(e));
    return [];
  }
}

/** Ask Camera or Photos first, then the same. */
export function pickPictures(max: number, title: string, line: string): Promise<string[]> {
  return new Promise((resolve) => {
    Alert.alert(title, line, [
      { text: "Cancel", style: "cancel", onPress: () => resolve([]) },
      { text: "Camera", onPress: () => resolve(openPictures("camera", max)) },
      { text: "Photos", onPress: () => resolve(openPictures("gallery", max)) },
    ], { cancelable: true, onDismiss: () => resolve([]) });
  });
}

/** One picture for a Board card, or null when they cancel. */
export const pickPicture = async (): Promise<string | null> =>
  (await pickPictures(1, "Add a picture", "Something that shows where this goal leads."))[0] ?? null;

export function friendlyError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/No connection|took too long|Not connected/.test(m)) return "You're offline. Try again when you're back online.";
  return m;
}
