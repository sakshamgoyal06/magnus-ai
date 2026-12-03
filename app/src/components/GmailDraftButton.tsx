import React, { useState } from "react";
import { Alert, Linking } from "react-native";
import { request } from "../lib/api";
import { emit } from "../lib/bus";
import { cacheItems } from "../lib/db";
import { cachedGoogle } from "../lib/google";
import type { Item } from "../lib/types";
import { Button, Row } from "./ui";

type WithDraft = Item & { gmail_draft_id?: string | null; gmail_draft_link?: string | null };

/**
 * "Draft in Gmail" for follow-ups and to-dos about a person. LifeOS writes the draft; you read and
 * send it from Gmail yourself (LifeOS has no permission to send). Undo deletes the draft.
 */
export function GmailDraftButton({ item, onChange }: { item: Item; onChange: (i: Item) => void }) {
  const [busy, setBusy] = useState(false);
  const it = item as WithDraft;
  if (!cachedGoogle()?.features.gmail) return null;
  if (!(item.type === "follow_up" || item.type === "waiting_on" || (item.type === "todo" && item.person))) return null;

  async function run(method: "POST" | "DELETE") {
    setBusy(true);
    try {
      const next = await request<WithDraft>(`/v1/items/${item.id}/draft`, method === "POST" ? { method, json: {}, timeoutMs: 60_000 } : { method });
      cacheItems([next]); emit("items"); onChange(next);
      if (method === "POST" && next.gmail_draft_link) {
        Alert.alert("Draft saved in Gmail", "Read it, add who it's to, and send it from Gmail.", [
          { text: "Undo", style: "destructive", onPress: () => void run("DELETE") },
          { text: "Open Gmail", onPress: () => void Linking.openURL(next.gmail_draft_link!) },
          { text: "OK" },
        ]);
      }
    } catch (e) {
      Alert.alert("Gmail", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  return it.gmail_draft_id ? (
    <Row>
      <Button small kind="ghost" title="Open draft" onPress={() => it.gmail_draft_link && void Linking.openURL(it.gmail_draft_link)} />
      <Button small kind="ghost" title="Delete draft" busy={busy} onPress={() => void run("DELETE")} />
    </Row>
  ) : <Button small kind="ghost" title="Draft in Gmail" busy={busy} onPress={() => void run("POST")} />;
}
