import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { Body, Button, H1, Muted, Screen } from "../components/ui";
import { finishSignIn } from "../lib/auth";

/**
 * lifeos://auth?code=… lands here when Android hands the Google sign-in link to the app instead of
 * the sign-in sheet. finishSignIn is safe to call twice for one code, so either path completes it.
 */
export default function AuthReturn() {
  const q = useLocalSearchParams<{ code?: string; error?: string; message?: string }>();
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    const p = new URLSearchParams();
    if (q.code) p.set("code", String(q.code));
    if (q.error) p.set("error", String(q.error));
    if (q.message) p.set("message", String(q.message));
    void finishSignIn(`lifeos://auth?${p}`).then((r) => {
      if (r.ok) router.replace(r.user.onboarded ? "/(tabs)/today" : "/onboarding");
      else setMsg(r.message);
    });
  }, [q.code, q.error, q.message]);

  return (
    <Screen>
      <View style={{ gap: 16, paddingTop: 40 }}>
        <H1>{msg ? "Couldn't sign in" : "Signing you in…"}</H1>
        {msg ? <Body>{msg}</Body> : <Muted>One moment.</Muted>}
        {msg ? <Button title="Back to sign-in" onPress={() => router.replace("/onboarding")} /> : null}
      </View>
    </Screen>
  );
}
