import Feather from "@expo/vector-icons/Feather";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import React, { useMemo, useState } from "react";
import { Linking, Pressable, ScrollView, Text, View, type TextStyle } from "react-native";
import { parseBlocks, parseInline, type Block } from "../lib/chatLogic";
import { font, useTheme } from "../lib/theme";

/**
 * Magnus's answers with light formatting: bold, italic, inline code, links, lists, quotes,
 * headings and code blocks (with their own Copy). Mostly he writes plain sentences; this keeps
 * the rare list or link readable instead of showing ** and [](...) marks.
 */
export function Markdown({ text, color, size = 16, caret }: { text: string; color?: string; size?: number; caret?: boolean }) {
  const t = useTheme();
  const ink = color ?? t.ink;
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const base: TextStyle = { color: ink, fontFamily: font.body, fontSize: size, lineHeight: Math.round(size * 1.45) };
  const last = blocks.length - 1;

  return (
    <View style={{ gap: 10 }}>
      {blocks.map((b, i) => <BlockView key={i} b={b} base={base} caret={caret && i === last} />)}
      {caret && !blocks.length ? <Text style={base}><Caret /></Text> : null}
    </View>
  );
}

function Inline({ text, base }: { text: string; base: TextStyle }) {
  const t = useTheme();
  const spans = useMemo(() => parseInline(text), [text]);
  return (
    <>
      {spans.map((s, i) => {
        switch (s.type) {
          case "bold": return <Text key={i} style={{ fontFamily: font.bodySemi }}>{s.text}</Text>;
          case "italic": return <Text key={i} style={{ fontStyle: "italic" }}>{s.text}</Text>;
          case "code": return <Text key={i} style={{ fontFamily: font.mono, fontSize: (base.fontSize ?? 16) - 2, backgroundColor: t.sunk }}>{` ${s.text} `}</Text>;
          case "link": return (
            <Text key={i} style={{ textDecorationLine: "underline", color: t.dark ? t.action : base.color }} accessibilityRole="link"
              onPress={() => void Linking.openURL(s.url).catch(() => {})}>{s.text}</Text>
          );
          default: return <Text key={i}>{s.text}</Text>;
        }
      })}
    </>
  );
}

function BlockView({ b, base, caret }: { b: Block; base: TextStyle; caret?: boolean }) {
  const t = useTheme();
  const tail = caret ? <Caret /> : null;
  switch (b.type) {
    case "p":
      return <Text style={base}><Inline text={b.text} base={base} />{tail}</Text>;
    case "h":
      return (
        <Text style={{ ...base, fontFamily: font.heading, fontSize: (base.fontSize ?? 16) + (b.level === 1 ? 4 : b.level === 2 ? 2 : 0) }} accessibilityRole="header">
          <Inline text={b.text} base={base} />{tail}
        </Text>
      );
    case "ul":
    case "ol":
      return (
        <View style={{ gap: 4 }}>
          {b.items.map((it, n) => (
            <View key={n} style={{ flexDirection: "row", gap: 8, paddingRight: 4 }}>
              <Text style={{ ...base, minWidth: b.type === "ol" ? 18 : 10, color: t.muted }}>{b.type === "ol" ? `${b.start + n}.` : "•"}</Text>
              <Text style={{ ...base, flex: 1 }}><Inline text={it} base={base} />{n === b.items.length - 1 ? tail : null}</Text>
            </View>
          ))}
        </View>
      );
    case "quote":
      return (
        <View style={{ borderLeftWidth: 3, borderLeftColor: t.line, paddingLeft: 10 }}>
          <Text style={{ ...base, color: t.muted }}><Inline text={b.text} base={base} />{tail}</Text>
        </View>
      );
    case "code":
      return <CodeBlock code={b.text} lang={b.lang} />;
    case "rule":
      return <View style={{ height: 1, backgroundColor: t.line, marginVertical: 4 }} />;
  }
}

function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  const t = useTheme();
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ borderRadius: 12, backgroundColor: t.sunk, borderWidth: 1, borderColor: t.line, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: t.line }}>
        <Text style={{ fontFamily: font.mono, fontSize: 12, color: t.muted }}>{lang ?? "text"}</Text>
        <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Copy code"
          onPress={() => {
            void Clipboard.setStringAsync(code);
            void Haptics.selectionAsync();
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Feather name={copied ? "check" : "copy"} size={13} color={t.muted} />
          <Text style={{ fontFamily: font.bodyMedium, fontSize: 12, color: t.muted }}>{copied ? "Copied" : "Copy"}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: 12 }}>
        <Text selectable style={{ fontFamily: font.mono, fontSize: 13, lineHeight: 19, color: t.ink }}>{code}</Text>
      </ScrollView>
    </View>
  );
}

/** The soft block at the end of words still being written. */
function Caret() {
  const t = useTheme();
  return <Text style={{ color: t.muted }}> ●</Text>;
}
