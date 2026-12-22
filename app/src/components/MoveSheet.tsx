import React, { useEffect, useState } from "react";
import { listIcon, TYPE_ICON } from "../lib/icons/pick";
import { Alert, View } from "react-native";
import { api } from "../lib/api";
import { emit } from "../lib/bus";
import { patchCachedItem } from "../lib/db";
import { knownLists, listLabel, rememberLists } from "../lib/lists";
import { TYPE_LABEL, type Item, type ItemType } from "../lib/types";
import { Button, Chip, Field, Label, Muted, Row, Sheet } from "./ui";

/** Kinds offered when something isn't a list entry. */
const KINDS: ItemType[] = ["todo", "reminder", "memory", "idea", "principle", "question", "waiting_on", "event", "moment"];

/**
 * Where should this go? The two other places Magnus thought of come first, then every list, then
 * "not a list" kinds, then a new list. Moving teaches Magnus for next time.
 */
export function MoveSheet({ item, open, onClose, onMoved }: { item: Item; open: boolean; onClose: () => void; onMoved?: (i: Item) => void }) {
  const [lists, setLists] = useState(knownLists());
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) void api.lists().then((r) => { rememberLists(r.lists); setLists(r.lists); }).catch(() => {});
  }, [open]);

  async function move(to: { list?: string | null; type?: ItemType; newListName?: string }) {
    setBusy(true);
    try {
      const r = await api.moveItem(item.id, to);
      patchCachedItem(r.item);
      if (r.newList) void api.lists().then((x) => rememberLists(x.lists)).catch(() => {});
      emit("items", "today");
      onMoved?.(r.item);
      onClose();
    } catch (e) {
      Alert.alert("Couldn't move it", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); setNewName(""); }
  }

  const alts = (item.alternatives ?? []).filter((a) => a.list !== item.list || a.type !== item.type);
  const altLabel = (a: { list: string | null; type: ItemType }) => (a.list ? listLabel(a.list) : TYPE_LABEL[a.type] ?? a.type);

  return (
    <Sheet visible={open} onClose={onClose} title="Where does this go?">
      <Muted numberOfLines={2}>“{item.original_text ?? item.title}”</Muted>
      {alts.length ? (
        <View style={{ gap: 6 }}>
          <Label>Magnus also thought</Label>
          <Row style={{ flexWrap: "wrap" }}>
            {alts.map((a, i) => <Button key={i} small icon={a.list ? listIcon(a.list) : TYPE_ICON[a.type]} title={altLabel(a)} disabled={busy} onPress={() => void move({ list: a.list, type: a.type })} />)}
          </Row>
        </View>
      ) : null}
      <Label>Lists</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {lists.map((l) => <Chip key={l.slug} icon={listIcon(l.slug, l.name, l.icon, l.template)} label={l.name} selected={item.list === l.slug} onPress={() => void move({ list: l.slug })} />)}
      </Row>
      <Label>Not a list</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {KINDS.map((k) => <Chip key={k} icon={TYPE_ICON[k]} label={TYPE_LABEL[k]} selected={!item.list && item.type === k} onPress={() => void move({ list: null, type: k })} />)}
      </Row>
      <Label>New list</Label>
      <Row gap={8}>
        <View style={{ flex: 1 }}><Field value={newName} onChangeText={setNewName} placeholder="Goa trip, Gift ideas…" returnKeyType="done"
          onSubmitEditing={() => newName.trim() && void move({ newListName: newName.trim() })} /></View>
        <Button title="Make" disabled={!newName.trim() || busy} onPress={() => void move({ newListName: newName.trim() })} />
      </Row>
    </Sheet>
  );
}
