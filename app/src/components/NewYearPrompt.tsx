import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import Animated, { FadeIn, ZoomIn } from "react-native-reanimated";
import { font } from "../lib/theme";
import { yearApi, type JourneyState } from "../lib/newYearApi";
import { Pulse, Y, YBody, YButton } from "./NewYearBits";

/** Shown once per app open at most, so closing it never brings it straight back. */
let shownThisRun = false;

/**
 * The New Year pop-up over Today, from 15 Dec to 31 Jan until the journey is done: start it now,
 * Later (back tomorrow), or Not this year (it still opens from Goals).
 */
export function NewYearPrompt({ state }: { state: JourneyState | null }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (state?.offer && state.year && !shownThisRun) {
      shownThisRun = true;
      const t = setTimeout(() => { setVisible(true); void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); }, 700);
      return () => clearTimeout(t);
    }
  }, [state?.offer, state?.year]);
  if (!state?.year) return null;
  const year = state.year;

  const later = () => { setVisible(false); void yearApi.snooze(year, "later").catch(() => {}); };
  const skip = () => { setVisible(false); void yearApi.snooze(year, "skip").catch(() => {}); };
  const start = () => { setVisible(false); router.push("/new-year"); };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={later} statusBarTranslucent>
      <Animated.View entering={FadeIn} style={{ flex: 1, backgroundColor: "rgba(5,8,12,0.78)", justifyContent: "center", padding: 22 }}>
        <Animated.View entering={ZoomIn.springify().delay(80)}
          style={{ backgroundColor: Y.surface, borderRadius: 28, borderWidth: 1, borderColor: "rgba(242,181,68,0.45)", padding: 24, gap: 14, overflow: "hidden" }}>
          <View pointerEvents="none" style={{ position: "absolute", top: -90, right: -70, width: 240, height: 240, borderRadius: 120, backgroundColor: Y.glowB, opacity: 0.16 }} />
          <View pointerEvents="none" style={{ position: "absolute", bottom: -110, left: -60, width: 260, height: 260, borderRadius: 130, backgroundColor: Y.glowA, opacity: 0.14 }} />
          <Text style={{ fontFamily: font.bodySemi, fontSize: 12, letterSpacing: 1.2, color: Y.action }}>✦ NEW YEAR</Text>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 12 }}>
            <Text style={{ fontFamily: font.headingBold, fontSize: 30, color: Y.muted, textDecorationLine: "line-through" }}>{year - 1}</Text>
            <Pulse><Text style={{ fontFamily: font.headingBold, fontSize: 64, lineHeight: 68, color: Y.action, letterSpacing: -2 }}>{year}</Text></Pulse>
          </View>
          <Text style={{ fontFamily: font.headingBold, fontSize: 24, lineHeight: 29, color: Y.ink }}>Close out {year - 1}. Set up {year} to win.</Text>
          <YBody>Look back at your year, decide what carries on, and set goals with a bad-day minimum and a fail-safe so they hold. About 8 minutes.</YBody>
          <YButton title="Let's do it" onPress={start} style={{ marginTop: 6 }} />
          <View style={{ flexDirection: "row", gap: 10 }}>
            <YButton title="Later" kind="secondary" onPress={later} style={{ flex: 1 }} />
            <Pressable onPress={skip} style={{ flex: 1, alignItems: "center", justifyContent: "center" }} accessibilityRole="button">
              <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: Y.muted }}>Not this year</Text>
            </Pressable>
          </View>
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}
