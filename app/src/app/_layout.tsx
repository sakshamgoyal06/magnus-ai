import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { router, Stack } from "expo-router";
import { ShareIntentProvider, useShareIntentContext } from "expo-share-intent";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useState } from "react";
import { AppState } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { setConnection } from "../lib/api";
import { handleReminderAction } from "../lib/background";
import { emit } from "../lib/bus";
import { extractUrl, sharedAppFromUrl } from "../lib/logic";
import { setupNotifications } from "../lib/notify";
import { loadConnection } from "../lib/settings";
import { capture, flush, refreshItems } from "../lib/sync";
import { useTheme } from "../lib/theme";

void SplashScreen.preventAutoHideAsync();

export default function Root() {
  return (
    <ShareIntentProvider options={{ resetOnBackground: true }}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <App />
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </ShareIntentProvider>
  );
}

function openUrl(url: unknown) {
  if (typeof url !== "string" || !url.startsWith("lifeos://")) return;
  const path = url.replace("lifeos://", "/");
  router.push(path as never);
}

function App() {
  const t = useTheme();
  const [ready, setReady] = useState(false);
  const [connected, setConnected] = useState(false);
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();

  useEffect(() => {
    void (async () => {
      const c = await loadConnection();
      setConnection(c);
      setConnected(!!c);
      await setupNotifications().catch(() => {});
      setReady(true);
      await SplashScreen.hideAsync();
      if (c) { void flush(); void refreshItems().catch(() => {}); }
    })();
  }, []);

  // First screen: onboarding until the server is connected.
  useEffect(() => {
    if (ready && !connected) router.replace("/onboarding");
  }, [ready, connected]);

  // Back online or back in the app: send what's queued, pull what changed.
  useEffect(() => {
    const a = AppState.addEventListener("change", (s) => {
      if (s === "active") { void flush(); void refreshItems().catch(() => {}); emit("today"); }
    });
    const n = Network.addNetworkStateListener((s) => { if (s.isInternetReachable) void flush(); });
    return () => { a.remove(); n.remove(); };
  }, []);

  // Notification taps and Done/Snooze buttons while the app is open.
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const data = r.notification.request.content.data as Record<string, unknown> | undefined;
      if (r.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) openUrl(data?.url);
      else void handleReminderAction(r.actionIdentifier, data).then(() => emit("today", "items"));
    });
    const last = Notifications.getLastNotificationResponse();
    if (last && last.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) {
      openUrl((last.notification.request.content.data as Record<string, unknown> | undefined)?.url);
      Notifications.clearLastNotificationResponse();
    }
    return () => sub.remove();
  }, []);

  // Share to LifeOS: a link, text or photo from any app becomes a capture.
  useEffect(() => {
    if (!ready || !hasShareIntent) return;
    if (!connected) { resetShareIntent(); return; }
    const text = shareIntent.text ?? null;
    const url = shareIntent.webUrl ?? extractUrl(text);
    const images = (shareIntent.files ?? []).filter((f) => f.mimeType?.startsWith("image/")).map((f) => f.path);
    const title = (shareIntent.meta as Record<string, string | undefined> | null | undefined)?.title;
    const words = [title, text && text !== url ? text : null].filter(Boolean).join("\n") || null;
    void capture({ kind: "share", text: words, sharedUrl: url, sharedApp: sharedAppFromUrl(url), imageUris: images });
    resetShareIntent();
    router.navigate("/chat");
  }, [ready, connected, hasShareIntent, shareIntent, resetShareIntent]);

  if (!ready) return null;
  return (
    <>
      <StatusBar style={t.dark ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg }, animation: "fade_from_bottom" }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="onboarding" options={{ gestureEnabled: false }} />
        <Stack.Screen name="item/[id]" />
        <Stack.Screen name="list/[list]" />
        <Stack.Screen name="focus" options={{ presentation: "fullScreenModal" }} />
        <Stack.Screen name="what-now" options={{ presentation: "transparentModal", animation: "fade" }} />
        <Stack.Screen name="joy" options={{ presentation: "transparentModal", animation: "fade" }} />
        <Stack.Screen name="review" />
        <Stack.Screen name="shutdown" />
        <Stack.Screen name="modes" />
        <Stack.Screen name="goals" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="entry/[id]" />
        <Stack.Screen name="thread/[id]" />
        <Stack.Screen name="threads" />
        <Stack.Screen name="patterns" />
        <Stack.Screen name="spends" />
      </Stack>
    </>
  );
}
