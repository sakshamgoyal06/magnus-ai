import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { router, Stack } from "expo-router";
import { ShareIntentProvider, useShareIntentContext } from "expo-share-intent";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { getConnection, setConnection, setUnauthorizedHandler } from "../lib/api";
import { account, cachedUser, onUnauthorized } from "../lib/auth";
import { markOnboardingDone, onboardingDone } from "../lib/onboarding";
import { handleReminderAction } from "../lib/background";
import { pullGoalChecks, pullMoneyAlerts, registerGoalCheckTask } from "../lib/goalChecks";
import { emit, on } from "../lib/bus";
import { extractUrl, sharedAppFromUrl } from "../lib/logic";
import { setPendingShare } from "../lib/pendingShare";
import { setupNotifications, upgradeRhythm } from "../lib/notify";
import { markPingOpened, syncPings } from "../lib/comebacks";
import { syncEvening } from "../lib/day";
import { getKv } from "../lib/db";
import type { Season } from "../lib/types";
import { loadConnection } from "../lib/settings";
import { flush, refreshItems } from "../lib/sync";
import { useTheme } from "../lib/theme";

void SplashScreen.preventAutoHideAsync();

export default function Root() {
  return (
    <ShareIntentProvider options={{ resetOnBackground: true }}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          {/* Frame-by-frame keyboard tracking, so the chat box rides on top of the keyboard (Android draws edge to edge). */}
          <KeyboardProvider statusBarTranslucent navigationBarTranslucent preserveEdgeToEdge>
            <App />
          </KeyboardProvider>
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
      void upgradeRhythm(getKv<Season>("season")).catch(() => {});
      setReady(true);
      await SplashScreen.hideAsync();
      if (c) {
        void flush(); void refreshItems().catch(() => {}); void account.me().catch(() => {});
        void pullGoalChecks({ notify: true }).catch(() => {});
        void pullMoneyAlerts().catch(() => {});
        void syncPings().catch(() => {});
        void syncEvening().catch(() => {});
        void registerGoalCheckTask().catch(() => {});
      }
    })();
  }, []);

  // Signed out (here, on another phone, deleted or turned off): back to the sign-in screen.
  useEffect(() => {
    setUnauthorizedHandler(onUnauthorized);
    const offOut = on("signedOut", () => setConnected(false));
    const offAcc = on("account", () => setConnected(!!getConnection()));
    return () => { setUnauthorizedHandler(null); offOut(); offAcc(); };
  }, []);

  // First screen: sign-in until there is an account on this phone, then the new-user setup until it's done.
  // An owner-token connection (the hidden override) has no cached user: the local flag decides.
  const startChecked = useRef(false);
  useEffect(() => {
    if (!ready) return;
    const first = !startChecked.current;
    startChecked.current = true;
    const u = cachedUser();
    if (!connected && !first && router.canDismiss()) router.dismissAll(); // signed out from a pushed screen like Settings
    // A Google account that finished setup (on this phone or another) is set up: the server's word wins, so a
    // missing local flag (an update, cleared storage, a cold start from a widget) doesn't drop you into setup.
    const needsSetup = u ? !u.onboarded : !onboardingDone();
    if (u?.onboarded && !onboardingDone()) markOnboardingDone();
    if (!connected || (first && needsSetup)) router.replace("/onboarding");
  }, [ready, connected]);

  // Back online or back in the app: send what's queued, pull what changed.
  useEffect(() => {
    const a = AppState.addEventListener("change", (s) => {
      if (s === "active") { void flush(); void refreshItems().catch(() => {}); void pullGoalChecks({ notify: true }).catch(() => {}); void pullMoneyAlerts().catch(() => {}); void syncPings().catch(() => {}); void syncEvening().catch(() => {}); emit("today"); }
    });
    const n = Network.addNetworkStateListener((s) => { if (s.isInternetReachable) void flush(); });
    return () => { a.remove(); n.remove(); };
  }, []);

  // Notification taps and Done/Snooze buttons while the app is open.
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const data = r.notification.request.content.data as Record<string, unknown> | undefined;
      if (r.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) { markPingOpened(data); openUrl(data?.url); }
      else void handleReminderAction(r.actionIdentifier, data).then(() => emit("today", "items"));
    });
    const last = Notifications.getLastNotificationResponse();
    if (last && last.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) {
      openUrl((last.notification.request.content.data as Record<string, unknown> | undefined)?.url);
      Notifications.clearLastNotificationResponse();
    }
    return () => sub.remove();
  }, []);

  // Share to LifeOS: a link, text or photo from any app opens the share sheet (lists one tap away, a note by voice).
  useEffect(() => {
    if (!ready || !hasShareIntent) return;
    if (!connected) { resetShareIntent(); return; }
    const text = shareIntent.text ?? null;
    const url = shareIntent.webUrl ?? extractUrl(text);
    const images = (shareIntent.files ?? []).filter((f) => f.mimeType?.startsWith("image/")).map((f) => f.path);
    const title = (shareIntent.meta as Record<string, string | undefined> | null | undefined)?.title;
    const rest = text && url ? text.replace(url, "").trim() : text;
    const words = [title, rest].filter(Boolean).join("\n") || null;
    setPendingShare({ url, words, app: sharedAppFromUrl(url), imageUris: images });
    resetShareIntent();
    router.push("/share");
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
        <Stack.Screen name="start" options={{ animation: "none" }} />
        <Stack.Screen name="what-now" options={{ presentation: "transparentModal", animation: "fade" }} />
        <Stack.Screen name="joy" options={{ presentation: "transparentModal", animation: "fade" }} />
        <Stack.Screen name="share" options={{ presentation: "transparentModal", animation: "fade" }} />
        <Stack.Screen name="review" options={{ animation: "none" }} />
        <Stack.Screen name="shutdown" options={{ animation: "none" }} />
        <Stack.Screen name="catch-up" />
        <Stack.Screen name="close-day" options={{ presentation: "fullScreenModal", animation: "fade" }} />
        <Stack.Screen name="sweep" />
        <Stack.Screen name="mind" />
        <Stack.Screen name="ask" />
        <Stack.Screen name="modes" />
        <Stack.Screen name="goals" />
        <Stack.Screen name="path/new" options={{ presentation: "fullScreenModal", animation: "fade" }} />
        <Stack.Screen name="path/setup" />
        <Stack.Screen name="path/[id]" />
        <Stack.Screen name="routines" />
        <Stack.Screen name="plan" />
        <Stack.Screen name="new-year" options={{ presentation: "fullScreenModal", animation: "fade" }} />
        <Stack.Screen name="board/index" />
        <Stack.Screen name="board/add" />
        <Stack.Screen name="board/[id]" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="places" />
        <Stack.Screen name="place-pick" />
        <Stack.Screen name="route" />
        <Stack.Screen name="entry/[id]" />
        <Stack.Screen name="thread/[id]" />
        <Stack.Screen name="threads" />
        <Stack.Screen name="moments" />
        <Stack.Screen name="people" />
        <Stack.Screen name="person/[id]" />
        <Stack.Screen name="kind/[type]" />
        <Stack.Screen name="lessons" />
        <Stack.Screen name="about" />
        <Stack.Screen name="patterns" />
        <Stack.Screen name="spends" />
        <Stack.Screen name="activity" />
        <Stack.Screen name="spend/[id]" />
        <Stack.Screen name="spend-email/[id]" />
        <Stack.Screen name="letter" />
        <Stack.Screen name="sort" />
        <Stack.Screen name="admin" />
        <Stack.Screen name="profile" />
        <Stack.Screen name="account" />
        <Stack.Screen name="auth" options={{ animation: "none" }} />
        <Stack.Screen name="google" options={{ presentation: "transparentModal", animation: "none" }} />
      </Stack>
    </>
  );
}
