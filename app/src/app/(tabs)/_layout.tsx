import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams, usePathname } from "expo-router";
import { BottomTabBar, Tabs } from "expo-router/js-tabs";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CaptureBar, type CaptureBarHandle } from "../../components/CaptureBar";
import { CaptureReceipt } from "../../components/CaptureReceipt";
import { OfflineBanner } from "../../components/OfflineBanner";
import { font, useTheme } from "../../lib/theme";

/**
 * Today · Chat · Lists, with the capture bar on top of the tab bar. Journal and Week are still routes
 * (widgets and old links open them) but not tabs: journal entries live under Lists, the week under
 * Today's Coming up.
 */
/** Reachable by link but not shown on the tab bar. */
const OFF_BAR = { tabBarButton: () => null, tabBarItemStyle: { display: "none" as const } };

export default function TabsLayout() {
  const t = useTheme();
  const bar = useRef<CaptureBarHandle>(null);
  // Android draws edge to edge: keep the tab bar above the system back/home/recents buttons.
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ capture?: string }>();
  const path = usePathname();
  // After a send from Today or Lists, a receipt shows what Magnus filed; you stay where you were.
  const [receipt, setReceipt] = useState<string | null>(null);
  const closeReceipt = useCallback(() => setReceipt(null), []);
  useEffect(() => { if (path.startsWith("/chat")) setReceipt(null); }, [path]);
  // The chat box rides the keyboard frame by frame, like Claude's: when the keyboard is up, the box sits
  // right on top of it and the tab bar slips behind it. Padding (not a transform) so the screen above
  // shrinks too and the newest message stays in view.
  const tabBarHeight = 64 + insets.bottom;
  const keyboard = useReanimatedKeyboardAnimation();
  const lift = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -keyboard.height.value - tabBarHeight) }));

  // Widget and notification deep links: lifeos://chat?capture=voice|text|photo
  useEffect(() => {
    if (!params.capture) return;
    const id = setTimeout(() => {
      if (params.capture === "voice") bar.current?.startVoice();
      else if (params.capture === "photo") bar.current?.photo();
      else bar.current?.focusText();
      router.setParams({ capture: undefined });
    }, 350);
    return () => clearTimeout(id);
  }, [params.capture]);

  const icon = (name: React.ComponentProps<typeof Feather>["name"]) =>
    ({ color, size }: { color: unknown; size: number }) => <Feather name={name} color={color as string} size={size - 2} />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.ink,
        tabBarInactiveTintColor: t.muted,
        tabBarStyle: { backgroundColor: t.bg, borderTopColor: t.line, height: 64 + insets.bottom, paddingTop: 6, paddingBottom: insets.bottom + 6 },
        tabBarLabelStyle: { fontFamily: font.bodyMedium, fontSize: 12 },
        sceneStyle: { backgroundColor: t.bg },
      }}
      tabBar={(props) => (
        // Android draws edge to edge, so the window doesn't shrink for the keyboard: lift the capture bar ourselves.
        <Animated.View style={lift}>
          <View>
            <OfflineBanner />
            {/* The Journal tab has its own composer; the capture bar files things, the journal keeps feelings. */}
            {receipt && !path.startsWith("/chat") && !path.startsWith("/journal") ? <CaptureReceipt key={receipt} clientId={receipt} onClose={closeReceipt} /> : null}
            {path.startsWith("/journal") ? null : <CaptureBar ref={bar} onSent={(id) => { if (!path.startsWith("/chat") && id) setReceipt(id); }}
              onJournal={() => { if (!path.startsWith("/journal")) router.navigate("/journal"); }} />}
            <BottomTabBar {...props} />
          </View>
        </Animated.View>
      )}
    >
      <Tabs.Screen name="today" options={{ title: "Today", tabBarIcon: icon("sun") }} />
      <Tabs.Screen name="chat" options={{ title: "Chat", tabBarIcon: icon("message-circle") }} />
      <Tabs.Screen name="lists" options={{ title: "Lists", tabBarIcon: icon("bookmark") }} />
      {/* Not `href: null`: expo-router 58 sends you to the first tab when a screen hidden that way is opened. */}
      <Tabs.Screen name="journal" options={{ title: "Journal", ...OFF_BAR }} />
      <Tabs.Screen name="week" options={{ title: "Week", ...OFF_BAR }} />
    </Tabs>
  );
}
