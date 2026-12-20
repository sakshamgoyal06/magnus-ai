import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { ItemRow } from "../components/ItemRow";
import { Body, Button, Card, H1, H2, Muted, Row, Screen } from "../components/ui";
import { api, isOffline } from "../lib/api";
import { rupees } from "../lib/money";
import { capture } from "../lib/sync";
import { font, useTheme } from "../lib/theme";
import type { AskResult } from "../lib/types";

const EXAMPLES = ["When is the car service?", "What did I want to watch with Chiku?", "Where did I park?"];

/**
 * Ask: one search over everything you've told LifeOS (things, people, journal, money, chat), as you
 * type. "Ask Magnus" sends the question to Chat, where he answers in words from the same matches.
 */
export default function Ask() {
  const t = useTheme();
  const params = useLocalSearchParams<{ q?: string }>();
  const [q, setQ] = useState(params.q ?? "");
  const [res, setRes] = useState<AskResult | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "offline" | "error">("idle");
  const seq = useRef(0);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setRes(null); setState("idle"); return; }
    const n = ++seq.current;
    const timer = setTimeout(() => {
      setState("busy");
      api.ask(text)
        .then((r) => { if (n === seq.current) { setRes(r); setState("idle"); } })
        .catch((e) => { if (n === seq.current) setState(isOffline(e) ? "offline" : "error"); });
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);

  async function askMagnus() {
    const text = q.trim();
    if (!text) return;
    await capture({ kind: "text", text });
    router.replace("/chat");
  }

  const count = res ? res.items.length + res.people.length + res.journal.length + res.spends.length + res.chat.length : 0;
  const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>Ask</H1>
      <Row gap={10} style={{ backgroundColor: t.surface, borderRadius: 14, borderWidth: 1, borderColor: t.line, paddingHorizontal: 14, minHeight: 52 }}>
        <Feather name="search" size={18} color={t.muted} />
        <TextInput value={q} onChangeText={setQ} autoFocus placeholder="Anything you've told LifeOS" placeholderTextColor={t.muted}
          returnKeyType="search" onSubmitEditing={() => { if (!count && q.trim()) void askMagnus(); }}
          accessibilityLabel="Ask" style={{ flex: 1, fontFamily: font.body, fontSize: 16, color: t.ink, paddingVertical: 12 }} />
        {q ? <Pressable onPress={() => setQ("")} hitSlop={10} accessibilityLabel="Clear"><Feather name="x" size={18} color={t.muted} /></Pressable> : null}
      </Row>

      {q.trim().length >= 2 ? <Button title="Ask Magnus" kind={count ? "secondary" : "primary"} onPress={() => void askMagnus()} /> : null}

      {!q.trim() ? (
        <View style={{ gap: 8 }}>
          <Muted>Searches your lists, todos, notes, people, journal, money and chat.</Muted>
          {EXAMPLES.map((e) => <Pressable key={e} onPress={() => setQ(e)}><Muted>“{e}”</Muted></Pressable>)}
        </View>
      ) : null}
      {state === "busy" && !res ? <Muted>Looking…</Muted> : null}
      {state === "offline" ? <Muted>Offline. Search needs the server; Ask Magnus will send when you're back.</Muted> : null}
      {state === "error" ? <Muted>Couldn't search right now.</Muted> : null}
      {res && !count && state === "idle" ? <Muted>Nothing matches those words. Ask Magnus and he'll look in what you've said.</Muted> : null}

      {res?.items.length ? (
        <View style={{ gap: 6 }}>
          <H2>Things</H2>
          <Card>{res.items.map((i) => <ItemRow key={i.id} item={i} />)}</Card>
        </View>
      ) : null}
      {res?.people.length ? (
        <View style={{ gap: 6 }}>
          <H2>People</H2>
          <Card>
            {res.people.map((p) => (
              <Pressable key={p.id} onPress={() => router.push(`/person/${p.id}`)} style={{ paddingVertical: 8, gap: 2 }}>
                <Body>{p.name}{p.aliases.length ? ` (${p.aliases.join(", ")})` : ""}</Body>
                <Muted numberOfLines={2}>{[p.relation, p.birthday ? `birthday ${p.birthday.slice(5)}` : null, p.notes, p.tastes].filter(Boolean).join(" · ")}</Muted>
              </Pressable>
            ))}
          </Card>
        </View>
      ) : null}
      {res?.journal.length ? (
        <View style={{ gap: 6 }}>
          <H2>Journal</H2>
          <Card>
            {res.journal.map((j) => (
              <Pressable key={j.id} onPress={() => router.push(`/entry/${j.id}`)} style={{ paddingVertical: 8, gap: 2 }}>
                <Muted>{day(j.entry_date)}</Muted>
                <Body numberOfLines={3}>{j.text || j.summary}</Body>
              </Pressable>
            ))}
          </Card>
        </View>
      ) : null}
      {res?.spends.length ? (
        <View style={{ gap: 6 }}>
          <H2>Money</H2>
          <Card>
            {res.spends.map((s) => (
              <Pressable key={s.id} onPress={() => router.push(`/spend/${s.id}`)} style={{ paddingVertical: 8 }}>
                <Row style={{ justifyContent: "space-between" }}>
                  <Body style={{ flex: 1 }} numberOfLines={1}>{s.merchant ?? s.category}</Body>
                  <Body>{s.direction === "credit" ? "+" : ""}{rupees(s.amount)}</Body>
                </Row>
                <Muted>{day(s.spent_at)} · {s.category}</Muted>
              </Pressable>
            ))}
          </Card>
        </View>
      ) : null}
      {res?.chat.length ? (
        <View style={{ gap: 6 }}>
          <H2>Chat</H2>
          <Card>
            {res.chat.map((c) => (
              <Pressable key={c.id} onPress={() => router.push("/chat")} style={{ paddingVertical: 8, gap: 2 }}>
                <Muted>{day(c.captured_at)}</Muted>
                <Body numberOfLines={2}>{c.said}</Body>
                {c.reply ? <Muted numberOfLines={2}>{c.reply}</Muted> : null}
              </Pressable>
            ))}
          </Card>
        </View>
      ) : null}
    </Screen>
  );
}
