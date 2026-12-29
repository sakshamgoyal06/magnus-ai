import React, { useEffect, useState } from "react";
import { listIcon, TYPE_ICON } from "../lib/icons/pick";
import { View } from "react-native";
import { api } from "../lib/api";
import { emit } from "../lib/bus";
import { patchCachedItem } from "../lib/db";
import { useCached } from "../lib/hooks";
import { listLabel } from "../lib/lists";
import { TYPE_LABEL, type Item, type ItemType } from "../lib/types";
import { updateTodayWidget } from "../widgets/update";
import { MoveSheet } from "./MoveSheet";
import { Button, Muted, Panel, Row } from "./ui";

/**
 * Things Magnus couldn't place with confidence. One tap on a guess files it (and teaches Magnus);
 * "Other…" opens every place. Shows nothing when the tray is empty.
 */
export function UnsortedTray() {
  const { data, setData } = useCached<{ items: Item[] }>("unsorted", () => api.unsorted(), ["items", "today"]);
  const [moving, setMoving] = useState<Item | null>(null);
  const items = data?.items ?? [];
  // Keep the home-screen widget's "to sort" count in step with the tray.
  useEffect(() => { void updateTodayWidget(); }, [items.length]);
  if (!items.length) return null;

  const drop = (id: string) => setData({ items: items.filter((i) => i.id !== id) });
  async function place(i: Item, to: { list: string | null; type: ItemType }) {
    drop(i.id);
    try {
      const r = await api.moveItem(i.id, to);
      patchCachedItem(r.item);
      emit("items");
    } catch { /* it comes back on the next refresh */ }
  }
  async function keep(i: Item) {
    drop(i.id);
    try { patchCachedItem(await api.confirmItem(i.id)); } catch { /* ignore */ }
  }
  const label = (a: { list: string | null; type: ItemType }) => (a.list ? listLabel(a.list) : TYPE_LABEL[a.type] ?? a.type);

  return (
    <Panel tone="wisdom" icon="question" title="Where do these go?" line="Magnus wasn't sure. One tap files it and Magnus learns.">
      {items.slice(0, 5).map((i) => {
        const here = { list: i.list, type: i.type };
        const options = [here, ...(i.alternatives ?? [])]
          .filter((a, n, all) => all.findIndex((b) => b.list === a.list && b.type === a.type) === n)
          .filter((a) => a.list || a.type !== "list_item")
          .slice(0, 3);
        return (
          <View key={i.id} style={{ gap: 6, paddingTop: 8 }}>
            <Muted numberOfLines={2}>“{i.original_text ?? i.title}”</Muted>
            <Row gap={8} style={{ flexWrap: "wrap" }}>
              {options.map((a, n) => (
                <Button key={n} small kind={n === 0 ? "primary" : "secondary"} icon={a.list ? listIcon(a.list) : TYPE_ICON[a.type]} title={label(a)}
                  onPress={() => void (a.list === i.list && a.type === i.type ? keep(i) : place(i, a))} />
              ))}
              <Button small kind="ghost" title="Other…" onPress={() => setMoving(i)} />
            </Row>
          </View>
        );
      })}
      {items.length > 5 ? <Muted>{items.length - 5} more after these</Muted> : null}
      {moving ? <MoveSheet item={moving} open onClose={() => setMoving(null)} onMoved={(m) => drop(m.id)} /> : null}
    </Panel>
  );
}
