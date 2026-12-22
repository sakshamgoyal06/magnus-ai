import { Image } from "expo-image";
import { router } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../components/Icon";
import { Button, Chip, H2, Label, Muted, Row } from "../components/ui";
import { api, type ShareListChip, type SharePreview } from "../lib/api";
import { useDictation } from "../lib/dictation";
import { knownLists } from "../lib/lists";
import { takePendingShare, type PendingShare } from "../lib/pendingShare";
import { capture } from "../lib/sync";
import { listIcon } from "../lib/icons/pick";
import { font, useTheme } from "../lib/theme";

/** Offline or before the server answers: the lists this phone knows, in the order links usually go. */
const OFFLINE_ORDER = ["food", "watch", "read", "travel", "wishlist", "songs", "ideas"];
function offlineChips(): ShareListChip[] {
  const lists = knownLists().filter((l) => !l.archived_at && l.slug !== "poetry" && l.slug !== "stories");
  const rank = (s: string) => { const i = OFFLINE_ORDER.indexOf(s); return i < 0 ? 99 : i; };
  const chips = lists.length
    ? lists.map((l) => ({ slug: l.slug, name: l.name, icon: l.icon, count: 0 }))
    : OFFLINE_ORDER.map((slug) => ({ slug, name: slug[0]!.toUpperCase() + slug.slice(1), icon: null, count: 0 }));
  return chips.sort((a, b) => rank(a.slug) - rank(b.slug));
}

/**
 * Share to LifeOS: a link, text or photo from any app. The server reads what the link is (title,
 * Instagram caption), the most used lists are one tap away with the best guess picked, and the mic
 * adds a note or a reminder ("make this on Saturday"). Save files it; Magnus's card in Chat has Edit and Undo.
 */
