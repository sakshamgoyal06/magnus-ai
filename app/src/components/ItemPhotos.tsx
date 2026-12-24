import { Image } from "expo-image";
import React, { useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { api } from "../lib/api";
import { emit } from "../lib/bus";
import { patchCachedItem } from "../lib/db";
import { newId } from "../lib/sync";
import { useTheme } from "../lib/theme";
import type { Item } from "../lib/types";
import { friendlyError, pickPictures } from "./BoardBits";
import { PhotoViewer } from "./ChatParts";
import { Icon } from "./Icon";
import { Card, Label, Row } from "./ui";

/** Same limit as the server. */
const MAX = 10;

/** The photos kept with an item. Tap one to see it full screen. With onRemove, each has a × on it. */
export function PhotoStrip({ item, size = 72, onRemove, busy, children }: {
  item: Pick<Item, "id" | "photos" | "photo_links">; size?: number; onRemove?: (path: string) => void; busy?: string | null; children?: React.ReactNode;
}) {
  const t = useTheme();
  const [open, setOpen] = useState<number | null>(null);
  // Some answers (a status change, an edit) come without links: keep the ones already seen.
  const seen = useRef<Record<string, string>>({});
  Object.assign(seen.current, item.photo_links);
  const paths = item.photos ?? [];
  if (!paths.length && !children) return null;
  // The link changes, the photo doesn't: the path is the cache key, so a photo seen once shows offline too.
  const sources = paths.map((p) => ({ uri: seen.current[p] ?? "", cacheKey: p }));
  return (
    <Row gap={8} style={{ flexWrap: "wrap" }}>
      {paths.map((p, i) => (
        <View key={p}>
          <Pressable onPress={() => setOpen(i)} accessibilityRole="imagebutton" accessibilityLabel={`Photo ${i + 1} of ${paths.length}, tap to open`}>
            <Image source={sources[i]} style={{ width: size, height: size, borderRadius: 12, backgroundColor: t.sunk, opacity: busy === p ? 0.4 : 1 }} contentFit="cover" />
          </Pressable>
          {onRemove && busy !== p ? (
            <Pressable onPress={() => onRemove(p)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`}
              style={{ position: "absolute", top: 4, right: 4, width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.6)" }}>
              <Icon name="x" size={14} color="#FFF" />
            </Pressable>
          ) : null}
        </View>
      ))}
      {children}
      {open != null ? <PhotoViewer uris={sources.map((s) => s.uri)} cacheKeys={paths} start={open} onClose={() => setOpen(null)} /> : null}
    </Row>
  );
}

/** Photos on a moment's page: see them, add from the camera or gallery, remove. */
export function ItemPhotosCard({ item, onChange }: { item: Item; onChange: (i: Item) => void }) {
  const t = useTheme();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const count = item.photos?.length ?? 0;
  const save = (i: Item) => { patchCachedItem(i); onChange(i); emit("items"); };

  async function add() {
    const uris = await pickPictures(MAX - count, "Add photos", "They stay with this moment.");
    if (!uris.length) return;
    setAdding(true);
    try { for (const uri of uris) save(await api.addItemPhoto(item.id, newId(), uri)); }
    catch (e) { Alert.alert("Couldn't add the photo", friendlyError(e)); }
    finally { setAdding(false); }
  }
  function remove(path: string) {
    Alert.alert("Remove this photo?", "It's deleted from LifeOS. The one in your gallery stays.", [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => {
        setRemoving(path);
        void api.removeItemPhoto(item.id, path).then(save)
          .catch((e) => Alert.alert("Couldn't remove it", friendlyError(e)))
          .finally(() => setRemoving(null));
      } },
    ]);
  }

  return (
    <Card>
      <Label>Photos</Label>
      <PhotoStrip item={item} size={88} onRemove={remove} busy={removing}>
        {count < MAX ? (
          <Pressable onPress={() => void add()} disabled={adding} accessibilityRole="button" accessibilityLabel="Add photos"
            style={{ width: 88, height: 88, borderRadius: 12, borderWidth: 1.5, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center" }}>
            {adding ? <ActivityIndicator color={t.muted} /> : <Icon name="camera" size={24} color={t.ink} />}
          </Pressable>
        ) : null}
      </PhotoStrip>
    </Card>
  );
}
