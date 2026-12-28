import { Image } from "expo-image";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { api } from "../lib/api";
import { emit, useTopic } from "../lib/bus";
import { cachedItem, patchCachedItem, waitingPhotos } from "../lib/db";
import { addDayPhotos, momentsOn, refreshMomentPhotos, removeMomentPhoto, withWaitingPhotos } from "../lib/moments";
import { cancelItemPhoto, newId } from "../lib/sync";
import { useTheme } from "../lib/theme";
import type { Item } from "../lib/types";
import { friendlyError, openPictures, pickPictures } from "./BoardBits";
import { PhotoViewer } from "./ChatParts";
import { Icon } from "./Icon";
import { Card, Label, Muted, Row } from "./ui";

/** Same limit as the server. */
export const MAX_PHOTOS = 10;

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

/** Photos chosen but not saved yet, with Camera and Gallery beside them until there are enough. */
export function PhotoPicker({ photos, onPick, onRemove }: { photos: string[]; onPick: (from: "camera" | "gallery") => void; onRemove: (uri: string) => void }) {
  return (
    <PhotoStrip item={{ id: "new", photos, photo_links: Object.fromEntries(photos.map((u) => [u, u])) }} onRemove={onRemove}>
      {photos.length < MAX_PHOTOS ? (
        <>
          <PhotoTile icon="camera" label="Camera" onPress={() => onPick("camera")} />
          <PhotoTile icon="images" label="Gallery" onPress={() => onPick("gallery")} />
        </>
      ) : null}
    </PhotoStrip>
  );
}

function PhotoTile({ icon, label, onPress }: { icon: "camera" | "images"; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={icon === "camera" ? "Take a photo" : "Add from gallery"}
      style={({ pressed }) => ({ width: 72, height: 72, borderRadius: 12, borderWidth: 1.5, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center", gap: 2, opacity: pressed ? 0.6 : 1 })}>
      <Icon name={icon} size={22} color={t.ink} />
      <Muted style={{ fontSize: 12 }}>{label}</Muted>
    </Pressable>
  );
}

/** Photos on a moment's page: see them, add from the camera or gallery, remove. */
export function ItemPhotosCard({ item, onChange }: { item: Item; onChange: (i: Item) => void }) {
  const t = useTheme();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  useTopic("outbox");
  // Ones added in the Journal and still on their way show too. Once one lands, take the item with it on.
  const waiting = waitingPhotos().filter((w) => w.itemId === item.id);
  const shown = withWaitingPhotos([item])[0]!;
  const count = shown.photos?.length ?? 0;
  const left = waiting.length, before = useRef(left);
  useEffect(() => {
    if (left < before.current) { const c = cachedItem(item.id); if (c) onChange(c); }
    before.current = left;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);
  const save = (i: Item) => { patchCachedItem(i); onChange(i); emit("items"); };

  async function add() {
    const uris = await pickPictures(MAX_PHOTOS - count, "Add photos", "They stay with this moment.");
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
        const mine = waiting.find((w) => w.uri === path);
        if (mine) { cancelItemPhoto(mine.id, mine.uri); return; }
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
      <PhotoStrip item={shown} size={88} onRemove={remove} busy={removing}>
        {count < MAX_PHOTOS ? (
          <Pressable onPress={() => void add()} disabled={adding} accessibilityRole="button" accessibilityLabel="Add photos"
            style={{ width: 88, height: 88, borderRadius: 12, borderWidth: 1.5, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center" }}>
            {adding ? <ActivityIndicator color={t.muted} /> : <Icon name="camera" size={24} color={t.ink} />}
          </Pressable>
        ) : null}
      </PhotoStrip>
    </Card>
  );
}

/** A day's photos on its journal entry: every moment's from that day, with Camera and Gallery to add more. */
export function DayPhotosCard({ day, written }: { day: string; written: Date }) {
  useTopic("items", "outbox");
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => { void refreshMomentPhotos().catch(() => {}); }, []);
  const moments = momentsOn(day);
  const photos = moments.flatMap((m) => m.photos ?? []);
  const links = Object.assign({}, ...moments.map((m) => m.photo_links)) as Record<string, string>;

  async function add(from: "camera" | "gallery") {
    await addDayPhotos(day, written, await openPictures(from, MAX_PHOTOS), MAX_PHOTOS);
  }
  function remove(path: string) {
    const m = moments.find((x) => x.photos?.includes(path));
    if (!m) return;
    Alert.alert("Remove this photo?", "It's deleted from LifeOS. The one in your gallery stays.", [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => {
        setRemoving(path);
        void removeMomentPhoto(m.id, path)
          .catch((e) => Alert.alert("Couldn't remove it", friendlyError(e)))
          .finally(() => setRemoving(null));
      } },
    ]);
  }

  return (
    <Card>
      <Label>Photos from this day</Label>
      <PhotoStrip item={{ id: day, photos, photo_links: links }} onRemove={remove} busy={removing}>
        <PhotoTile icon="camera" label="Camera" onPress={() => void add("camera")} />
        <PhotoTile icon="images" label="Gallery" onPress={() => void add("gallery")} />
      </PhotoStrip>
    </Card>
  );
}