export default function Share() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [share] = useState<PendingShare | null>(() => takePendingShare());
  const [data, setData] = useState<SharePreview | null | undefined>(share?.url ? undefined : null);
  const [list, setList] = useState<string | null>(null);
  const [touched, setTouchedState] = useState(false);
  // The preview can arrive after a chip was tapped: the tap wins over the guess.
  const touchedRef = useRef(false);
  const setTouched = (v: boolean) => { touchedRef.current = v; setTouchedState(v); };
  const [more, setMore] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dict = useDictation({ quiet: true });

  useEffect(() => {
    if (!share) { router.back(); return; }
    let live = true;
    api.sharePreview({ url: share.url, text: share.words })
      .then((r) => { if (!live) return; setData(r); if (!touchedRef.current) setList(r.guess); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chips = useMemo(() => {
    const top = data?.lists?.length ? data.lists : offlineChips().slice(0, 6);
    const all = data?.all?.length ? data.all : offlineChips();
    return { top, rest: all.filter((l) => !top.some((x) => x.slug === l.slug)) };
  }, [data]);

  if (!share) return null;
  const preview = data?.preview ?? null;
  const pick = (slug: string | null) => { setTouched(true); setList(list === slug ? null : slug); };

  async function toggleMic() {
    if (dict.listening) {
      const words = await dict.stop();
      if (words) setNote((n) => [n.trim(), words].filter(Boolean).join(" "));
    } else {
      await dict.start();
    }
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    let said = note.trim();
    if (dict.listening) said = [said, (await dict.stop()).trim()].filter(Boolean).join(" ");
    const text = [share!.words, said].filter(Boolean).join("\n") || null;
    try {
      await capture({
        kind: share!.imageUris.length && !share!.url ? "photo" : "share",
        text, sharedUrl: share!.url, sharedApp: share!.app, imageUris: share!.imageUris, listSlug: list,
      });
    } catch (e) {
      setSaving(false);
      setError(e instanceof Error ? `Couldn't save: ${e.message}` : "Couldn't save. Try again.");
      return;
    }
    router.back();
    router.navigate("/chat");
  }

  const title = preview?.title ?? share.words?.split("\n")[0] ?? share.url ?? (share.imageUris.length ? "Photo" : "Shared");
  const image = share.imageUris[0] ?? preview?.image ?? null;
  const limited = !!share.url && data !== undefined && (!preview || preview.limited);
  const live = dict.listening ? dict.live : "";

  return (
    <View style={{ flex: 1, justifyContent: "flex-end" }}>
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => router.back()} accessibilityLabel="Close" />
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: "90%" }}>
        <KeyboardAwareScrollView bottomOffset={16} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
          <H2>Save to LifeOS</H2>

          {/* What was shared */}
          <View style={{ flexDirection: "row", gap: 12, backgroundColor: t.surface, borderRadius: 16, borderWidth: t.dark ? 0 : 1, borderColor: t.line, padding: 12 }}>
            {image ? <Image source={{ uri: image }} style={{ width: 64, height: 64, borderRadius: 10, backgroundColor: t.sunk }} contentFit="cover" /> : null}
            <View style={{ flex: 1, gap: 4 }}>
              {data === undefined ? (
                <Row gap={8}><ActivityIndicator size="small" /><Muted>Reading the link…</Muted></Row>
              ) : (
                <Text numberOfLines={2} style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.ink }}>{title}</Text>
              )}
              {preview?.caption && preview.caption !== preview.title ? (
                <Text numberOfLines={2} style={{ fontFamily: font.body, fontSize: 13, color: t.muted }}>{preview.caption}</Text>
              ) : null}
              <Text numberOfLines={1} style={{ fontFamily: font.body, fontSize: 13, color: t.muted }}>
                {[preview?.site ?? share.app, preview?.author].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </View>
          {limited ? (
            <Muted>
              {(preview?.site ?? share.app) === "Instagram"
                ? "Instagram didn't show the caption. Say what it is below, or share a screenshot instead so Magnus can read it."
                : "Couldn't read this page. Say what it is below and Magnus will file it."}
            </Muted>
          ) : null}

          {/* Where it goes */}
          <Label>Add to</Label>
          <Row style={{ flexWrap: "wrap" }}>
            {chips.top.map((l) => <Chip key={l.slug} icon={listIcon(l.slug, l.name, l.icon)} label={l.name} selected={list === l.slug} onPress={() => pick(l.slug)} />)}
            {more ? chips.rest.map((l) => <Chip key={l.slug} icon={listIcon(l.slug, l.name, l.icon)} label={l.name} selected={list === l.slug} onPress={() => pick(l.slug)} />) : null}
            {!more && chips.rest.length ? <Chip label="More…" onPress={() => setMore(true)} /> : null}
            <Chip icon="magnus" label="Magnus decides" selected={list === null} onPress={() => { setTouched(true); setList(null); }} />
          </Row>
          {data?.guess && list === data.guess && !touched ? <Muted>Best guess from the link. Tap another list to change it.</Muted> : null}

          {/* A note or a reminder, by voice or typing */}
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10 }}>
            <TextInput
              value={dict.listening ? [note, live].filter(Boolean).join(" ") : note}
              onChangeText={setNote}
              editable={!dict.listening}
              multiline
              placeholder="Add a note or a reminder: “try this on Saturday”, “remind me Sunday evening”"
              placeholderTextColor={t.muted}
              style={{
                flex: 1, fontFamily: font.body, fontSize: 16, color: t.ink, backgroundColor: t.surface, borderWidth: 1,
                borderColor: dict.listening ? t.action : t.line, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, minHeight: 52, maxHeight: 140,
              }}
            />
            <Pressable
              onPress={() => void toggleMic()} accessibilityRole="button" accessibilityLabel={dict.listening ? "Stop listening" : "Say a note or a reminder"}
              style={({ pressed }) => ({
                width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center",
                backgroundColor: dict.listening ? t.critical : t.action, opacity: pressed ? 0.8 : 1,
              })}
            >
              <Icon name={dict.listening ? "stop" : "microphone"} size={22} color={dict.listening ? t.onCritical : t.actionInk} />
            </Pressable>
          </View>
          {dict.listening ? <Muted>Listening… tap stop when you're done.</Muted> : null}
          {dict.error ? <Muted>{dict.error.message}</Muted> : null}

          {error ? <Muted color={t.critical}>{error}</Muted> : null}
          <Button title={list ? `Save to ${chips.top.concat(chips.rest).find((l) => l.slug === list)?.name ?? "list"}` : "Save"} onPress={() => void save()} busy={saving} />
        </KeyboardAwareScrollView>
      </View>
    </View>
  );
}
