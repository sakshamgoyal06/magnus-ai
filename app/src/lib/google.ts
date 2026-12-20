import * as WebBrowser from "expo-web-browser";
import { Alert } from "react-native";
import { request } from "./api";
import { setAuthSessionOpen } from "./authSession";
import { emit } from "./bus";
import { cacheItems, getKv, setKv } from "./db";
import type { Item } from "./types";

/** Google sign-in lives on the LifeOS server; the phone only opens the one-time link and shows status. */
export type GoogleFeature = "calendar" | "gmail" | "youtube" | "contacts" | "tasks" | "drive" | "photos";
export interface GoogleStatus {
  configured: boolean; connected: boolean; email: string | null; features: Record<GoogleFeature, boolean>;
  /** Google ended the sign-in (it still shows; one tap reconnects). */
  needsReconnect?: boolean; needsReconnectSince?: string | null; gmailReadAt?: string | null;
}

export const FEATURE_LABEL: Record<GoogleFeature, string> = {
  calendar: "Calendar", gmail: "Gmail (read, drafts)", youtube: "YouTube", contacts: "Contacts", tasks: "Tasks", drive: "Drive", photos: "Photos picker",
};

export const cachedGoogle = () => getKv<GoogleStatus>("google.status");

export async function googleStatus(): Promise<GoogleStatus> {
  const s = await request<GoogleStatus>("/v1/google");
  setKv("google.status", s);
  return s;
}

/** What each permission is for, shown before Google's consent screen. Signing in never asks for these. */
export const FEATURE_WHY: Record<GoogleFeature, string> = {
  calendar: "Add events and reminders to your Google Calendar when you tap “Add to Google Calendar”.",
  gmail: "Read bank alert emails for Spends, and save drafts you send yourself. LifeOS can never send email.",
  youtube: "Keep your Watch and Songs lists on private LifeOS playlists in YouTube and YT Music.",
  contacts: "Match people you mention to your contacts.",
  tasks: "Keep to-dos in step with Google Tasks.",
  drive: "Save exports and attachments to a LifeOS folder in your Drive.",
  photos: "Pick photos from Google Photos to capture.",
};

const GOOGLE_RETURN = "lifeos://google";

/**
 * Ask Google for just these permissions. Opens Google's consent page in the in-app browser and
 * returns once it comes back to lifeos://google. True when the permission was granted.
 */
export async function connectGoogle(features: GoogleFeature[]): Promise<boolean> {
  const { url } = await request<{ url: string }>("/v1/google/connect", { method: "POST", json: { features } });
  setAuthSessionOpen(true);
  let res: WebBrowser.WebBrowserAuthSessionResult;
  try { res = await WebBrowser.openAuthSessionAsync(url, GOOGLE_RETURN); }
  finally { setTimeout(() => setAuthSessionOpen(false), 2000); }
  const s = await googleStatus().catch(() => cachedGoogle());
  emit("account");
  if (res.type === "success" && res.url.includes("error=")) {
    const q = new URL(res.url.replace("lifeos://", "https://lifeos.invalid/")).searchParams;
    throw new Error(q.get("message") || "Google didn't give permission. Try again.");
  }
  return features.every((f) => s?.features[f]);
}

/**
 * The per-feature prompt: explain the one thing this permission is for, then ask Google for it.
 * Resolves true if the feature is (now) allowed.
 */
export function askGoogle(feature: GoogleFeature): Promise<boolean> {
  if (cachedGoogle()?.features[feature]) return Promise.resolve(true);
  return new Promise((resolve) => {
    Alert.alert(`Allow ${FEATURE_LABEL[feature]}?`, `${FEATURE_WHY[feature]}\n\nGoogle will ask you to confirm. You can turn it off any time in Settings → Google.`, [
      { text: "Not now", style: "cancel", onPress: () => resolve(false) },
      { text: "Continue", onPress: () => void connectGoogle([feature]).then(resolve).catch((e) => { Alert.alert("Google", e instanceof Error ? e.message : String(e)); resolve(false); }) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

export async function disconnectGoogle() {
  await request("/v1/google/disconnect", { method: "POST", json: {} });
  await googleStatus();
}

/** Add an event or reminder to Google Calendar; Undo removes it again. */
export async function addToCalendar(id: string): Promise<Item> {
  const item = await request<Item>(`/v1/items/${id}/calendar`, { method: "POST", json: {} });
  cacheItems([item]); emit("items");
  return item;
}
export async function removeFromCalendar(id: string): Promise<Item> {
  const item = await request<Item>(`/v1/items/${id}/calendar`, { method: "DELETE" });
  cacheItems([item]); emit("items");
  return item;
}
