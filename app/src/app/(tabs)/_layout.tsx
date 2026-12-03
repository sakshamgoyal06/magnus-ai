import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams, usePathname } from "expo-router";
import { BottomTabBar, Tabs } from "expo-router/js-tabs";
import React, { useEffect, useRef } from "react";
import { KeyboardAvoidingView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CaptureBar, type CaptureBarHandle } from "../../components/CaptureBar";
import { OfflineBanner } from "../../components/OfflineBanner";
import { font, useTheme } from "../../lib/theme";

/** Today · Chat · Journal · Lists · Week, with the capture bar sitting on top of the tab bar on every tab. */
export default function TabsLayout() {
  const t = useTheme();
  const bar = useRef<CaptureBarHandle>(null);
  // Android draws edge to edge: keep the tab bar above the system back/home/recents buttons.
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ capture?: string }>();
  const path = usePathname();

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
        <KeyboardAvoidingView behavior="padding">
          <View>
            <OfflineBanner />
            {/* The Journal tab has its own composer; the capture bar files things, the journal keeps feelings. */}
            {path.startsWith("/journal") ? null : <CaptureBar ref={bar} onSent={() => { if (!path.startsWith("/chat")) router.navigate("/chat"); }}
              onJournal={() => { if (!path.startsWith("/journal")) router.navigate("/journal"); }} />}
            <BottomTabBar {...props} />
          </View>
        </KeyboardAvoidingView>
      )}
    >
      <Tabs.Screen name="today" options={{ title: "Today", tabBarIcon: icon("sun") }} />
      <Tabs.Screen name="chat" options={{ title: "Chat", tabBarIcon: icon("message-circle") }} />
      <Tabs.Screen name="journal" options={{ title: "Journal", tabBarIcon: icon("feather") }} />
      <Tabs.Screen name="lists" options={{ title: "Lists", tabBarIcon: icon("bookmark") }} />
      <Tabs.Screen name="week" options={{ title: "Week", tabBarIcon: icon("calendar") }} />
    </Tabs>
  );
}
