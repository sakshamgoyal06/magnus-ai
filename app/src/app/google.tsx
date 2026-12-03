import { router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { Alert } from "react-native";
import { emit } from "../lib/bus";
import { googleStatus } from "../lib/google";

/** lifeos://google?connected=1 (or ?error=…) when Google's permission page came back outside the in-app browser. */
export default function GoogleReturn() {
  const q = useLocalSearchParams<{ connected?: string; error?: string; message?: string }>();
  useEffect(() => {
    void googleStatus().catch(() => null).finally(() => {
      emit("account");
      if (q.error) Alert.alert("Google", q.message ? String(q.message) : "Google didn't give permission. Try again.");
      if (router.canGoBack()) router.back(); else router.replace("/settings");
    });
  }, [q.error, q.message]);
  return null;
}
